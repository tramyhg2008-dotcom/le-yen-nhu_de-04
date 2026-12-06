#!/usr/bin/env node
'use strict';
// Tạo chuỗi AUTH_USERS cho Vercel.
//   node tools/hash-password.js <tên> [admin|analyst]
// Có thể gọi nhiều lần rồi gộp các cặp lại vào một đối tượng JSON.
const crypto = require('crypto');
const readline = require('readline');
const [name, role = 'analyst'] = process.argv.slice(2);
if (!name || !/^[A-Za-z0-9_.-]{3,40}$/.test(name) || !['admin', 'analyst'].includes(role)) {
  console.log('Cách dùng: node tools/hash-password.js <tên 3-40 ký tự> [admin|analyst]'); process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const q = 'Mật khẩu cho ' + name + ' (tối thiểu 8 ký tự): ';
rl._writeToOutput = s => { if (s.includes(q)) process.stdout.write(s); };
const go = pw => {
  if (String(pw).length < 8) { console.log('Mật khẩu cần ít nhất 8 ký tự.'); process.exit(1); }
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  const entry = { role, hash: 'scrypt$' + salt.toString('hex') + '$' + h.toString('hex') };
  console.log('\nDán vào AUTH_USERS (gộp nhiều người dùng trong một đối tượng JSON):\n');
  console.log(JSON.stringify({ [name]: entry }));
};
if (process.env.NEW_PASSWORD) { rl.close(); go(process.env.NEW_PASSWORD); }
else rl.question(q, a => { rl.close(); go(a); });
