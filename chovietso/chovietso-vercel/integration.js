import {
  CONFIG, parseCSV, checkSchema, cleanTransactions, aggregateEvents,
  kpis, compareQuarters, applyReplay
} from './lib/chovietso-core.mjs';

const $ = (s) => document.querySelector(s);
const loaded = new Map();
let lastGood = null;
const money = n => n == null || !Number.isFinite(n) ? 'NA' :
  new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 }).format(n) + ' VNĐ';
const number = n => new Intl.NumberFormat('vi-VN').format(n ?? 0);
const percent = x => x == null || !Number.isFinite(x) ? 'NA' :
  new Intl.NumberFormat('vi-VN', { style: 'percent', maximumFractionDigits: 2 }).format(x);
const safe = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[c]));
function status(message, bad=false) {
  const el = $('#cvStatus'); el.textContent = message;
  el.className = bad ? 'note err' : 'note';
}
function rowsOf(name) {
  const f = loaded.get(name);
  if (!f) return null;
  return parseCSV(f.text);
}
function catalogSet(file, key) {
  const p = rowsOf(file);
  if (!p) throw new Error(`Thiếu tệp danh mục ${file}.`);
  const schema = checkSchema(file, p.header);
  if (!schema.ok) throw new Error(schema.errors.join(' '));
  const ix = p.header.indexOf(key);
  return new Set(p.rows.map(r => String(r[ix] ?? '').trim().toUpperCase()).filter(Boolean));
}
function keyedMap(file, keyFn, valueFn) {
  const p = rowsOf(file);
  if (!p) return new Map();
  const schema = checkSchema(file, p.header);
  if (!schema.ok) throw new Error(schema.errors.join(' '));
  const out = new Map();
  p.rows.forEach(r => out.set(keyFn(r, p.header), valueFn(r, p.header)));
  return out;
}
function table(headers, rows) {
  if (!rows.length) return '<p class="muted">Không có dữ liệu.</p>';
  return `<div style="overflow:auto"><table><thead><tr>${headers.map(x=>`<th>${safe(x)}</th>`).join('')}</tr></thead><tbody>${
    rows.map(r=>`<tr>${r.map(v=>`<td>${safe(v)}</td>`).join('')}</tr>`).join('')
  }</tbody></table></div>`;
}
function download(name, rows) {
  if (!rows?.length) { status(`Không có dữ liệu để xuất ${name}.`, true); return; }
  const cols = [...new Set(rows.flatMap(r => Object.keys(r)))];
  const quote = v => `"${String(v ?? '').replace(/"/g,'""')}"`;
  const csv = '\uFEFF' + [cols.map(quote).join(','), ...rows.map(r=>cols.map(c=>quote(r[c])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], {type:'text/csv;charset=utf-8'}));
  const a = document.createElement('a'); a.href=url; a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(url), 1000);
}
function render(result, targets, events) {
  const r = result.reconciliation;
  $('#cvRecon').innerHTML = table(['Chỉ tiêu','Số dòng'],[
    ['Raw',number(r.raw_rows)],['Sạch',number(r.clean_rows)],
    ['Cách ly',number(r.quarantine_rows)],['Trùng',number(r.duplicate_rows)],
    ['Đối soát',r.balanced?'KHỚP':'LỆCH']
  ]);
  const k = kpis(result.clean, targets);
  $('#cvKpi').innerHTML = table(['KPI','Giá trị'],[
    ['Số giao dịch',number(k.transactions)],['COMPLETED',number(k.completed)],
    ['Doanh thu',money(k.revenue)],['Lợi nhuận gộp',money(k.gross_profit)],
    ['Biên lợi nhuận',percent(k.gross_margin.value) + (k.gross_margin.note?' — '+k.gross_margin.note:'')],
    ['Giá trị hoàn tất bình quân',money(k.avg_completed_value.value) + (k.avg_completed_value.note?' — '+k.avg_completed_value.note:'')],
    ['Tỷ lệ hủy',percent(k.cancel_rate.value) + (k.cancel_rate.note?' — '+k.cancel_rate.note:'')],
    ['Chỉ tiêu',money(k.revenue_target)],['Hoàn thành chỉ tiêu',percent(k.target_attainment.value) + (k.target_attainment.note?' — '+k.target_attainment.note:'')],
    ['Ghi chú',k.note || '—']
  ]);
  const q = compareQuarters(result.clean, 'zone_id');
  $('#cvKpi').insertAdjacentHTML('beforeend',
    '<h4>Q3/2025 → Q4/2025 theo vùng</h4>' +
    table(['Kỳ','Doanh thu'],[['Q3/2025',money(q.total.base)],['Q4/2025',money(q.total.compare)],
      ['Chênh lệch',money(q.total.delta)],['Tăng trưởng',percent(q.total.pct)],['Đối chiếu tổng nhóm',q.consistent?'KHỚP':'LỆCH']]) +
    '<p class="muted">Độ lệch chuẩn dùng ddof=1 khi hiển thị thống kê.</p>');
  $('#cvEvents').innerHTML = table(['Chỉ tiêu','Giá trị'],[
    ['Giao dịch sạch có sự kiện',number(events.size)],
    ['Giao dịch sạch không có sự kiện',number(result.clean.length-events.size)],
    ['Quy tắc', 'Gộp events theo record_id trước khi nối; không nhân dòng giao dịch']
  ]);
  $('#cvQuarantine').innerHTML = table(['Tệp','Dòng nguồn','Mã giao dịch','Lý do'],
    result.quarantine.slice(0,100).map(x=>[x.source_file,x.source_row,x.record_id,x.reason]));
  if (result.quarantine.length > 100)
    $('#cvQuarantine').insertAdjacentHTML('beforeend',`<p class="muted">Hiển thị 100/${number(result.quarantine.length)} dòng; tải CSV để xem đầy đủ.</p>`);
  $('#cvResults').hidden = false;
  $('#cvDownQ').onclick = () => download('quarantine.csv',result.quarantine);
  $('#cvDownD').onclick = () => download('duplicates.csv',result.duplicates);
}
async function run() {
  const runButton=$('#cvRun'), panel=$('#s5 .cv-panel');
  runButton.disabled=true; runButton.setAttribute('aria-busy','true'); panel?.classList.add('is-processing');
  try {
    status('Đang kiểm tra schema và làm sạch dữ liệu…');
    const units=catalogSet('units.csv','zone_id');
    const items=catalogSet('items.csv','product_id');
    const parties=catalogSet('parties.csv','buyer_id');
    const targets=keyedMap('targets.csv',
      (r,h)=>`${r[h.indexOf('month')]}|${String(r[h.indexOf('zone_id')]).trim().toUpperCase()}`,
      (r,h)=>Number(r[h.indexOf('revenue_target')]));
    // Context is validated and keyed even though no context KPI is defined in the supplied core.
    const context=keyedMap('context.csv',
      (r,h)=>`${r[h.indexOf('month')]}|${String(r[h.indexOf('zone_id')]).trim().toUpperCase()}`,
      (r,h)=>({promo_index:Number(r[h.indexOf('promo_index')]),operating_days:Number(r[h.indexOf('operating_days')])}));
    void context;
    const files=CONFIG.transactionFiles.map(name=>{
      const f=loaded.get(name); if(!f) throw new Error(`Thiếu tệp giao dịch ${name}.`);
      return {name,text:f.text};
    });
    const result=cleanTransactions(files,{units,items,parties});
    if (!result.ok) {
      status(result.errors.join('\n')+' Kết quả hợp lệ trước đó được giữ nguyên.',true);
      $('#cvWarnings').innerHTML=result.warnings.map(w=>`<p class="note">${safe(w)}</p>`).join('');
      return;
    }
    const warnings=result.warnings || [];
    let events=new Map();
    if (loaded.has('events.csv')) {
      const p=rowsOf('events.csv'), schema=checkSchema('events.csv',p.header);
      if(!schema.ok) throw new Error(schema.errors.join(' '));
      const eventText=loaded.get('events.csv').text;
      events=aggregateEvents(eventText,new Set(result.clean.map(r=>r.record_id)));
      const eventRows=parseCSV(eventText), ix=Object.fromEntries(eventRows.header.map((h,i)=>[h,i]));
      const scoreStats=new Map();
      for(const row of eventRows.rows){
        const id=String(row[ix.record_id]??'').trim().toUpperCase();
        if(!events.has(id)) continue;
        const score=Number(row[ix.event_score]);
        if(!Number.isFinite(score)) continue;
        const a=scoreStats.get(id)||{sum:0,n:0}; a.sum+=score; a.n++; scoreStats.set(id,a);
      }
      // Attach only after grouping; raw events never fan out transaction rows.
      result.clean.forEach(r=>{
        const e=events.get(r.record_id), sc=scoreStats.get(r.record_id);
        r.event_count=e?.n ?? 0;
        r.event_score_mean=sc?.n ? sc.sum/sc.n : null;
      });
    }
    if (!result.reconciliation.balanced) throw new Error('Đối soát lệch; không côngmit kết quả.');
    lastGood={result,targets,events};
    render(result,targets,events);
    $('#cvReplay').disabled=!loaded.has(CONFIG.replayFile);
    $('#cvManifest').disabled=!loaded.has('manifest.json');
    $('#cvWarnings').innerHTML=warnings.map(w=>`<p class="cv-warn">${safe(w)}</p>`).join('');
    status(`Hoàn tất: ${number(result.clean.length)} sạch, ${number(result.quarantine.length)} cách ly, ${number(result.duplicates.length)} trùng.`);
  } catch(e) {
    status(e.message+' Kết quả hợp lệ trước đó được giữ nguyên.',true);
  } finally {
    runButton.disabled=false; runButton.removeAttribute('aria-busy'); panel?.classList.remove('is-processing');
  }
}
$('#cvFiles').addEventListener('change', async ev=>{
  for (const file of ev.target.files) {
    if (file.size > 60*1024*1024) { status(`${file.name} vượt quá 60 MB.`,true); continue; }
    loaded.set(file.name,{text:await file.text(),file});
  }
  status(`Đã nhận ${number(loaded.size)} tệp: ${[...loaded.keys()].join(', ')}`);
});
$('#cvRun').addEventListener('click',run);
$('#cvReplay').addEventListener('click',()=>{
  if(!lastGood)return;
  try {
    const f=loaded.get(CONFIG.replayFile);
    const replay=cleanTransactions([{name:CONFIG.replayFile,text:f.text}],{
      units:catalogSet('units.csv','zone_id'),items:catalogSet('items.csv','product_id'),
      parties:catalogSet('parties.csv','buyer_id')
    });
    if(!replay.ok)throw new Error(replay.errors.join(' '));
    const applied=applyReplay(lastGood.result,replay);
    $('#cvReplayResult').innerHTML=table(['Chỉ tiêu','Giá trị'],[
      ['Bản ghi mới',number(applied.added)],['Trùng cùng nội dung',number(applied.duplicates_same_content)],
      ['Xung đột',number(applied.conflicts.length)],['Tổng trạng thái bản sao',number(applied.state.size)],
      ['Ghi chú',applied.note]
    ]);
    status('Replay đã được áp dụng lên bản sao trạng thái; KPI lịch sử không thay đổi.');
  } catch(e){status('Replay lỗi: '+e.message,true);}
});
$('#cvManifest').addEventListener('click',async()=>{
  try{
    const m=JSON.parse(loaded.get('manifest.json').text.replace(/^\uFEFF/,''));
    const out=[];
    for(const item of m){
      const entry=loaded.get(item.file);
      if(!entry){out.push({file:item.file,ok:false,rowsOk:false,hashOk:false,rows:null});continue;}
      const digest=await crypto.subtle.digest('SHA-256',await entry.file.arrayBuffer());
      const hash=[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join('');
      const rows=parseCSV(entry.text).rows.length;
      out.push({file:item.file,ok:hash===item.sha256&&rows===item.rows,rows,rowsOk:rows===item.rows,hashOk:hash===item.sha256});
    }
    $('#cvReplayResult').innerHTML=table(['Tệp','Kết quả','Số dòng','SHA-256'],out.map(x=>[
      x.file,x.ok?'OK':'LỖI',x.rows??'—',x.hashOk?'Khớp':'Sai'
    ]));
    status(out.every(x=>x.ok)?'Manifest hợp lệ.':'Manifest có mục không khớp.',!out.every(x=>x.ok));
  }catch(e){status('Không kiểm tra được manifest: '+e.message,true);}
});
