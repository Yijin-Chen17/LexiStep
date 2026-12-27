import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createAccountApi } from './server/accounts.js';
import { createStaticHandler } from './server/static.js';
import { loadMailConfig, createSmtpSender } from './server/mail.js';
import { home, dataDirectory } from './server/paths.js';

const port = Number(process.env.LEXISTEP_PORT || 4173);
const host = process.env.LEXISTEP_HOST || '127.0.0.1';
const origin = process.env.LEXISTEP_ORIGIN ? new URL(process.env.LEXISTEP_ORIGIN).origin : undefined;
const apiKey = process.env.RESEND_API_KEY;
const sender = process.env.LEXISTEP_MAIL_FROM;
const smtpSender = createSmtpSender(loadMailConfig(home));
if (Boolean(apiKey) !== Boolean(sender)) throw new Error('请同时设置 RESEND_API_KEY 和 LEXISTEP_MAIL_FROM。');
if (process.argv.includes('--check')) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(fileURLToPath(new URL('accounts.sqlite', dataDirectory)), { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) throw new Error('请先初始化管理员。');
  } finally { db.close(); }
  console.log('服务配置、运行依赖和管理员记录检查通过。');
  process.exit(0);
}
mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
const api = createAccountApi({
  database: fileURLToPath(new URL('accounts.sqlite', dataDirectory)),
  origin,
  requireAdmin: true,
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
