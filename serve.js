import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createAccountApi } from './server/accounts.js';
import { createStaticHandler } from './server/static.js';
import { loadMailConfig, createSmtpSender } from './server/mail.js';

const port = Number(process.env.LEXISTEP_PORT || 4173);
const host = process.env.LEXISTEP_HOST || '127.0.0.1';
const origin = process.env.LEXISTEP_ORIGIN ? new URL(process.env.LEXISTEP_ORIGIN).origin : undefined;
const apiKey = process.env.RESEND_API_KEY;
const sender = process.env.LEXISTEP_MAIL_FROM;
const smtpSender = createSmtpSender(loadMailConfig());
if (Boolean(apiKey) !== Boolean(sender)) throw new Error('请同时设置 RESEND_API_KEY 和 LEXISTEP_MAIL_FROM。');
const dataDirectory = new URL('./.lexistep/', import.meta.url);
mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
const adminFile = new URL('admin-password', dataDirectory);
const configuredAdminPassword = process.env.LEXISTEP_ADMIN_PASSWORD;
const adminPassword = configuredAdminPassword || (existsSync(adminFile) ? readFileSync(adminFile, 'utf8').trim() : randomBytes(24).toString('base64url'));
const api = createAccountApi({
  database: fileURLToPath(new URL('accounts.sqlite', dataDirectory)),
  origin,
  adminPassword,
  onAdminCreated: () => {
    if (!configuredAdminPassword && !existsSync(adminFile)) writeFileSync(adminFile, `${adminPassword}\n`, { mode: 0o600, flag: 'wx' });
    console.log('管理员账号 admin 已初始化；请使用配置的密码或 .lexistep/admin-password 登录并修改密码。');
  },
  onAdminPasswordChanged: () => { if (existsSync(adminFile)) unlinkSync(adminFile); },
  sendEmail: smtpSender || (apiKey ? async (email, code, purpose) => {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: sender, to: [email], subject: `LexiStep ${purpose === 'reset' ? '密码重置' : '注册'}验证码`,
        text: `验证码为 ${code}，10 分钟内有效。` }),
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('发信服务未接受请求');
  } : undefined),
});

const serveStatic = await createStaticHandler({ apiOnly: process.argv.includes('--api-only') });
const server = createServer((request, response) => {
  const path = request.url.split('?')[0];
  if (path.startsWith('/api/')) return api.handle(request, response, path);
  return serveStatic(request, response, path);
});

server.on('error', (error) => {
  console.error(`LexiStep 无法启动：${error.message}`);
  api.close();
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`LexiStep · http://${host}:${server.address().port}`);
});
