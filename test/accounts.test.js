import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createAccountApi } from '../server/accounts.js';
import { createSnapshot } from '../shared/study-snapshot.ts';
import { writeBundle } from '../client/src/gre/bundle.ts';
import { readingBank } from '../client/src/ielts/banks.ts';
import { sampleBank } from '../client/src/gre/sample.ts';

const password = 'sample passphrase one';
const replacement = 'sample passphrase two';
const site = 'http://127.0.0.1:4173';

function client(api) {
  let cookie;
  return {
    get cookie() { return cookie; },
    async call(method, path, body, { origin = site, cookieOverride = cookie } = {}) {
      const request = body instanceof Readable ? body : Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
      request.method = method;
      request.url = `/api/${path}`;
      request.headers = { host: '127.0.0.1:4173', origin, cookie: cookieOverride, 'content-type': 'application/json' };
      request.socket = { remoteAddress: '127.0.0.1' };
      const headers = {};
      const response = {
        setHeader(name, value) { headers[name.toLowerCase()] = value; },
        writeHead(status) { this.status = status; },
        end(bytes) { this.data = JSON.parse(bytes); },
      };
      await api.handle(request, response, request.url.split('?')[0]);
      if (headers['set-cookie']) cookie = headers['set-cookie'].split(';')[0];
      return { status: response.status, data: response.data, headers };
    },
  };
}

test('registers separate accounts, stores private snapshots, updates nicknames and revokes sessions', async (t) => {
  const api = createAccountApi({ database: ':memory:' });
  t.after(api.close);
  const first = client(api);
  const second = client(api);
  const anonymous = client(api);
  assert.equal((await anonymous.call('GET', 'auth/me')).data.user, null);
  assert.equal((await anonymous.call('PUT', 'progress', {}, { origin: 'https://example.test' })).status, 403);
  assert.equal((await anonymous.call('PUT', 'progress', {})).status, 401);
  const registration = await first.call('POST', 'auth/register', { username: 'ReaderA', password });
  assert.equal(registration.status, 201);
  assert.match(registration.headers['set-cookie'], /HttpOnly; SameSite=Strict/);
  const idA = registration.data.user.id;
  const idB = (await second.call('POST', 'auth/register', { username: 'ReaderB', password })).data.user.id;
  assert.ok(idA && idB && idA !== idB);
  const snapshot = createSnapshot();
  snapshot.decks.gre = { offset: 17, memory: [{ id: 'acclivity', lastDay: 20789, stability: 2, dueDay: 20791 }] };
  snapshot.plan = { newWords: 15, reviews: 30, mode: 'choice', timeZone: 'Asia/Shanghai' };
  snapshot.daily = { date: '2026-12-01', normal: 7, review: 2 };
  assert.equal((await first.call('PUT', 'progress', { accountId: idA, revision: 0, snapshot })).data.revision, 1);
  assert.equal((await first.call('PUT', 'progress', { accountId: idA, revision: 0, snapshot })).data.revision, 1);
  assert.equal((await first.call('PUT', 'progress', { accountId: idA, revision: 0, snapshot: createSnapshot() })).status, 409);
  assert.equal((await second.call('PUT', 'progress', { accountId: idA, revision: 1, snapshot })).status, 409);
  assert.equal((await second.call('GET', 'auth/me')).data.snapshot, null);
  const saved = (await first.call('GET', 'auth/me')).data.snapshot;
  assert.equal(saved.decks.gre.offset, 17);
  assert.deepEqual(saved.decks.gre.memory, snapshot.decks.gre.memory);
  assert.deepEqual(saved.plan, snapshot.plan);
  assert.deepEqual(saved.daily, snapshot.daily);
  assert.equal((await first.call('PUT', 'auth/profile', { accountId: idA, nickname: '背词的人' })).data.user.nickname, '背词的人');
  const stale = first.cookie;
  assert.equal((await first.call('POST', 'auth/logout', { accountId: idA })).status, 200);
  assert.equal((await first.call('GET', 'auth/me', undefined, { cookieOverride: stale })).data.user, null);
  assert.equal((await first.call('POST', 'auth/login', { login: 'readera', password: 'incorrect' })).status, 401);
  assert.equal((await first.call('POST', 'auth/login', { login: 'readera', password })).data.user.nickname, '背词的人');
  assert.equal((await first.call('GET', 'auth/me')).data.snapshot.decks.gre.offset, 17);
  const anotherBrowser = client(api);
  assert.equal((await anotherBrowser.call('POST', 'auth/login', { login: 'readera', password })).status, 200);
  const beforeChange = first.cookie;
  assert.equal((await first.call('PUT', 'auth/password', { accountId: idA, currentPassword: password, password: replacement })).status, 200);
  assert.notEqual(first.cookie, beforeChange);
  assert.equal((await anotherBrowser.call('GET', 'auth/me')).data.user, null);
  assert.equal((await first.call('GET', 'auth/me')).data.user.username, 'ReaderA');
  assert.equal((await second.call('GET', 'auth/me')).data.user.username, 'ReaderB');
});

test('verifies registration and password reset codes through the configured mail adapter', async (t) => {
  const messages = [];
  let time = 1_000_000;
  const api = createAccountApi({ database: ':memory:', now: () => time, sendEmail: async (...info) => { messages.push(info); } });
  t.after(api.close);
  const user = client(api);
  const email = 'student@example.test';
  assert.equal((await user.call('GET', 'auth/me')).data.emailVerification, true);
  assert.equal((await user.call('POST', 'auth/send-code', { email, purpose: 'register' })).status, 200);
  assert.equal((await user.call('POST', 'auth/send-code', { email, purpose: 'register' })).status, 429);
  assert.equal(messages.length, 1);
  const [recipient, registrationCode, purpose] = messages[0];
  assert.equal(recipient, email);
  assert.equal(purpose, 'register');
  const body = { email, username: 'student', password };
  const wrong = registrationCode === '123456' ? '000000' : '123456';
  assert.equal((await user.call('POST', 'auth/register', { ...body, code: wrong })).status, 400);
  assert.equal((await user.call('POST', 'auth/register', { ...body, code: registrationCode })).status, 201);
  assert.equal((await user.call('POST', 'auth/register', { ...body, username: 'student2', code: registrationCode })).status, 409);
  assert.equal((await user.call('POST', 'auth/send-code', { email, purpose: 'reset' })).status, 200);
  time += 11 * 60_000;
  assert.equal((await user.call('POST', 'auth/reset-password', { email, code: messages[1][1], password: replacement })).status, 400);
  assert.equal((await user.call('POST', 'auth/send-code', { email, purpose: 'reset' })).status, 200);
  assert.equal((await user.call('POST', 'auth/reset-password', { email, code: messages[2][1], password: replacement })).status, 200);
  assert.equal((await user.call('GET', 'auth/me')).data.user, null);
  assert.equal((await user.call('POST', 'auth/login', { login: email, password: replacement })).status, 200);
});

test('persists account sessions and study data across server restarts', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lexistep-auth-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const database = join(directory, 'test.sqlite');
  const api = createAccountApi({ database, origin: 'https://lexistep.example.test' });
  const browser = client(api);
  const config = { origin: 'https://lexistep.example.test' };
  let id;
  try {
    const result = await browser.call('POST', 'auth/register', { username: 'persistent', password }, config);
    assert.match(result.headers['set-cookie'], /; Secure$/);
    id = result.data.user.id;
    assert.equal((await browser.call('PUT', 'progress', { accountId: id, revision: 0, snapshot: createSnapshot() }, config)).status, 200);
  } finally {
    api.close();
  }
  const restarted = createAccountApi({ database, origin: config.origin });
  try {
    const result = await client(restarted).call('GET', 'auth/me', undefined, { cookieOverride: browser.cookie });
    assert.equal(result.data.user.id, id);
    assert.equal(result.data.revision, 1);
  } finally {
    restarted.close();
  }
});

test('preserves existing shared books and indexes a legacy upload on first download', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lexistep-shared-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const database = join(directory, 'legacy.sqlite');
  const csv = 'word,definition\nexample,例子\nEXAMPLE,示例\nother,English only';
  const old = new DatabaseSync(database);
  try {
    old.exec('CREATE TABLE shared_books (id TEXT PRIMARY KEY, kind TEXT, name TEXT, content TEXT, created INTEGER)');
    old.prepare('INSERT INTO shared_books VALUES (?, ?, ?, ?, ?)').run('legacy', 'vocabulary', '示例', csv, 120);
  } finally {
    old.close();
  }
  const api = createAccountApi({ database });
  try {
    const guest = client(api);
    const initial = (await guest.call('GET', 'shared/books')).data.books[0];
    assert.equal(initial.sourceId, null);
    assert.equal(initial.content, undefined);
    const downloaded = (await guest.call('GET', 'shared/book?id=legacy')).data.book;
    assert.equal(downloaded.content, csv);
    const indexed = (await guest.call('GET', 'shared/books')).data.books[0];
    assert.equal(indexed.itemCount, 1);
    assert.equal(indexed.sourceId, `csv-${createHash('sha256').update(csv).digest('hex')}`);
    assert.equal(indexed.created, 120);
  } finally {
    api.close();
  }
});

test('bootstraps an administrator and restricts account and shared-book management', async (t) => {
  const api = createAccountApi({ database: ':memory:', adminPassword: password });
  t.after(api.close);
  const admin = client(api); const member = client(api); const guest = client(api);
  const login = await admin.call('POST', 'auth/login', { login: 'admin', password });
  assert.equal(login.data.user.role, 'admin');
  const registered = await member.call('POST', 'auth/register', { username: 'reader', password });
  const id = registered.data.user.id;
  assert.equal(registered.data.user.role, 'user');
  assert.equal((await member.call('GET', 'admin/users')).status, 403);
  assert.equal((await guest.call('POST', 'admin/books', { kind: 'vocabulary', name: 'Words', content: 'word,definition\nhello,你好' })).status, 401);
  assert.equal((await member.call('POST', 'admin/books', { kind: 'vocabulary', name: 'Words', content: 'word,definition\nhello,你好' })).status, 403);
  assert.equal((await admin.call('POST', 'admin/books', { kind: 'vocabulary', name: 'Bad', content: 'invalid' })).status, 400);
  assert.equal((await admin.call('POST', 'admin/books', { kind: 'vocabulary', name: 'Words', content: 'word,definition\nhello,你好' })).status, 201);
  assert.equal((await guest.call('GET', 'shared/books')).data.books[0].name, 'Words');
  const content = Buffer.from(await (await writeBundle(sampleBank, new Map())).arrayBuffer()).toString('base64');
  assert.equal((await admin.call('POST', 'admin/books', { kind: 'questions', name: '练习', content })).status, 201);
  const { books } = (await guest.call('GET', 'shared/books')).data;
  const questions = books.find(book => book.kind === 'questions');
  assert.equal(questions.sourceId, sampleBank.bank_id);
  assert.equal(questions.category, 'gre');
  const readingZip = await writeBundle(readingBank, new Map());
  const readingContent = Buffer.from(await readingZip.arrayBuffer()).toString('base64');
  assert.equal((await admin.call('POST', 'admin/books', { kind: 'questions', name: '阅读', content: readingContent })).status, 201);
  const catalog = (await guest.call('GET', 'shared/books')).data.books;
  assert.equal(catalog.find(book => book.sourceId === readingBank.bank_id).category, 'ielts-reading');
  assert.equal(questions.itemCount, sampleBank.questions.length);
  assert.equal(questions.content, undefined);
  assert.equal(books.find(book => book.kind === 'vocabulary').itemCount, 1);
  assert.equal((await member.call('PUT', 'admin/user', { id, status: 'banned' })).status, 403);
  assert.equal((await admin.call('PUT', 'admin/user', { id, status: 'banned' })).status, 200);
  assert.equal((await member.call('GET', 'auth/me')).data.user, null);
  assert.equal((await member.call('POST', 'auth/login', { login: 'reader', password })).status, 401);
  assert.equal((await admin.call('PUT', 'admin/user', { id, status: 'active' })).status, 200);
  assert.equal((await admin.call('PUT', 'admin/reset-password', { id, password: replacement })).status, 200);
  assert.equal((await member.call('POST', 'auth/login', { login: 'reader', password: replacement })).status, 200);
  assert.equal((await admin.call('PUT', 'admin/user', { id: login.data.user.id, status: 'banned' })).status, 403);
  assert.equal((await admin.call('PUT', 'admin/user', { status: 'banned' })).status, 400);
  assert.equal((await admin.call('PUT', 'admin/reset-password', { password })).status, 400);

  async function* promoteDuringLogout() {
    yield Buffer.from(JSON.stringify({ id, role: 'admin' }));
    assert.equal((await admin.call('POST', 'auth/logout', { accountId: login.data.user.id })).status, 200);
  }
  assert.equal((await admin.call('PUT', 'admin/role', Readable.from(promoteDuringLogout()))).status, 401);
  assert.equal((await member.call('GET', 'auth/me')).data.user.role, 'user');
});

test('existing password-only accounts can bind verified email for recovery', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'lexistep-bind-'));
  let api;
  t.after(async () => {
    api?.close();
    await rm(directory, { force: true, recursive: true });
  });
  const database = join(directory, 'accounts.sqlite');
  const initial = createAccountApi({ database });
  const old = client(initial);
  let id;
  try {
    const registered = await old.call('POST', 'auth/register', { username: 'legacy', password });
    id = registered.data.user.id;
  } finally {
    initial.close();
  }
  const messages = [];
  api = createAccountApi({ database, sendEmail: async (...message) => messages.push(message) });
  const browser = client(api);
  const options = { cookieOverride: old.cookie };
  assert.equal((await browser.call('POST', 'auth/send-code', { email: 'legacy@example.test', purpose: 'bind' }, options)).status, 200);
  assert.equal((await browser.call('PUT', 'auth/email', { accountId: id, email: 'legacy@example.test', code: messages[0][1] }, options)).data.user.email, 'legacy@example.test');
  assert.equal((await browser.call('POST', 'auth/send-code', { email: 'legacy@example.test', purpose: 'reset' })).status, 200);
  assert.equal((await browser.call('POST', 'auth/reset-password', { email: 'legacy@example.test', code: messages[1][1], password: replacement })).status, 200);
  assert.equal((await browser.call('POST', 'auth/login', { login: 'legacy@example.test', password: replacement })).status, 200);
});

test('accepts short passwords without character complexity requirements', async (t) => {
  const api = createAccountApi({ database: ':memory:' }); t.after(api.close);
  const browser = client(api);
  assert.equal((await browser.call('POST', 'auth/register', { username: 'shortpass', password: 'a' })).status, 201);
  const id = (await browser.call('GET', 'auth/me')).data.user.id;
  assert.equal((await browser.call('PUT', 'auth/password', { accountId: id, currentPassword: 'a', password: '一' })).status, 200);
  assert.equal((await browser.call('POST', 'auth/login', { login: 'shortpass', password: '一' })).status, 200);
  assert.equal((await browser.call('POST', 'auth/register', { username: 'empty', password: '' })).status, 400);
});

test('checks username availability against persisted accounts without case sensitivity', async (t) => {
  const api = createAccountApi({ database: ':memory:' }); t.after(api.close);
  const browser = client(api);
  assert.deepEqual((await browser.call('POST', 'auth/check-username', { username: 'Reader' })).data, { valid: true, available: true });
  assert.equal((await browser.call('POST', 'auth/register', { username: 'Reader', password: 'a' })).status, 201);
  assert.deepEqual((await browser.call('POST', 'auth/check-username', { username: 'reader' })).data, { valid: true, available: false });
  assert.deepEqual((await browser.call('POST', 'auth/check-username', { username: 'a' })).data, { valid: false, available: false });
  assert.equal((await browser.call('POST', 'auth/check-username', { username: 'ADMIN' })).data.available, false);
  assert.equal((await browser.call('POST', 'auth/check-username', { username: 'newname' }, { origin: 'https://untrusted.test' })).status, 403);
});

test('only administrators can promote users and promotion is visible after login', async (t) => {
  const api = createAccountApi({ database: ':memory:', adminPassword: password }); t.after(api.close);
  const admin = client(api), reader = client(api), guest = client(api);
  const id = (await reader.call('POST', 'auth/register', { username: 'promoteme', password })).data.user.id;
  assert.equal((await reader.call('PUT', 'admin/role', { id, role: 'admin' })).status, 403);
  assert.equal((await guest.call('PUT', 'admin/role', { id, role: 'admin' })).status, 401);
  await admin.call('POST', 'auth/login', { login: 'admin', password });
  // The promotion completes while the member's new password is still being hashed.
  const [reset, promotion] = await Promise.all([
    admin.call('PUT', 'admin/reset-password', { id, password: replacement }),
    admin.call('PUT', 'admin/role', { id, role: 'admin' }),
  ]);
  assert.equal(promotion.status, 200);
  assert.equal(reset.status, 409);
  assert.equal((await reader.call('GET', 'auth/me')).data.user, null);
  assert.equal((await reader.call('POST', 'auth/login', { login: 'promoteme', password })).data.user.role, 'admin');
  assert.equal((await reader.call('GET', 'admin/users')).status, 200);
});

test('requires explicit admin initialization without generating plaintext credentials', () => {
  assert.throws(() => createAccountApi({ database: ':memory:', requireAdmin: true }), /初始化管理员/);
  const api = createAccountApi({ database: ':memory:', requireAdmin: true, adminPassword: 'a' });
  api.close();
});

test('syncs private GRE banks and progress per account across endpoints', async (t) => {
  const api = createAccountApi({ database: ':memory:' });
  t.after(api.close);
  const first = client(api);
  const second = client(api);
  const userA = (await first.call('POST', 'auth/register', { username: 'GreUserA', password })).data.user;
  await second.call('POST', 'auth/register', { username: 'GreUserB', password });

  const zipBytes = Buffer.from(await (await writeBundle(sampleBank, new Map())).arrayBuffer());
  async function rawCall(userClient, method, path, bodyBytes, contentType = 'application/zip') {
    const request = Readable.from(bodyBytes ?? []);
    request.url = `/api/${path}`;
    request.method = method;
    request.headers = { host: '127.0.0.1:4173', origin: site, cookie: userClient.cookie, 'content-type': contentType };
    request.socket = { remoteAddress: '127.0.0.1' };
    const headers = {};
    const response = {
      setHeader(name, value) { headers[name.toLowerCase()] = value; },
      writeHead(status, h) { this.status = status; if (h) Object.assign(headers, h); },
      end(bytes) { this.body = bytes; },
    };
    await api.handle(request, response, `/api/${path.split('?')[0]}`);
    return { status: response.status, body: response.body, headers };
  }

  const upload = await rawCall(first, 'PUT', `gre/bank?id=${sampleBank.bank_id}&accountId=${userA.id}`, zipBytes);
  assert.equal(upload.status, 200);
  assert.equal((await rawCall(first, 'PUT', `gre/bank?id=${sampleBank.bank_id}`, zipBytes)).status, 409);
  assert.equal((await rawCall(second, 'PUT', `gre/bank?id=${sampleBank.bank_id}&accountId=${userA.id}`, zipBytes)).status, 409);
  const badUpload = await rawCall(first, 'PUT', `gre/bank?id=wrong-id&accountId=${userA.id}`, zipBytes);
  assert.equal(badUpload.status, 400);

  const progressPut = await first.call('PUT', 'gre/progress', {
    accountId: userA.id,
    bankId: sampleBank.bank_id,
    session: { id: 's1', queue: ['reading-1'], index: 0, selection: [], results: [true], feedback: null },
    attempts: [{ questionId: 'reading-1', tries: 1, wrong: 0, lastCorrect: true, lastSelection: ['option-1'], lastAt: '2026-12-08T00:00:00Z', starred: true }],
  });
  assert.equal(progressPut.status, 200);

  const syncA = await first.call('GET', 'gre/sync');
  assert.equal(syncA.status, 200);
  assert.equal(syncA.data.banks.length, 1);
  assert.equal(syncA.data.banks[0].bank_id, sampleBank.bank_id);
  assert.equal(syncA.data.banks[0].category, 'gre');
  assert.equal(syncA.data.progress.length, 1);
  assert.equal(syncA.data.progress[0].attempts[0].starred, true);

  const downloadA = await rawCall(first, 'GET', `gre/bank?id=${sampleBank.bank_id}&accountId=${userA.id}`);
  assert.equal(downloadA.status, 200);
  assert.deepEqual(Buffer.from(downloadA.body), zipBytes);

  const scopedSync = await rawCall(first, 'GET', `gre/sync?accountId=${userA.id}`);
  assert.equal(scopedSync.status, 200);
  assert.deepEqual(JSON.parse(scopedSync.body), syncA.data);
  for (const path of [`gre/sync?accountId=${userA.id}`, `gre/bank?id=${sampleBank.bank_id}&accountId=${userA.id}`]) {
    assert.equal((await rawCall(second, 'GET', path)).status, 409);
    assert.equal((await rawCall(client(api), 'GET', path)).status, 401);
  }
  assert.equal((await rawCall(second, 'GET', 'gre/sync?accountId=')).status, 409);
  const syncB = await second.call('GET', 'gre/sync');
  assert.deepEqual(syncB.data, { banks: [], progress: [] });
  assert.equal((await rawCall(second, 'GET', `gre/bank?id=${sampleBank.bank_id}`)).status, 404);

  const deleted = await first.call('POST', 'gre/delete-bank', { accountId: userA.id, bankId: sampleBank.bank_id });
  assert.equal(deleted.status, 200);
  assert.deepEqual((await first.call('GET', 'gre/sync')).data, { banks: [], progress: [] });

  async function* uploadDuringLogout() {
    yield zipBytes;
    assert.equal((await first.call('POST', 'auth/logout', { accountId: userA.id })).status, 200);
  }
  const interrupted = await rawCall(first, 'PUT', `gre/bank?id=${sampleBank.bank_id}&accountId=${userA.id}`, uploadDuringLogout());
  assert.equal(interrupted.status, 401);
  assert.equal((await first.call('POST', 'auth/login', { login: userA.username, password })).status, 200);
  assert.deepEqual((await first.call('GET', 'gre/sync')).data, { banks: [], progress: [] });
});
