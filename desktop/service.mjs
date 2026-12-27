import { createServer } from 'node:http';
import { randomBytes, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { createAccountApi } from '../server/accounts.js';
import { createStaticHandler } from '../server/static.js';

export async function startService(directory, resources) {
  // IndexedDB and localStorage belong to the exact origin. Reuse the port
  // across launches and upgrades, even when users also run the web edition.
  const portFile = join(directory, 'local-port');
  let port;
  try {
    port = Number(readFileSync(portFile, 'utf8'));
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('本机端口配置损坏。');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const secret = randomBytes(32).toString('hex');
  const serve = await createStaticHandler({ buildRoot: join(resources, 'web'), pdfRoot: join(resources, 'pdfjs') });
  let api;
  let origin;
  const server = createServer((req, res) => {
    if (!api || 'http://' + req.headers.host !== origin || req.headers['x-lexistep-app'] !== secret) {
      res.writeHead(403).end();
      return;
    }
    const path = req.url.split('?')[0];
    res.setHeader('X-Frame-Options', 'DENY');
    if (path.startsWith('/api/')) return api.handle(req, res, path);
    return serve(req, res, path);
  });
  try {
    for (let attempt = 0; ; attempt++) {
      const selected = port ?? randomInt(18000, 45000);
      try {
        server.listen(selected, '127.0.0.1');
        await once(server, 'listening');
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
        if (!port && attempt < 8) continue;
        throw new Error('本机端口 ' + selected + ' 被占用。请关闭占用该端口的程序后重试，原有学习数据已保留。');
      }
      origin = 'http://127.0.0.1:' + selected;
      if (!port) writeFileSync(portFile, String(selected), { flag: 'wx', mode: 0o600 });
      break;
    }
    api = createAccountApi({ database: join(directory, 'accounts.sqlite'), origin });
    return {
      origin, secret,
      close() { server.close(); server.closeAllConnections(); api.close(); },
    };
  } catch (error) {
    server.close();
    throw error;
  }
}
