import assert from 'node:assert/strict';
import test from 'node:test';
import { writeBundle } from '../client/src/gre/bundle.ts';
import { sampleBank } from '../client/src/gre/sample.ts';
import { mergeAttempts } from '../client/src/gre/storage.ts';
import { pushGreDeleteBank, pushGreProgress, syncGreAccount } from '../client/src/gre/sync.ts';

const bankId = sampleBank.bank_id;
const index = { banks: [{ bank_id: bankId, title: sampleBank.title }], progress: [] };

test('offline deletion is recorded before the request and retried without reimporting the bank', async (t) => {
  const key = 'lexistep.gre.deleted.offline';
  const storage = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  let offline = true;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url.split('?')[0]);
    if (offline) throw new Error('offline');
    return Response.json(url.startsWith('/api/gre/sync?') ? index : { ok: true });
  });
  const deletion = pushGreDeleteBank('offline', bankId);
  assert.deepEqual(JSON.parse(storage.get(key)), [bankId]);
  await deletion;
  assert.equal(storage.has(key), true);
  offline = false;
  await syncGreAccount('offline', { listBanks: async () => [] });
  assert.equal(storage.has(key), false);
  assert.deepEqual(calls, ['/api/gre/delete-bank', '/api/gre/delete-bank', '/api/gre/sync']);
});

test('deleting a bank while downloading skips the stale import even after deletion succeeds', async (t) => {
  const downloading = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const zip = await writeBundle(sampleBank, new Map());
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.startsWith('/api/gre/sync?')) return Response.json(index);
    if (url === '/api/gre/delete-bank') return Response.json({ ok: true });
    downloading.resolve();
    await finish.promise;
    return new Response(zip);
  });
  const imports = [];
  const sync = syncGreAccount('delete-during-download', {
    listBanks: async () => [],
    importBank: async (bank) => imports.push(bank),
  });
  await downloading.promise;
  await pushGreDeleteBank('delete-during-download', bankId);
  finish.resolve();
  await sync;
  assert.deepEqual(imports, []);
});

test('GRE sync binds both downloads to the account and rejects switched or mismatched banks before import', async (t) => {
  const accountId = 'account+a';
  let reply = Response.json({ error: '当前账号已切换，请刷新页面。' }, { status: 409 });
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (path) => {
    const url = new URL(path, 'http://localhost');
    paths.push(url.pathname);
    assert.equal(url.searchParams.get('accountId'), accountId);
    if (url.pathname === '/api/gre/sync') return Response.json(index);
    assert.equal(url.pathname, '/api/gre/bank');
    assert.equal(url.searchParams.get('id'), bankId);
    return reply;
  });
  const imported = [];
  const store = {
    listBanks: async () => [],
    importBank: async (bank) => imported.push(bank),
    mergeBankProgress: async () => ({ attempts: [], session: null }),
  };
  await assert.rejects(syncGreAccount(accountId, store), /账号已切换/);
  reply = new Response(await writeBundle({ ...sampleBank, bank_id: 'different' }, new Map()));
  await assert.rejects(syncGreAccount(accountId, store), /题包编号/);
  assert.deepEqual(imported, []);
  reply = new Response(await writeBundle(sampleBank, new Map()));
  await syncGreAccount(accountId, store);
  assert.deepEqual(imported, [sampleBank]);
  assert.deepEqual(paths, Array(3).fill(['/api/gre/sync', '/api/gre/bank']).flat());
});

test('unchanged attempts stay reusable and sync ignores ordering without extra reads or uploads', async (t) => {
  const local = ['a', 'b'].map((questionId) => ({ questionId, tries: 1, lastAt: '2026-12-06T15:00:00Z' }));
  const remote = structuredClone(local).reverse();
  const merged = mergeAttempts(local, remote);
  assert.equal(merged[0], local[0]);
  assert.equal(merged[1], local[1]);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    ...index, progress: [{ bank_id: bankId, attempts: remote, session: null }],
  }));
  const store = {
    listBanks: async () => [sampleBank],
    mergeBankProgress: async (id, session, attempts) => {
      assert.equal(id, bankId);
      return { attempts: mergeAttempts(local, attempts), session };
    },
  };
  await syncGreAccount('a', store);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a newer unstar survives a merge even when the other device answered more questions', () => {
  const previous = { questionId: 'a', tries: 1, lastAt: '2026-12-06T15:00:00Z', starred: true, starredAt: 10 };
  const morePractice = { ...previous, tries: 2, lastAt: '2026-12-08T15:00:00Z', lastDurationMs: 12000 };
  const unstarred = { ...previous, starred: false, starredAt: 20 };
  const expected = { ...morePractice, starred: false, starredAt: 20 };
  assert.deepEqual(mergeAttempts([morePractice], [unstarred]), [expected]);
  assert.deepEqual(mergeAttempts([unstarred], [morePractice]), [expected]);
  assert.deepEqual(mergeAttempts([expected], [previous]), [expected]);
});

test('GRE writes coalesce queued snapshots per account, preserve ordering and recover after a failed upload', async (t) => {
  const firstStarted = Promise.withResolvers();
  const finishFirst = Promise.withResolvers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const data = JSON.parse(options.body);
    calls.push([url, data.accountId, data.session?.index]);
    if (calls.length === 1) {
      firstStarted.resolve();
      await finishFirst.promise;
      throw new Error('offline');
    }
    return Response.json({ ok: true });
  });
  let step = 1;
  const store = { session: async () => ({ index: step }), attempts: async () => [] };
  const first = assert.rejects(pushGreProgress('a', store, bankId), /offline/);
  await firstStarted.promise;
  step = 2;
  const second = pushGreProgress('a', store, bankId);
  step = 3;
  const third = pushGreProgress('a', store, bankId);
  const deleted = pushGreDeleteBank('a', bankId);
  await pushGreProgress('b', store, bankId);
  assert.deepEqual(calls, [['/api/gre/progress', 'a', 1], ['/api/gre/progress', 'b', 3]]);
  finishFirst.resolve();
  await Promise.all([first, second, third, deleted]);
  assert.deepEqual(calls.slice(2), [['/api/gre/progress', 'a', 3], ['/api/gre/delete-bank', 'a', undefined]]);
});
