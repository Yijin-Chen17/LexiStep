import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createAccountApi } from '../server/accounts.js';

const directory = new URL('../.lexistep/', import.meta.url);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
if (!password) throw new Error('请通过标准输入提供非空初始密码。');
const api = createAccountApi({ database: fileURLToPath(new URL('accounts.sqlite', directory)), adminPassword: password });
api.close();
console.log('管理员初始化完成；已有管理员的密码不会被修改。');
