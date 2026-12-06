// chovietso-core.mjs — lõi xử lý dữ liệu theo DATA_DICTIONARY.md (Đề 04, Chợ Việt Số)
// Không phụ thuộc thư viện ngoài; chạy được trong trình duyệt và Node/Vercel.
// Mọi phép tính tiền dùng BigInt (không dùng số thực) để làm tròn ROUND_HALF_UP chính xác.

/* ───────────── 1. CẤU HÌNH MẶC ĐỊNH (đồng bộ schema_mapping / targets / units) ───────────── */
export const CONFIG = {
  requiredFields: ['record_id','record_date','zone_id','product_id','buyer_id','channel',
                   'quantity','unit_price','unit_cost','discount_rate','status','delivery_days'],
  schemaMapping: {
    'source_A.csv': Object.fromEntries(['record_id','record_date','zone_id','product_id','buyer_id','channel',
      'quantity','unit_price','unit_cost','discount_rate','status','delivery_days'].map(c => [c, c])),
    'source_B.csv': Object.fromEntries(['record_id','record_date','zone_id','product_id','buyer_id','channel',
      'quantity','unit_price','unit_cost','discount_rate','status','delivery_days'].map(c => ['src_' + c, c])),
    'replay_batch.csv': null, // dùng tên cột chuẩn như source_A
  },
  // Tên cột chuẩn của bảng giao dịch → dùng làm mặc định cho các ô "ánh xạ cột" trên giao diện
  defaultColumnMap: {
    id: 'record_id', date: 'record_date', unit: 'zone_id', product: 'product_id', buyer: 'buyer_id',
    channel: 'channel', quantity: 'quantity', price: 'unit_price', cost: 'unit_cost',
    discount: 'discount_rate', status: 'status', deliveryDays: 'delivery_days',
  },
  status: { completed: 'COMPLETED', cancelled: 'CANCELLED', returned: 'RETURNED' },
  validStatus: ['COMPLETED','CANCELLED','RETURNED'],
  validChannel: ['APP','WEB','SOCIAL'],
  dateFormats: ['YYYY-MM-DD','DD/MM/YYYY'],
  currency: 'VNĐ',              // đơn vị tiền, chưa gồm VAT
  revenueRounding: 'ROUND_HALF_UP',
  historyYear: 2025,
  compare: { baseLabel: 'Q3/2025', baseMonths: ['2025-07','2025-08','2025-09'],
             compareLabel: 'Q4/2025', compareMonths: ['2025-10','2025-11','2025-12'] },
  tables: {
    units:   { file: 'units.csv',   key: ['zone_id'],            cols: ['zone_id','unit_name','region'], regions: ['BAC','TRUNG','NAM'] },
    items:   { file: 'items.csv',   key: ['product_id'],         cols: ['product_id','item_name','category','standard_price','sla_days'], categories: ['BEAUTY','HOME','BOOK','SPORT'] },
    parties: { file: 'parties.csv', key: ['buyer_id'],           cols: ['buyer_id','segment'], segments: ['NEW','REGULAR','PRIORITY'] },
    events:  { file: 'events.csv',  key: ['event_id'],           cols: ['event_id','record_id','event_type','event_date','event_score'] },
    targets: { file: 'targets.csv', key: ['month','zone_id'],    cols: ['month','zone_id','revenue_target'] },
    context: { file: 'context.csv', key: ['month','zone_id'],    cols: ['month','zone_id','promo_index','operating_days'] },
  },
  transactionFiles: ['source_A.csv','source_B.csv'],
  replayFile: 'replay_batch.csv',   // KHÔNG cộng vào lịch sử 2025
  std: 'ddof=1',                    // ghi rõ quy ước độ lệch chuẩn khi hiển thị
};

/* ───────────── 2. CSV (RFC-4180, BOM, nháy kép) ───────────── */
export function parseCSV(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i+1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f.replace(/\r$/, '')); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f.replace(/\r$/, '')); rows.push(row); }
  const header = (rows.shift() || []).map(h => h.trim());
  return { header, rows: rows.filter(r => !(r.length === 1 && r[0] === '')) };
}

/* ───────────── 3. Kiểm tra schema, báo lỗi tiếng Việt ───────────── */
export function checkSchema(fileName, header) {
  const map = CONFIG.schemaMapping[fileName];
  const errors = [], warnings = [];
  if (CONFIG.tables && Object.values(CONFIG.tables).some(t => t.file === fileName)) {
    const t = Object.values(CONFIG.tables).find(t => t.file === fileName);
    const miss = t.cols.filter(c => !header.includes(c));
    if (miss.length) errors.push(`${fileName}: thiếu cột bắt buộc ${miss.join(', ')}.`);
    return { ok: !errors.length, errors, warnings };
  }
  const renamed = header.map(h => (map ? map[h] : h) ?? h);
  const missing = CONFIG.requiredFields.filter(c => !renamed.includes(c));
  if (missing.length) {
    const hint = map ? Object.entries(map).filter(([, std]) => missing.includes(std)).map(([src]) => src) : missing;
    errors.push(`${fileName}: thiếu cột bắt buộc ${missing.join(', ')} (cột nguồn cần có: ${hint.join(', ')}). Dừng xuất kết quả phân tích mới.`);
  }
  const extra = renamed.filter(c => !CONFIG.requiredFields.includes(c));
  if (extra.length) warnings.push(`${fileName}: cột không thuộc schema bị bỏ qua: ${extra.join(', ')}.`);
  return { ok: !errors.length, errors, warnings, renamed };
}

/* ───────────── 4. Số học chính xác bằng BigInt ───────────── */
const SC = 6n, ONE = 10n ** SC;
function toScaled(s) { // "1,234.5" -> BigInt*1e6 ; null nếu không hợp lệ
  const t = String(s).trim().replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const neg = t[0] === '-'; const [i, d = ''] = t.replace('-', '').split('.');
  const v = BigInt(i) * ONE + BigInt((d + '000000').slice(0, 6));
  return neg ? -v : v;
}
export function revenueOf(qty, price, disc) { // qty:int, price/disc: scaled → VNĐ nguyên, ROUND_HALF_UP
  const num = BigInt(qty) * price * (ONE - disc);           // scale 1e12
  return (num + 5n * 10n ** 11n) / (10n ** 12n);
}
function parseDate(s) {
  s = String(s).trim(); let y, m, d, x;
  if ((x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) [y, m, d] = [+x[1], +x[2], +x[3]];
  else if ((x = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s))) [d, m, y] = [+x[1], +x[2], +x[3]];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}

/* ───────────── 5. Làm sạch / khử trùng / cách ly / đối soát ───────────── */
// files: [{name, text}]; catalogs: {units, items, parties} là Set các khóa; existing: Map record_id→chữ ký (cho replay)
export function cleanTransactions(files, catalogs, existing = new Map()) {
  const raw = [], errors = [], warnings = [];
  for (const f of files) {
    const { header, rows } = parseCSV(f.text);
    const sc = checkSchema(f.name, header);
    errors.push(...sc.errors); warnings.push(...sc.warnings);
    if (!sc.ok) continue;
    const map = CONFIG.schemaMapping[f.name];
    const std = header.map(h => (map ? map[h] : h) ?? h);
    rows.forEach((r, i) => {
      const o = { source_file: f.name, source_row: i + 1 };
      std.forEach((c, k) => { if (CONFIG.requiredFields.includes(c)) o[c] = (r[k] ?? ''); });
      raw.push(o);
    });
  }
  if (errors.length) return { ok: false, errors, warnings };
  for (const o of raw) for (const c of ['record_id','zone_id','product_id','buyer_id','channel','status']) o[c] = o[c].trim().toUpperCase();
  const sig = o => CONFIG.requiredFields.filter(c => c !== 'record_id').map(c => o[c].trim()).join('|');
  const first = new Map(), duplicates = [], conflictIds = new Set(), kept = [];
  for (const [id, s] of existing) first.set(id, { sig: s, o: null });
  for (const o of raw) {
    const prev = first.get(o.record_id);
    if (prev) { duplicates.push(o); if (prev.sig !== sig(o)) conflictIds.add(o.record_id); }
    else { first.set(o.record_id, { sig: sig(o), o }); kept.push(o); }
  }
  const clean = [], quarantine = [];
  for (const o of kept) {
    const why = [];
    for (const c of CONFIG.requiredFields) if (o[c].trim() === '') why.push(`thiếu ${c}`);
    if (o.zone_id && !catalogs.units.has(o.zone_id)) why.push('zone_id không có trong units.csv');
    if (o.product_id && !catalogs.items.has(o.product_id)) why.push('product_id không có trong items.csv');
    if (o.buyer_id && !catalogs.parties.has(o.buyer_id)) why.push('buyer_id không có trong parties.csv');
    const date = o.record_date.trim() ? parseDate(o.record_date) : null;
    if (o.record_date.trim() && !date) why.push('ngày không hợp lệ (chỉ nhận YYYY-MM-DD, DD/MM/YYYY)');
    const qRaw = toScaled(o.quantity), price = toScaled(o.unit_price), cost = toScaled(o.unit_cost),
          disc = toScaled(o.discount_rate), dd = toScaled(o.delivery_days);
    for (const [n, v] of [['quantity',qRaw],['unit_price',price],['unit_cost',cost],['discount_rate',disc],['delivery_days',dd]])
      if (v === null && o[n].trim() !== '') why.push(`${n} không chuyển được sang số`);
    if (qRaw !== null && (qRaw <= 0n || qRaw % ONE !== 0n)) why.push('quantity phải là số nguyên > 0');
    if (price !== null && price < 0n) why.push('unit_price âm');
    if (cost !== null && cost < 0n) why.push('unit_cost âm');
    if (disc !== null && (disc < 0n || disc > ONE)) why.push('discount_rate ngoài [0,1]');
    if (dd !== null && (dd < 0n || dd % ONE !== 0n)) why.push('delivery_days phải là số nguyên ≥ 0');
    if (o.channel && !CONFIG.validChannel.includes(o.channel)) why.push('channel ngoài APP/WEB/SOCIAL');
    if (o.status && !CONFIG.validStatus.includes(o.status)) why.push('status ngoài COMPLETED/CANCELLED/RETURNED');
    if (conflictIds.has(o.record_id)) why.push('trùng record_id nhưng nội dung khác');
    if (why.length) { quarantine.push({ ...o, reason: why.join('; ') }); continue; }
    const done = o.status === CONFIG.status.completed;
    const qty = Number(qRaw / ONE);
    const revenue = done ? revenueOf(qty, price, disc) : 0n;
    const costTotal = done ? BigInt(qty) * cost / ONE : 0n;
    clean.push({ record_id: o.record_id, record_date: date, month: date.slice(0, 7), zone_id: o.zone_id,
      product_id: o.product_id, buyer_id: o.buyer_id, channel: o.channel, status: o.status, quantity: qty,
      revenue: Number(revenue), gross_profit: Number(revenue - costTotal), source_file: o.source_file, source_row: o.source_row });
  }
  const reconciliation = { raw_rows: raw.length, clean_rows: clean.length, quarantine_rows: quarantine.length,
    duplicate_rows: duplicates.length, balanced: raw.length === clean.length + quarantine.length + duplicates.length };
  if (!reconciliation.balanced) errors.push('Đối soát lệch: raw_rows ≠ clean + quarantine + duplicate.');
  if (conflictIds.size) warnings.push(`Có ${conflictIds.size} mã record_id trùng nhưng nội dung khác — đã cách ly, cần kiểm tra thủ công.`);
  return { ok: !errors.length, errors, warnings, clean, quarantine, duplicates, reconciliation };
}

/* ───────────── 6. events → event_count, event_score_mean ───────────── */
export function aggregateEvents(eventsText, cleanIds) {
  const { header, rows } = parseCSV(eventsText); const ix = Object.fromEntries(header.map((h, i) => [h, i]));
  const agg = new Map();
  for (const r of rows) {
    const id = r[ix.record_id].trim().toUpperCase(); if (!cleanIds.has(id)) continue; // sự kiện của bản ghi cách ly bị loại
    const s = Number(r[ix.event_score]); const a = agg.get(id) || { n: 0, sum: 0 };
    a.n++; if (Number.isFinite(s)) a.sum += s; agg.set(id, a);
  }
  return agg; // giao dịch không có sự kiện: event_count=0, event_score_mean=null (không gán 0)
}

/* ───────────── 7. KPI (tỷ lệ của tổng, không trung bình các tỷ lệ) ───────────── */
const ratio = (n, d) => (d === 0 ? { value: null, note: 'Mẫu số bằng 0 → NA' } : { value: n / d });
export function kpis(clean, targets /* Map 'YYYY-MM|zone' → số */, filter = () => true) {
  const rows = clean.filter(filter);
  const sum = (k, f = () => true) => rows.filter(f).reduce((s, r) => s + r[k], 0);
  const completed = rows.filter(r => r.status === 'COMPLETED').length;
  const keys = new Set(rows.map(r => `${r.month}|${r.zone_id}`)); // chỉ tiêu cùng cấp tháng–vùng, không nhân theo số giao dịch
  let tgt = 0, missingTarget = 0; for (const k of keys) { if (targets.has(k)) tgt += targets.get(k); else missingTarget++; }
  const revenue = sum('revenue'), gp = sum('gross_profit');
  return { transactions: rows.length, completed, revenue, gross_profit: gp,
    gross_margin: ratio(gp, revenue), avg_completed_value: ratio(revenue, completed),
    cancel_rate: ratio(rows.filter(r => r.status === 'CANCELLED').length, rows.length),
    revenue_target: tgt, target_attainment: ratio(revenue, tgt),
    note: missingTarget ? `${missingTarget} cặp tháng–vùng chưa có chỉ tiêu (vd. 01/2026) — không coi là 0.` : undefined };
}

/* ───────────── 8. So sánh Q3 vs Q4 + phân rã đóng góp (nhóm không giao nhau) ───────────── */
export function compareQuarters(clean, dim /* 'zone_id' | 'channel' | ... */) {
  const { baseMonths, compareMonths } = CONFIG.compare;
  const g = new Map();
  for (const r of clean) {
    const isB = baseMonths.includes(r.month), isC = compareMonths.includes(r.month);
    if (!isB && !isC) continue;
    const a = g.get(r[dim]) || { base: 0, compare: 0 }; a[isB ? 'base' : 'compare'] += r.revenue; g.set(r[dim], a);
  }
  const groups = [...g].map(([k, v]) => ({ group: k, ...v, delta: v.compare - v.base,
    pct: v.base ? (v.compare - v.base) / v.base : null }));
  const base = groups.reduce((s, x) => s + x.base, 0), compare = groups.reduce((s, x) => s + x.compare, 0);
  const total = { base, compare, delta: compare - base, pct: base ? (compare - base) / base : null };
  return { total, groups, consistent: groups.reduce((s, x) => s + x.delta, 0) === total.delta };
}

/* ───────────── 9. Kiểm tra manifest.json (số dòng + SHA-256) ───────────── */
export async function verifyManifest(manifest, fileTexts /* {name: text} */) {
  const enc = new TextEncoder(), out = [];
  const subtle = globalThis.crypto?.subtle ?? (await import('node:crypto')).webcrypto.subtle;
  for (const m of manifest) {
    const t = fileTexts[m.file]; if (t === undefined) { out.push({ file: m.file, ok: false, msg: 'Không có tệp' }); continue; }
    const bytes = enc.encode(t); // lưu ý: nếu đọc tệp dạng ArrayBuffer thì băm trực tiếp buffer gốc để khớp chính xác
    const hash = [...new Uint8Array(await subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    const rows = parseCSV(t).rows.length;
    out.push({ file: m.file, ok: hash === m.sha256 && rows === m.rows, rowsOk: rows === m.rows, hashOk: hash === m.sha256, rows, expectedRows: m.rows });
  }
  return out;
}

/* ───────────── 10. Nạp lô replay lên BẢN SAO trạng thái (không đụng KPI lịch sử 2025) ───────────── */
// history: kết quả cleanTransactions của source_A+B; replay: kết quả cleanTransactions của replay_batch.csv
export function applyReplay(history, replay) {
  const state = new Map(history.clean.map(r => [r.record_id, r]));      // bản sao
  let added = 0, sameDup = 0, conflict = [];
  for (const r of replay.clean) {
    const h = state.get(r.record_id);
    if (!h) { state.set(r.record_id, r); added++; }
    else if (h.revenue === r.revenue && h.gross_profit === r.gross_profit && h.status === r.status && h.record_date === r.record_date) sameDup++;
    else conflict.push(r.record_id);
  }
  return { state, added, duplicates_same_content: sameDup, conflicts: conflict,
    note: 'Tháng 01/2026 chưa có chỉ tiêu và events: không tự điền 0, không coi là không đạt.' };
}
