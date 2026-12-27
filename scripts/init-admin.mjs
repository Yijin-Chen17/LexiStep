import { readFileSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { createAccountApi } from '../server/accounts.js';

async function readPassword() {
  if (!process.stdin.isTTY) return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  // Use terminal editing without an output stream so no password is echoed.
  const input = createInterface({ input: process.stdin, terminal: true, historySize: 0 });
  try {
    process.stderr.write('管理员初始密码（输入不显示）：');
    const password = await input.question('');
    process.stderr.write('\n再次输入密码：');
    if (await input.question('') !== password) throw new Error('两次输入的密码不一致。');
    return password;
  } finally {
    input.close();
    process.stderr.write('\n');
  }
}

const password = await readPassword();
if (!password) throw new Error('管理员初始密码不能为空。');
const directory = new URL('../.lexistep/', import.meta.url);
mkdirSync(directory, { recursive: true, mode: 0o700 });
let created = false;
const api = createAccountApi({
  database: fileURLToPath(new URL('accounts.sqlite', directory)),
  adminPassword: password,
  onAdminCreated: () => { created = true; },
});
api.close();
console.log(created ? '已创建管理员 admin。' : '管理员已存在，密码未修改。');
