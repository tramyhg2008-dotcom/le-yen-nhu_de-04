import fs from 'node:fs';
import path from 'node:path';
import {
  CONFIG, parseCSV, cleanTransactions, aggregateEvents, kpis,
  compareQuarters, verifyManifest, applyReplay
} from '../lib/chovietso-core.mjs';

const D = path.resolve(process.argv[2] || './data');
const rd = f => fs.readFileSync(path.join(D, f), 'utf8');
const keys = (f, c) => {
  const p = parseCSV(rd(f)), ix = p.header.indexOf(c);
  if (ix < 0) throw new Error(`${f}: thiếu cột ${c}`);
  return new Set(p.rows.map(r => String(r[ix] ?? '').trim().toUpperCase()));
};
try {
  const cat = {
    units: keys('units.csv','zone_id'),
    items: keys('items.csv','product_id'),
    parties: keys('parties.csv','buyer_id')
  };
  const targetCsv = parseCSV(rd('targets.csv'));
  const targets = new Map();
  for (const r of targetCsv.rows) targets.set(`${r[0]}|${String(r[1]).trim().toUpperCase()}`, Number(r[2]));
  const files = CONFIG.transactionFiles.map(n => ({name:n,text:rd(n)}));
  const res = cleanTransactions(files, cat);
  console.log('đối soát', res.reconciliation, 'ok', res.ok);
  if (!res.ok) throw new Error(res.errors.join(' '));
  const k = kpis(res.clean, targets);
  console.log('KPI', JSON.stringify(k));
  const q = compareQuarters(res.clean, 'zone_id');
  console.log('Q3→Q4', q.total, 'khớp tổng:', q.consistent);
  const evText = rd('events.csv');
  const ev = aggregateEvents(evText, new Set(res.clean.map(r => r.record_id)));
  console.log('giao dịch có sự kiện:', ev.size);

  const replay = () => cleanTransactions([{name:CONFIG.replayFile,text:rd(CONFIG.replayFile)}],cat);
  const r1 = replay(), r2 = replay();
  if (!r1.ok || !r2.ok) throw new Error([...(r1.errors||[]),...(r2.errors||[])].join(' '));
  const replayRevenue = r1.clean.reduce((s,r)=>s+r.revenue,0);
  console.log('replay',r1.reconciliation,'tổng DT',replayRevenue,
    'ổn định 2 lần:',replayRevenue===r2.clean.reduce((s,r)=>s+r.revenue,0));
  const manifest = JSON.parse(rd('manifest.json').replace(/^\uFEFF/,''));
  const texts = Object.fromEntries(manifest.map(m=>[m.file,rd(m.file)]));
  const manifestResult = await verifyManifest(manifest,texts);
  console.log('manifest',manifestResult.map(x=>`${x.file}:${x.ok?'OK':'LỖI'}`).join(' '));

  const a1=applyReplay(res,r1), a2=applyReplay(res,r2);
  console.log('replay→trạng thái',{
    added:a1.added, trùng_cùng_nội_dung:a1.duplicates_same_content,
    xung_đột:a1.conflicts.length,
    lần2_giống:a1.added===a2.added && a1.state.size===a2.state.size
  });
  const expected = {
    raw:48480, clean:45120, quarantine:2880, duplicates:480,
    revenue:44863962495, grossProfit:14944993459, completed:39825
  };
  const checks = [
    ['raw',res.reconciliation.raw_rows,expected.raw],
    ['clean',res.clean.length,expected.clean],
    ['quarantine',res.quarantine.length,expected.quarantine],
    ['duplicates',res.duplicates.length,expected.duplicates],
    ['revenue',k.revenue,expected.revenue],
    ['gross_profit',k.gross_profit,expected.grossProfit],
    ['completed',k.completed,expected.completed]
  ];
  const failed=checks.filter(([,actual,want])=>actual!==want);
  console.log('đối chiếu số chuẩn',checks.map(([n,a,w])=>`${n}: ${a===w?'OK':`SAI (thực tế ${a}, kỳ vọng ${w})`}`).join(' | '));
  if (!res.reconciliation.balanced || !q.consistent ||
      manifestResult.some(x=>!x.ok) || failed.length ||
      a1.conflicts.length || a1.added!==1000 || a1.duplicates_same_content!==50 ||
      a1.added!==a2.added || a1.state.size!==a2.state.size) {
    throw new Error('VERIFY FAILED: có điều kiện kiểm thử không đạt.');
  }
  console.log('VERIFY PASSED');
} catch (e) {
  console.error('VERIFY FAILED:',e.message);
  process.exitCode=1;
}
