import { createHash, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { parseSnapshot } from '../shared/study-snapshot.ts';

const derive = promisify(scrypt);
const sessionAge = 30 * 24 * 60 * 60;
const cookieName = 'lexistep_session';
const minute = 60_000;
const maxSnapshot = 4 * 1024 * 1024;
const dummySalt = randomBytes(16).toString('hex');
let activeHashes = 0;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function hashPassword(password, salt) {
  if (activeHashes >= 2) throw new ApiError(429, '请求过多，请稍后重试。');
  activeHashes += 1;
  try {
    return await derive(password, salt, 64, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
  } finally {
    activeHashes -= 1;
  }
}

function validatePassword(password) {
  if (typeof password !== 'string' || [...password].length < 15 || Buffer.byteLength(password) > 512) {
    throw new ApiError(400, '密码至少需要 15 个字符，最多 512 字节。');
  }
}

function normalizedEmail(email) {
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    throw new ApiError(400, '请输入有效的邮箱地址。');
  }
  return email.trim().toLowerCase();
}

function sessionHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function publicUser({ id, username, email, nickname }) {
  return { id, username, email, nickname };
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readJson(request, limit = 8192) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new ApiError(415, '请求应使用 JSON。');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new ApiError(413, '提交的数据太大。');
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // Invalid JSON is reported below.
  }
  throw new ApiError(400, '请求内容无效。');
}

function allowedOrigin(request, origin) {
  if (origin) return request.headers.origin === origin;
  try {
    const source = new URL(request.headers.origin);
    return source.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(source.hostname) && source.host === request.headers.host;
  } catch {
    return false;
  }
}

export function createAccountApi({ database, origin, sendEmail, now = Date.now }) {
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, email TEXT COLLATE NOCASE UNIQUE,
      nickname TEXT NOT NULL DEFAULT '', salt TEXT NOT NULL, password_hash TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0, snapshot TEXT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  `);
  const codes = new Map();
  const attempts = new Map();
  const secureCookie = origin?.startsWith('https:') ? '; Secure' : '';

  function authRateLimit(request, path) {
    const time = now();
    for (const [key, value] of attempts) if (value.expires <= time) attempts.delete(key);
    const key = `${request.socket.remoteAddress ?? 'local'}:${path}`;
    const attempt = attempts.get(key) ?? { count: 0, expires: time + 10 * minute };
    if (attempt.count >= (path === '/api/auth/login' ? 15 : 10)) {
      throw new ApiError(429, '尝试次数过多，请稍后重试。');
    }
    attempt.count += 1;
    attempts.set(key, attempt);
  }

  function readSession(request) {
    const match = (request.headers.cookie ?? '').match(/(?:^|;\s*)lexistep_session=([a-f0-9]{64})(?:;|$)/);
    return match ? sessionHash(match[1]) : null;
  }

  function currentUser(request) {
    const session = readSession(request);
    return session && db.prepare(`SELECT users.* FROM users JOIN sessions ON users.id = sessions.user_id
      WHERE sessions.hash = ? AND sessions.expires > ?`).get(session, now());
  }

  function issueSession(request, response, id) {
    const token = randomBytes(32).toString('hex');
    const previous = readSession(request);
    if (previous) db.prepare('DELETE FROM sessions WHERE hash = ?').run(previous);
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now());
    db.prepare('INSERT INTO sessions (hash, user_id, expires) VALUES (?, ?, ?)').run(sessionHash(token), id, now() + sessionAge * 1000);
    response.setHeader('Set-Cookie', `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionAge}${secureCookie}`);
  }

  async function verifyPassword(user, password) {
    if (typeof password !== 'string' || Buffer.byteLength(password) > 512) return false;
    const actual = await hashPassword(password, user?.salt ?? dummySalt);
    return !!user && timingSafeEqual(actual, Buffer.from(user.password_hash, 'hex'));
  }

  function updatePassword(user, salt, hash) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const { changes } = db.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ? AND password_hash = ?')
        .run(salt, hash, user.id, user.password_hash);
      if (!changes) throw new ApiError(409, '密码已更新，请重新登录。');
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function consumeCode(email, purpose, submitted) {
    const key = `${purpose}:${email}`;
    const item = codes.get(key);
    if (!item || item.pending || item.expires <= now() || item.attempts >= 5) {
      throw new ApiError(400, '验证码已失效，请重新发送。');
    }
    if (submitted !== item.code) {
      item.attempts += 1;
      throw new ApiError(400, '验证码不正确。');
    }
    codes.delete(key);
  }

  async function sendCode({ email: rawEmail, purpose }) {
    if (!sendEmail || !['register', 'reset'].includes(purpose)) throw new ApiError(400, '当前未开启此邮箱验证功能。');
    const email = normalizedEmail(rawEmail);
    const exists = db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
    if (purpose === 'register' && exists) throw new ApiError(409, '该邮箱已经注册。');
    if (purpose === 'reset' && !exists) return;
    const time = now();
    for (const [key, item] of codes) if (item.expires <= time) codes.delete(key);
    const key = `${purpose}:${email}`;
    const previous = codes.get(key);
    if (previous && time < previous.sentAt + minute) throw new ApiError(429, '请等待一分钟再发送验证码。');
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    const item = { code, sentAt: time, expires: time + 10 * minute, attempts: 0, pending: true };
    codes.set(key, item);
    try {
      await sendEmail(email, code, purpose);
      item.pending = false;
    } catch {
      if (codes.get(key) === item) codes.delete(key);
      throw new ApiError(502, '邮件未能发送，请稍后重试。');
    }
  }

  const routes = {
    'GET /api/auth/me': (request, response) => {
      const user = currentUser(request);
      json(response, 200, { user: user ? publicUser(user) : null, emailVerification: !!sendEmail,
        revision: user?.revision ?? 0, snapshot: user?.snapshot ? parseSnapshot(user.snapshot) : null });
    },
    'POST /api/auth/send-code': async (request, response) => {
      authRateLimit(request, '/api/auth/send-code');
      await sendCode(await readJson(request));
      json(response, 200, { ok: true });
    },
    'POST /api/auth/register': async (request, response) => {
      authRateLimit(request, '/api/auth/register');
      const body = await readJson(request);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      if (!/^[a-z0-9][a-z0-9_.-]{2,23}$/i.test(username)) throw new ApiError(400, '用户名需为 3–24 位字母、数字、点、下划线或短横线，并以字母或数字开头。');
      validatePassword(body.password);
      const email = sendEmail ? normalizedEmail(body.email) : null;
      if (sendEmail && (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code))) throw new ApiError(400, '请输入 6 位邮箱验证码。');
      const salt = randomBytes(16).toString('hex');
      const hash = await hashPassword(body.password, salt);
      if (db.prepare('SELECT 1 FROM users WHERE username = ? OR email = ?').get(username, email)) {
        throw new ApiError(409, '用户名或邮箱已注册。');
      }
      if (sendEmail) consumeCode(email, 'register', body.code);
      const user = { id: randomUUID(), username, email, nickname: '' };
      const { changes } = db.prepare('INSERT INTO users (id, username, email, salt, password_hash) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
        .run(user.id, username, email, salt, hash.toString('hex'));
      if (!changes) throw new ApiError(409, '用户名或邮箱已注册。');
      issueSession(request, response, user.id);
      json(response, 201, { user });
    },
    'POST /api/auth/login': async (request, response) => {
      authRateLimit(request, '/api/auth/login');
      const { login, password } = await readJson(request);
      const identifier = typeof login === 'string' ? login.trim() : '';
      const user = db.prepare('SELECT * FROM users WHERE username = ? OR email = ?').get(identifier, identifier);
      if (!await verifyPassword(user, password)) throw new ApiError(401, '账号或密码错误。');
      const current = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
      if (current?.password_hash !== user.password_hash) throw new ApiError(401, '账号或密码错误。');
      issueSession(request, response, user.id);
      json(response, 200, { user: publicUser(user) });
    },
    'POST /api/auth/logout': async (request, response) => {
      const { accountId } = await readJson(request);
      checkAccount(request, accountId);
      db.prepare('DELETE FROM sessions WHERE hash = ?').run(readSession(request));
      response.setHeader('Set-Cookie', `${cookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie}`);
      json(response, 200, { ok: true });
    },
    'PUT /api/auth/profile': async (request, response) => {
      const { accountId, nickname: input } = await readJson(request);
      const user = checkAccount(request, accountId);
      const nickname = typeof input === 'string' ? input.trim() : '';
      if (typeof input !== 'string' || [...nickname].length > 24 || /[\p{C}]/u.test(nickname)) throw new ApiError(400, '昵称最多可输入 24 个字符。');
      db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(nickname, user.id);
      json(response, 200, { user: publicUser({ ...user, nickname }) });
    },
    'PUT /api/auth/password': async (request, response) => {
      authRateLimit(request, '/api/auth/password');
      const { accountId, currentPassword, password } = await readJson(request);
      const user = checkAccount(request, accountId);
      validatePassword(password);
      if (!await verifyPassword(user, currentPassword)) throw new ApiError(400, '当前密码不正确。');
      const salt = randomBytes(16).toString('hex');
      const hash = await hashPassword(password, salt);
      checkAccount(request, accountId);
      updatePassword(user, salt, hash.toString('hex'));
      issueSession(request, response, user.id);
      json(response, 200, { ok: true });
    },
    'POST /api/auth/reset-password': async (request, response) => {
      authRateLimit(request, '/api/auth/reset-password');
      if (!sendEmail) throw new ApiError(400, '当前未开启邮箱找回密码。');
      const { email: rawEmail, code, password } = await readJson(request);
      const email = normalizedEmail(rawEmail);
      validatePassword(password);
      const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (!user || typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new ApiError(400, '邮箱或验证码错误。');
      const salt = randomBytes(16).toString('hex');
      const hash = await hashPassword(password, salt);
      consumeCode(email, 'reset', code);
      updatePassword(user, salt, hash.toString('hex'));
      json(response, 200, { ok: true });
    },
    'PUT /api/progress': async (request, response) => {
      if (!currentUser(request)) throw new ApiError(401, '请重新登录。');
      const { accountId, revision, snapshot } = await readJson(request, maxSnapshot);
      const user = checkAccount(request, accountId);
      if (!Number.isSafeInteger(revision) || revision < 0 || !snapshot) throw new ApiError(400, '进度数据不完整。');
      let clean;
      try {
        clean = parseSnapshot(JSON.stringify(snapshot));
      } catch {
        throw new ApiError(400, '进度格式不正确。');
      }
      const serialized = JSON.stringify(clean);
      if (user.snapshot === serialized) return json(response, 200, { revision: user.revision });
      const { changes } = db.prepare('UPDATE users SET snapshot = ?, revision = revision + 1 WHERE id = ? AND revision = ?')
        .run(serialized, user.id, revision);
      if (!changes) throw new ApiError(409, '其他窗口已更新进度，请刷新后继续。');
      json(response, 200, { revision: revision + 1 });
    },
  };

  function checkAccount(request, accountId) {
    const user = currentUser(request);
    if (!user) throw new ApiError(401, '请重新登录。');
    if (accountId !== user.id) throw new ApiError(409, '当前账号已切换，请刷新页面。');
    return user;
  }

  return {
    close: () => db.close(),
    async handle(request, response, path) {
      try {
        const key = `${request.method} ${path}`;
        if (!Object.hasOwn(routes, key)) throw new ApiError(404, '接口不存在。');
        if (request.method !== 'GET' && !allowedOrigin(request, origin)) throw new ApiError(403, '请求来源不受信任。');
        await routes[key](request, response);
      } catch (error) {
        if (error instanceof ApiError) return json(response, error.status, { error: error.message });
        console.error('LexiStep account API failed', error.code ?? error.name);
        json(response, 500, { error: '账号服务暂时不可用。' });
      }
    },
  };
}
