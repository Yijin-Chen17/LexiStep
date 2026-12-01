import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createAccountApi } from './server/accounts.js';

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/src/main.js', ['src/main.js', 'text/javascript']],
  ['/src/account-ui.js', ['src/account-ui.js', 'text/javascript']],
  ['/src/study.js', ['src/study.js', 'text/javascript']],
  ['/src/vocabulary.js', ['src/vocabulary.js', 'text/javascript']],
  ['/gre-words1300.csv', ['gre-words1300.csv', 'text/csv']],
]);
const port = Number(process.env.LEXISTEP_PORT || 4173);
const origin = process.env.LEXISTEP_ORIGIN ? new URL(process.env.LEXISTEP_ORIGIN).origin : undefined;
const apiKey = process.env.RESEND_API_KEY;
const sender = process.env.LEXISTEP_MAIL_FROM;
if (Boolean(apiKey) !== Boolean(sender)) throw new Error('请同时设置 RESEND_API_KEY 和 LEXISTEP_MAIL_FROM。');
const dataDirectory = new URL('./.lexistep/', import.meta.url);
mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
const api = createAccountApi({
  database: fileURLToPath(new URL('accounts.sqlite', dataDirectory)),
  origin,
  sendEmail: apiKey ? async (email, code, purpose) => {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: sender, to: [email], subject: `LexiStep ${purpose === 'reset' ? '密码重置' : '注册'}验证码`,
        text: `验证码为 ${code}，10 分钟内有效。` }),
      signal: AbortSignal.timeout(8000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error('发信服务未接受请求');
  } : undefined,
});

const server = createServer(async (request, response) => {
  const path = request.url.split('?')[0];
  if (path.startsWith('/api/')) return api.handle(request, response, path);
  const file = files.get(path);
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  try {
    const [path, mime] = file;
    const body = await readFile(new URL(path, import.meta.url));
    response.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': 'no-cache' });
    response.end(body);
  } catch (error) {
    console.error(error.message);
    response.writeHead(500).end();
  }
});

server.on('error', (error) => {
  console.error(`LexiStep 无法启动：${error.message}`);
  api.close();
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => {
  console.log(`LexiStep · http://127.0.0.1:${server.address().port}`);
});
