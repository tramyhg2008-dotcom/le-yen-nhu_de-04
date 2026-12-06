'use strict';
/**
 * Hàm serverless của Vercel: đăng nhập / phiên / đăng xuất.
 * Phiên là cookie đã ký (HMAC), không cần lưu gì trên máy chủ.
 * Biến môi trường:
 *   SESSION_SECRET   nên đặt, >= 32 ký tự (thiếu thì dùng giá trị dự phòng trong mã, chỉ hợp để demo)
 *   AUTH_USERS       JSON các tài khoản có sẵn (tùy chọn nếu bật đăng ký)
 *   KV_REST_API_URL + KV_REST_API_TOKEN   (hoặc UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN)
 *                    kho Redis để lưu tài khoản đăng ký; không có thì tắt đăng ký
 *   REGISTER_CODE    tùy chọn: bắt buộc nhập mã mời khi đăng ký
 *   ALLOW_REGISTER   đặt 0 để tắt đăng ký
 *   ADMIN_CODE       tùy chọn (>= 12 ký tự): ai nhập đúng mã này khi đăng ký sẽ có vai trò admin (thiếu thì dùng mã dự phòng)
 *   Đăng ký luôn bật mặc định. Có Redis thì tài khoản lưu bền; không có thì lưu tạm trong bộ nhớ hàm.
 */
const crypto = require('crypto');

const SESSION_S = 2 * 60 * 60;          // 2 giờ

// Giá trị dự phòng để trang chạy được ngay khi chưa khai báo biến môi trường trên Vercel.
// Chúng nằm trong mã nguồn nên KHÔNG an toàn cho dữ liệu thật: khi dùng thật hãy đặt
// SESSION_SECRET và AUTH_USERS trên Vercel (hai biến này luôn được ưu tiên hơn giá trị dự phòng).
const FALLBACK_SECRET = '_rWB8-V2H6YAPfwQZkSQvthQQmnPDq5GfhBPqij7K6hD05mYi3gcsAxPUz2KeG2Z';
const DEFAULT_ADMIN_CODE = 'TXcJYnvSNHYRM7CAYkuWv563'; // mã quản trị dự phòng, chỉ hợp để demo
const memUsers = new Map(); // kho tạm trong bộ nhớ khi chưa có Redis (mất khi hàm khởi động lại)
const DEMO_USERS = {"admin":{"role":"admin","hash":"scrypt$f3a8fe13a64414645c1d9b8a8698a90e$d7098e87f5b9d9d25215efa0504ce39cc674e510e94320546d37693686e0db922ed8cfab307a9c29b1b1c74abb215d7f30ce94ad2378a55019ff2925fcbec387"},"nguoidung":{"role":"analyst","hash":"scrypt$f1c91abda0963dd1b0c4e72f77a5f836$459a9390326ab55cffa278546692d9ea5b7481e622382b020cf174e1a169b3341a25591f0b3f1a19b2b8008fc8c0a344f5c4c4cc43cc66851600dbf3c4d79b04"}};
const MAX_FAILS = 5, LOCK_MS = 5 * 60 * 1000;
const SEC = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store'
};

const b64 = b => Buffer.from(b).toString('base64url');
const sign = (data, secret) => crypto.createHmac('sha256', secret).update(data).digest('base64url');
const eq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const REDIS_URL = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '';
const REDIS_TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const hasRedis = () => !!(REDIS_URL() && REDIS_TOKEN());
const adminCode = () => process.env.ADMIN_CODE || DEFAULT_ADMIN_CODE;

function config() {
  // Không bao giờ báo lỗi cấu hình: biến thiếu, quá ngắn hoặc sai định dạng thì dùng giá trị dự phòng.
  let envSecret = String(process.env.SESSION_SECRET || '').trim().replace(/^(["'])(.*)\1$/, '$2');
  // Khóa ký thật được dẫn xuất từ SESSION_SECRET (độ dài nào cũng được) hoặc từ khóa dự phòng
  const secret = crypto.createHmac('sha256', FALLBACK_SECRET).update(envSecret || 'fallback').digest('base64url');
  let users = {};
  const raw = String(process.env.AUTH_USERS || '').trim().replace(/^(["'])(.*)\1$/s, '$2');
  try { if (raw) users = JSON.parse(raw); } catch (e) { console.warn('AUTH_USERS không phải JSON hợp lệ, dùng tài khoản demo.'); }
  if (!users || typeof users !== 'object' || Array.isArray(users)) users = {};
  const signup = process.env.ALLOW_REGISTER === '0' ? 'off' : (process.env.REGISTER_CODE ? 'invite' : 'open');
  // Chưa đặt AUTH_USERS: dùng tài khoản demo (admin / nguoidung)
  if (!Object.keys(users).length) users = DEMO_USERS;
  const adminSignup = signup !== 'off' && adminCode().length >= 12;
  const persist = hasRedis();
  return { secret, users, signup, adminSignup, persist };
}

// Kho Redis qua REST (Upstash / Vercel KV): gửi lệnh dạng mảng, nhận { result }
async function redis(cmd) {
  const r = await fetch(REDIS_URL(), { method: 'POST', headers: { Authorization: 'Bearer ' + REDIS_TOKEN(), 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error('redis: ' + (j.error || r.status));
  return j.result;
}
const userKey = name => 'chovietso:user:' + name.toLowerCase();
const validName = n => /^[A-Za-z0-9_.@+-]{3,40}$/.test(n);

async function findUser(cfg, username) {
  const names = Object.keys(cfg.users);
  const hit = names.find(n => n === username) || names.find(n => n.toLowerCase() === username.toLowerCase());
  if (hit) return { name: hit, ...cfg.users[hit] };
  if (!validName(username)) return null;
  const raw = hasRedis() ? await redis(['GET', userKey(username)]) : memUsers.get(userKey(username));
  if (!raw) return null;
  try { const u = JSON.parse(raw); return { name: username.toLowerCase(), ...u }; } catch (e) { return null; }
}

function checkPassword(pw, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  const expect = Buffer.from(hashHex, 'hex');
  const got = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), expect.length, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(got, expect);
}
const DUMMY = 'scrypt$' + crypto.randomBytes(16).toString('hex') + '$' + crypto.randomBytes(64).toString('hex');

function makeToken(user, role, secret) {
  const body = b64(JSON.stringify({ u: user, r: role, exp: Math.floor(Date.now() / 1000) + SESSION_S }));
  return body + '.' + sign(body, secret);
}
function readToken(req, secret) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [body, sig] = decodeURIComponent(m[1]).split('.');
  if (!body || !sig || !eq(sig, sign(body, secret))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return p.exp > Date.now() / 1000 ? { username: p.u, role: p.r } : null;
  } catch (e) { return null; }
}
function cookie(res, value, maxAge) {
  res.setHeader('Set-Cookie', 'sid=' + value + '; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=' + maxAge);
}
function out(res, status, obj) {
  res.statusCode = status;
  for (const k in SEC) res.setHeader(k, SEC[k]);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(obj));
}
async function body(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
    return typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
  }
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 100000) return {}; chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { return {}; }
}

// Chống dò mật khẩu (chỉ trong từng bản chạy của hàm, mang tính hỗ trợ)
const fails = new Map();
const REG_MAX = 5, REG_WINDOW = 60 * 60 * 1000; // tối đa 5 lần đăng ký mỗi giờ cho một IP
const ip = req => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?').split(',')[0].trim();

module.exports = async function handler(req, res) {
  try {
    const path = new URL(req.url, 'http://x').pathname.replace(/\/+$/, '');
    const method = req.method;
    const cfg = config();

    if (cfg.error) return out(res, 500, { error: 'Máy chủ chưa cấu hình: ' + cfg.error });
    if (method !== 'GET' && req.headers['x-requested-with'] !== 'fetch') return out(res, 403, { error: 'Yêu cầu không hợp lệ' });

    if (path === '/api/me' && method === 'GET') {
      const s = readToken(req, cfg.secret);
      return s ? out(res, 200, { v: 3, user: s, signup: cfg.signup, adminSignup: cfg.adminSignup, persist: cfg.persist }) : out(res, 401, { v: 3, user: null, signup: cfg.signup, adminSignup: cfg.adminSignup, error: 'Chưa đăng nhập' });
    }

    if (path === '/api/login' && method === 'POST') {
      const b = await body(req);
      const username = String(b.username || '').trim().slice(0, 40), password = String(b.password || '').slice(0, 200);
      const key = ip(req) + '|' + username.toLowerCase();
      const f = fails.get(key);
      if (f && f.until > Date.now()) return out(res, 429, { error: 'Sai quá nhiều lần. Thử lại sau ' + Math.ceil((f.until - Date.now()) / 60000) + ' phút.' });
      const u = await findUser(cfg, username);
      const ok = checkPassword(password, u ? u.hash : DUMMY) && !!u;
      if (!ok) {
        const n = ((f && f.until && f.until <= Date.now()) ? 0 : (f ? f.n : 0)) + 1;
        fails.set(key, { n, until: n >= MAX_FAILS ? Date.now() + LOCK_MS : 0 });
        return out(res, 401, { error: 'Sai tên đăng nhập hoặc mật khẩu' });
      }
      fails.delete(key);
      const role = u.role === 'admin' ? 'admin' : 'analyst';
      cookie(res, encodeURIComponent(makeToken(u.name, role, cfg.secret)), SESSION_S);
      return out(res, 200, { user: { username: u.name, role } });
    }

    if (path === '/api/register' && method === 'POST') {
      if (cfg.signup === 'off') return out(res, 403, { error: 'Đăng ký đang tắt.' });
      const k = 'reg|' + ip(req), now = Date.now();
      const rg = (fails.get(k) || { n: 0, until: 0 });
      if (rg.until && rg.until <= now) { rg.n = 0; rg.until = 0; }
      if (rg.n >= REG_MAX) return out(res, 429, { error: 'Đăng ký quá nhiều lần. Thử lại sau.' });
      const b = await body(req);
      const username = String(b.username || '').trim(), password = String(b.password || '');
      if (!validName(username)) return out(res, 400, { error: 'Tên đăng nhập hoặc email gồm 3-40 ký tự: chữ, số, dấu . _ - @ +' });
      if (password.length < 8 || password.length > 200) return out(res, 400, { error: 'Mật khẩu cần từ 8 đến 200 ký tự.' });
      const wantAdmin = b.admin === true || b.admin === '1';
      if (wantAdmin && !cfg.adminSignup) return out(res, 403, { error: 'Đăng ký quản trị viên đang tắt.' });
      if (wantAdmin) {
        if (!eq(sign(String(b.adminCode || ''), 'c'), sign(adminCode(), 'c'))) { rg.n++; rg.until = now + REG_WINDOW; fails.set(k, rg); return out(res, 403, { error: 'Mã quản trị không đúng.' }); }
      } else if (cfg.signup === 'invite') {
        const code = String(b.code || '');
        if (!eq(sign(code, 'c'), sign(process.env.REGISTER_CODE, 'c'))) { rg.n++; rg.until = now + REG_WINDOW; fails.set(k, rg); return out(res, 403, { error: 'Mã mời không đúng.' }); }
      }
      if (Object.keys(cfg.users).some(n => n.toLowerCase() === username.toLowerCase())) return out(res, 409, { error: 'Tên đăng nhập đã tồn tại.' });
      const salt = crypto.randomBytes(16);
      const hash = 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
      const rec = JSON.stringify({ role: wantAdmin ? 'admin' : 'analyst', hash, created_at: new Date().toISOString() });
      let created;
      if (hasRedis()) created = await redis(['SET', userKey(username), rec, 'NX']);
      else if (memUsers.has(userKey(username))) created = null;
      else { memUsers.set(userKey(username), rec); created = 'OK'; }
      if (created !== 'OK') return out(res, 409, { error: 'Tên đăng nhập đã tồn tại.' });
      rg.n++; rg.until = rg.until || now + REG_WINDOW; fails.set(k, rg);
      const name = username.toLowerCase();
      const role = wantAdmin ? 'admin' : 'analyst';
      cookie(res, encodeURIComponent(makeToken(name, role, cfg.secret)), SESSION_S);
      return out(res, 201, { user: { username: name, role } });
    }

    if (path === '/api/logout' && method === 'POST') { cookie(res, '', 0); return out(res, 200, { ok: true }); }

    if (!readToken(req, cfg.secret)) return out(res, 401, { error: 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.' });

    if (path.startsWith('/api/runs')) return out(res, 501, { error: 'Bản Vercel chưa bật lưu lần chạy. Kết quả vẫn xem và tải được trên trang.' });

    return out(res, 404, { error: 'Không tìm thấy' });
  } catch (e) {
    console.error(e);
    return out(res, 500, { error: 'Lỗi máy chủ' });
  }
};
