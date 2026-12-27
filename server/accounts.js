import { createHash, randomBytes, randomInt, randomUUID, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { parseSnapshot } from '../shared/study-snapshot.ts';
import { readVocabulary } from '../client/src/vocabulary/vocabulary.ts';
import { readBundle } from '../client/src/gre/bundle.ts';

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
  if (typeof password !== 'string' || !password.length) {
    throw new ApiError(400, '请输入密码。');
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

function publicUser({ id, username, email, nickname, role = 'user', avatar = '' }) {
  return { id, username, email, nickname, role, avatar };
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

async function readBinary(request, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new ApiError(413, '题包文件太大。');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function sharedBookInfo(kind, content) {
  if (kind === 'vocabulary') {
    const words = readVocabulary(content);
    const sourceId = `csv-${createHash('sha256').update(content).digest('hex')}`;
    return { sourceId, itemCount: words.filter(word => word.keys.size).length };
  }
  const bytes = Buffer.from(content, 'base64');
  if (bytes.length > 64 * 1024 * 1024) throw new Error('题包过大。');
  const { bank } = await readBundle(new Blob([bytes]));
  return { sourceId: bank.bank_id, itemCount: bank.questions.length, category: bank.category ?? 'gre' };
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

export function createAccountApi({ database, origin, sendEmail, now = Date.now, adminPassword, onAdminCreated, onAdminPasswordChanged, requireAdmin: needsAdmin = false }) {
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
  const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
  if (!columns.has('role')) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
  if (!columns.has('avatar')) db.exec("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''");
  if (!columns.has('status')) db.exec("ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  db.exec(`CREATE TABLE IF NOT EXISTS shared_books (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, content TEXT NOT NULL, created INTEGER NOT NULL,
    source_id TEXT, item_count INTEGER, category TEXT
  )`);
  // Existing uploads can contain large ZIPs. Index each one on its first download.
  const bookColumns = new Set(db.prepare('PRAGMA table_info(shared_books)').all().map(column => column.name));
  if (!bookColumns.has('source_id')) db.exec('ALTER TABLE shared_books ADD COLUMN source_id TEXT');
  if (!bookColumns.has('category')) db.exec('ALTER TABLE shared_books ADD COLUMN category TEXT');
  if (!bookColumns.has('item_count')) db.exec('ALTER TABLE shared_books ADD COLUMN item_count INTEGER');
  db.exec(`
    CREATE TABLE IF NOT EXISTS gre_banks (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      bank_id TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'gre',
      bundle BLOB NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, bank_id)
    );
    CREATE TABLE IF NOT EXISTS gre_progress (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      bank_id TEXT NOT NULL,
      session_json TEXT,
      attempts_json TEXT NOT NULL DEFAULT '[]',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, bank_id)
    );
  `);
  if (!db.prepare('PRAGMA table_info(gre_banks)').all().some(column => column.name === 'category')) {
    db.exec("ALTER TABLE gre_banks ADD COLUMN category TEXT NOT NULL DEFAULT 'gre'");
  }
  if (needsAdmin && !adminPassword && !db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) {
    db.close();
    throw new Error('请先运行 npm run init:admin 初始化管理员。');
  }
  if (adminPassword && !db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) {
    validatePassword(adminPassword);
    if (db.prepare("SELECT 1 FROM users WHERE username = 'admin'").get()) throw new Error('用户名 admin 已被占用，无法初始化管理员。');
    const salt = randomBytes(16).toString('hex');
    const hash = scryptSync(adminPassword, salt, 64, { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
    onAdminCreated?.();
    db.prepare("INSERT INTO users (id, username, nickname, salt, password_hash, role) VALUES (?, 'admin', '', ?, ?, 'admin')")
      .run(randomUUID(), salt, hash.toString('hex'));
  }
  const codes = new Map();
  const attempts = new Map();
  const secureCookie = origin?.startsWith('https:') ? '; Secure' : '';

  function authRateLimit(request, path) {
    const time = now();
    for (const [key, value] of attempts) if (value.expires <= time) attempts.delete(key);
    const key = `${request.socket.remoteAddress ?? 'local'}:${path}`;
    const attempt = attempts.get(key) ?? { count: 0, expires: time + 10 * minute };
    if (attempt.count >= (path === '/api/auth/check-username' ? 120 : path === '/api/auth/login' ? 15 : 10)) {
      throw new ApiError(429, '尝试次数过多，请稍后重试。');
    }
    attempt.count += 1;
    attempts.set(key, attempt);
  }

  function readSession(request) {
    const match = (request.headers.cookie ?? '').match(/(?:^|;\s*)lexistep_session=([a-f0-9]{64})(?:;|$)/);
    return match ? sessionHash(match[1]) : null;
  }

  // Most requests only need the active identity. Avoid copying the user's
  // entire study snapshot and avatar from SQLite on each session check.
  const activeSession = `FROM users JOIN sessions ON users.id = sessions.user_id
    WHERE sessions.hash = ? AND sessions.expires > ? AND users.status = 'active'`;
  const profileColumns = 'users.id, username, email, nickname, role, avatar';
  const identityQuery = db.prepare(`SELECT users.id, role ${activeSession}`);
  const profileQuery = db.prepare(`SELECT ${profileColumns} ${activeSession}`);
  const accountQuery = db.prepare(`SELECT ${profileColumns}, revision, snapshot ${activeSession}`);
  const progressQuery = db.prepare(`SELECT users.id, revision, snapshot ${activeSession}`);
  const passwordQuery = db.prepare(`SELECT users.id, role, salt, password_hash ${activeSession}`);

  function currentUser(request, query = identityQuery) {
    const session = readSession(request);
    return session && query.get(session, now());
  }

  function requireUser(request, query) {
    const user = currentUser(request, query);
    if (!user) throw new ApiError(401, '请重新登录。');
    return user;
  }

  function checkAccount(request, accountId, query) {
    const user = requireUser(request, query);
    if (accountId !== user.id) throw new ApiError(409, '当前账号已切换，请刷新页面。');
    return user;
  }

  function greReader(request, params) {
    // Older clients didn't send accountId on GET. When supplied it must match,
    // even if another tab switched the cookie while a sync was in progress.
    return params.has('accountId') ? checkAccount(request, params.get('accountId')) : requireUser(request);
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
    if (typeof password !== 'string' || !password.length) return false;
    const actual = await hashPassword(password, user?.salt ?? dummySalt);
    return !!user && timingSafeEqual(actual, Buffer.from(user.password_hash, 'hex'));
  }

  function updatePassword(user, salt, hash) {
    db.exec('BEGIN IMMEDIATE');
    try {
      // A password reset for a member must not apply after promotion to admin.
      const { changes } = db.prepare('UPDATE users SET salt = ?, password_hash = ? WHERE id = ? AND password_hash = ? AND role = ?')
        .run(salt, hash, user.id, user.password_hash, user.role);
      if (!changes) throw new ApiError(409, '账号权限或密码已更新，请重新登录。');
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
    if (!sendEmail || !['register', 'reset', 'bind'].includes(purpose)) throw new ApiError(400, '当前未开启此邮箱验证功能。');
    const email = normalizedEmail(rawEmail);
    const exists = db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);
    if ((purpose === 'register' || purpose === 'bind') && exists) throw new ApiError(409, '该邮箱已经绑定账号。');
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
    'POST /api/auth/check-username': async (request, response) => {
      authRateLimit(request, '/api/auth/check-username');
      const { username: input } = await readJson(request);
      const username = typeof input === 'string' ? input.trim() : '';
      const valid = /^[a-z0-9][a-z0-9_.-]{2,23}$/i.test(username);
      const available = valid && username.toLowerCase() !== 'admin' && !db.prepare('SELECT 1 FROM users WHERE username = ?').get(username);
      json(response, 200, { available: !!available, valid });
    },
    'GET /api/auth/me': (request, response) => {
      const user = currentUser(request, accountQuery);
      json(response, 200, { user: user ? publicUser(user) : null, emailVerification: !!sendEmail,
        revision: user?.revision ?? 0, snapshot: user?.snapshot ? parseSnapshot(user.snapshot) : null });
    },
    'POST /api/auth/send-code': async (request, response) => {
      authRateLimit(request, '/api/auth/send-code');
      const body = await readJson(request);
      if (body.purpose === 'bind' && !currentUser(request)) throw new ApiError(401, '请先登录。');
      await sendCode(body);
      json(response, 200, { ok: true });
    },
    'POST /api/auth/register': async (request, response) => {
      authRateLimit(request, '/api/auth/register');
      const body = await readJson(request);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      if (!/^[a-z0-9][a-z0-9_.-]{2,23}$/i.test(username)) throw new ApiError(400, '用户名需为 3–24 位字母、数字、点、下划线或短横线，并以字母或数字开头。');
      if (username.toLowerCase() === 'admin') throw new ApiError(400, '该用户名为系统保留。');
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
      json(response, 201, { user: publicUser(user) });
    },
    'POST /api/auth/login': async (request, response) => {
      authRateLimit(request, '/api/auth/login');
      const { login, password } = await readJson(request);
      const identifier = typeof login === 'string' ? login.trim() : '';
      const user = db.prepare('SELECT id, salt, password_hash FROM users WHERE username = ? OR email = ?').get(identifier, identifier);
      const current = await verifyPassword(user, password) && db.prepare(
        `SELECT ${profileColumns} FROM users WHERE id = ? AND password_hash = ? AND status = 'active'`
      ).get(user.id, user.password_hash);
      if (!current) throw new ApiError(401, '账号或密码错误，或账号已停用。');
      issueSession(request, response, current.id);
      json(response, 200, { user: publicUser(current) });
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
      const user = checkAccount(request, accountId, profileQuery);
      const nickname = typeof input === 'string' ? input.trim() : '';
      if (typeof input !== 'string' || [...nickname].length > 24 || /[\p{C}]/u.test(nickname)) throw new ApiError(400, '昵称最多可输入 24 个字符。');
      db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(nickname, user.id);
      json(response, 200, { user: publicUser({ ...user, nickname }) });
    },
    'PUT /api/auth/avatar': async (request, response) => {
      const { accountId, avatar } = await readJson(request, 400_000);
      const user = checkAccount(request, accountId, profileQuery);
      if (typeof avatar !== 'string' || (avatar && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(avatar)) || avatar.length > 350_000) throw new ApiError(400, '头像须为不超过 256 KB 的 PNG、JPEG 或 WebP 图片。');
      if (avatar) {
        const [header, data] = avatar.split(',');
        const bytes = Buffer.from(data, 'base64');
        const valid = header.includes('png') ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) : header.includes('jpeg') ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
        if (!valid || bytes.length > 256_000) throw new ApiError(400, '头像图片格式无效或文件过大。');
      }
      db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(avatar, user.id);
      json(response, 200, { user: publicUser({ ...user, avatar }) });
    },
    'PUT /api/auth/email': async (request, response) => {
      if (!sendEmail) throw new ApiError(400, '当前未开启邮箱验证。');
      const { accountId, email: input, code } = await readJson(request);
      const user = checkAccount(request, accountId, profileQuery);
      if (user.email) throw new ApiError(400, '账号已绑定邮箱。');
      const email = normalizedEmail(input);
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new ApiError(409, '该邮箱已经绑定账号。');
      consumeCode(email, 'bind', code);
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, user.id);
      json(response, 200, { user: publicUser({ ...user, email }) });
    },
    'GET /api/admin/users': (request, response) => {
      requireAdmin(request);
      json(response, 200, { users: db.prepare('SELECT id, username, email, nickname, role, status FROM users ORDER BY username').all() });
    },
    'PUT /api/admin/user': async (request, response) => {
      const { id, status } = await readJson(request);
      const admin = requireAdmin(request);
      if (typeof id !== 'string') throw new ApiError(400, '账号编号无效。');
      if (!['active', 'banned'].includes(status)) throw new ApiError(400, '账号状态无效。');
      const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id);
      if (!target) throw new ApiError(404, '账号不存在。');
      if (target.role === 'admin' || target.id === admin.id) throw new ApiError(403, '不能停用管理员账号。');
      db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
      if (status === 'banned') db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      json(response, 200, { ok: true });
    },
    'PUT /api/admin/role': async (request, response) => {
      const { id, role } = await readJson(request);
      requireAdmin(request);
      if (typeof id !== 'string' || role !== 'admin') throw new ApiError(400, '权限设置无效。');
      const target = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
      if (!target) throw new ApiError(404, '账号不存在。');
      db.prepare("UPDATE users SET role = 'admin', status = 'active' WHERE id = ?").run(id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      json(response, 200, { ok: true });
    },
    'PUT /api/admin/reset-password': async (request, response) => {
      const { id, password } = await readJson(request);
      requireAdmin(request);
      if (typeof id !== 'string') throw new ApiError(400, '账号编号无效。');
      validatePassword(password);
      const user = db.prepare('SELECT id, role, password_hash FROM users WHERE id = ?').get(id);
      if (!user) throw new ApiError(404, '账号不存在。');
      if (user.role === 'admin') throw new ApiError(403, '请通过账号设置修改管理员密码。');
      const salt = randomBytes(16).toString('hex');
      const hash = await hashPassword(password, salt);
      requireAdmin(request);
      updatePassword(user, salt, hash.toString('hex'));
      json(response, 200, { ok: true });
    },
    'GET /api/shared/books': (request, response) => {
      const books = db.prepare(`SELECT id, kind, name, created, source_id AS sourceId, item_count AS itemCount, category
        FROM shared_books ORDER BY created DESC`).all();
      json(response, 200, { books });
    },
    'POST /api/shared/digest': async (request, response) => {
      const { csv } = await readJson(request, 4 * 1024 * 1024);
      if (typeof csv !== 'string') throw new ApiError(400, '词库格式无效。');
      json(response, 200, { digest: createHash('sha256').update(csv).digest('hex') });
    },
    'GET /api/shared/book': async (request, response) => {
      const id = new URL(request.url ?? '', 'http://localhost').searchParams.get('id');
      const book = db.prepare(`SELECT id, kind, name, content, source_id AS sourceId, item_count AS itemCount, category
        FROM shared_books WHERE id = ?`).get(id);
      if (!book) throw new ApiError(404, '资料不存在。');
      if (!book.sourceId || book.itemCount === null) {
        try {
          Object.assign(book, await sharedBookInfo(book.kind, book.content));
        } catch {
          throw new ApiError(400, '公共资料格式有误，请联系管理员重新发布。');
        }
        db.prepare('UPDATE shared_books SET source_id = ?, item_count = ?, category = ? WHERE id = ?').run(book.sourceId, book.itemCount, book.category ?? null, id);
      }
      json(response, 200, { book });
    },
    'POST /api/admin/books': async (request, response) => {
      requireAdmin(request);
      const { kind, name, content } = await readJson(request, 90 * 1024 * 1024);
      if (!['vocabulary', 'questions'].includes(kind) || typeof name !== 'string' || !name.trim() || name.length > 200 || typeof content !== 'string' || !content || content.length > (kind === 'vocabulary' ? 3_000_000 : 89_500_000)) throw new ApiError(400, '资料格式或大小无效。');
      if (kind === 'questions' && !/^[A-Za-z0-9+/]+={0,2}$/.test(content)) throw new ApiError(400, '题包格式无效。');
      let info;
      try { info = await sharedBookInfo(kind, content); }
      catch { throw new ApiError(400, '词库或题包格式无效。'); }
      requireAdmin(request);
      const id = randomUUID();
      db.prepare('INSERT INTO shared_books (id, kind, name, content, created, source_id, item_count, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, kind, name.trim(), content, now(), info.sourceId, info.itemCount, info.category ?? null);
      json(response, 201, { id });
    },
    'POST /api/admin/delete-book': async (request, response) => {
      const { id } = await readJson(request);
      requireAdmin(request);
      if (typeof id !== 'string') throw new ApiError(400, '资料编号无效。');
      db.prepare('DELETE FROM shared_books WHERE id = ?').run(id);
      json(response, 200, { ok: true });
    },
    'PUT /api/auth/password': async (request, response) => {
      authRateLimit(request, '/api/auth/password');
      const { accountId, currentPassword, password } = await readJson(request);
      const user = checkAccount(request, accountId, passwordQuery);
      validatePassword(password);
      if (!await verifyPassword(user, currentPassword)) throw new ApiError(400, '当前密码不正确。');
      const salt = randomBytes(16).toString('hex');
      const hash = await hashPassword(password, salt);
      checkAccount(request, accountId);
      updatePassword(user, salt, hash.toString('hex'));
      if (user.role === 'admin') onAdminPasswordChanged?.();
      issueSession(request, response, user.id);
      json(response, 200, { ok: true });
    },
    'POST /api/auth/reset-password': async (request, response) => {
      authRateLimit(request, '/api/auth/reset-password');
      if (!sendEmail) throw new ApiError(400, '当前未开启邮箱找回密码。');
      const { email: rawEmail, code, password } = await readJson(request);
      const email = normalizedEmail(rawEmail);
      validatePassword(password);
      const user = db.prepare('SELECT id, role, status, password_hash FROM users WHERE email = ?').get(email);
      if (!user || user.status !== 'active' || typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new ApiError(400, '邮箱或验证码错误。');
      const salt = randomBytes(16).toString('hex');
      const hash = await hashPassword(password, salt);
      consumeCode(email, 'reset', code);
      updatePassword(user, salt, hash.toString('hex'));
      json(response, 200, { ok: true });
    },
    'PUT /api/progress': async (request, response) => {
      requireUser(request);
      const { accountId, revision, snapshot } = await readJson(request, maxSnapshot);
      const user = checkAccount(request, accountId, progressQuery);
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
    'GET /api/gre/sync': (request, response) => {
      const user = greReader(request, new URL(request.url ?? '', 'http://localhost').searchParams);
      const banks = db.prepare('SELECT bank_id, title, category, updated_at FROM gre_banks WHERE user_id = ? ORDER BY updated_at DESC').all(user.id);
      const rows = db.prepare('SELECT bank_id, session_json, attempts_json, updated_at FROM gre_progress WHERE user_id = ?').all(user.id);
      const progress = rows.map((row) => ({
        bank_id: row.bank_id,
        session: row.session_json ? JSON.parse(row.session_json) : null,
        attempts: JSON.parse(row.attempts_json),
        updated_at: row.updated_at,
      }));
      json(response, 200, { banks, progress });
    },
    'GET /api/gre/bank': (request, response) => {
      const params = new URL(request.url ?? '', 'http://localhost').searchParams;
      const user = greReader(request, params);
      const bankId = params.get('id') ?? '';
      if (!/^[a-z\d][a-z\d_-]{0,95}$/i.test(bankId)) throw new ApiError(400, '题库编号无效。');
      const row = db.prepare('SELECT bundle FROM gre_banks WHERE user_id = ? AND bank_id = ?').get(user.id, bankId);
      if (!row) throw new ApiError(404, '云端没有该题库。');
      response.writeHead(200, { 'Content-Type': 'application/zip', 'Cache-Control': 'no-store' });
      response.end(row.bundle);
    },
    'PUT /api/gre/bank': async (request, response) => {
      const params = new URL(request.url ?? '', 'http://localhost').searchParams;
      const accountId = params.get('accountId');
      checkAccount(request, accountId);
      const bankId = params.get('id') ?? '';
      if (!/^[a-z\d][a-z\d_-]{0,95}$/i.test(bankId)) throw new ApiError(400, '题库编号无效。');
      const bytes = await readBinary(request, 65 * 1024 * 1024);
      let bank;
      try {
        ({ bank } = await readBundle(new Blob([bytes])));
      } catch {
        throw new ApiError(400, '题包格式无效或图片损坏。');
      }
      if (bank.bank_id !== bankId) throw new ApiError(400, '题包编号不匹配。');
      const user = checkAccount(request, accountId);
      const updatedAt = now();
      db.prepare(`INSERT INTO gre_banks (user_id, bank_id, title, category, bundle, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, bank_id) DO UPDATE SET title = excluded.title, category = excluded.category, bundle = excluded.bundle, updated_at = excluded.updated_at`)
        .run(user.id, bank.bank_id, bank.title, bank.category ?? 'gre', bytes, updatedAt);
      json(response, 200, { ok: true, updatedAt });
    },
    'POST /api/gre/delete-bank': async (request, response) => {
      const { accountId, bankId } = await readJson(request);
      const user = checkAccount(request, accountId);
      if (typeof bankId !== 'string' || !/^[a-z\d][a-z\d_-]{0,95}$/i.test(bankId)) throw new ApiError(400, '题库编号无效。');
      db.prepare('DELETE FROM gre_banks WHERE user_id = ? AND bank_id = ?').run(user.id, bankId);
      db.prepare('DELETE FROM gre_progress WHERE user_id = ? AND bank_id = ?').run(user.id, bankId);
      json(response, 200, { ok: true });
    },
    'PUT /api/gre/progress': async (request, response) => {
      requireUser(request);
      const { accountId, bankId, session, attempts } = await readJson(request, maxSnapshot);
      const user = checkAccount(request, accountId);
      if (typeof bankId !== 'string' || !/^[a-z\d][a-z\d_-]{0,95}$/i.test(bankId)) throw new ApiError(400, '题库编号无效。');
      if (!Array.isArray(attempts) || attempts.length > 5000) throw new ApiError(400, '作答记录格式无效。');
      if (session !== null && session !== undefined && (typeof session !== 'object' || Array.isArray(session) || !Array.isArray(session.queue))) {
        throw new ApiError(400, '练习进度格式无效。');
      }
      const updatedAt = now();
      const sessionJson = session ? JSON.stringify(session) : null;
      const attemptsJson = JSON.stringify(attempts);
      db.prepare(`INSERT INTO gre_progress (user_id, bank_id, session_json, attempts_json, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, bank_id) DO UPDATE SET session_json = excluded.session_json, attempts_json = excluded.attempts_json, updated_at = excluded.updated_at`)
        .run(user.id, bankId, sessionJson, attemptsJson, updatedAt);
      json(response, 200, { ok: true, updatedAt });
    },
  };

  function requireAdmin(request) {
    const user = currentUser(request);
    if (!user) throw new ApiError(401, '请先登录。');
    if (user.role !== 'admin') throw new ApiError(403, '需要管理员权限。');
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
