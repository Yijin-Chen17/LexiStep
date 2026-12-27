import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteAttempt, loadAttempts, loadAudio, saveAttempt, updateNote } from '../client/src/ielts/history.ts';

// Trace the selectors sent to IndexedDB without requiring a browser or a database dependency.
function traceDatabase(t, stores) {
  const transactions = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const db = {
    transaction() {
      const tx = {
        objectStore: name => stores[name],
        abort() { this.aborted = true; },
      };
      transactions.push(tx);
      setImmediate(() => tx.aborted ? tx.onabort() : tx.oncomplete());
      return tx;
    },
    close() {},
  };
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open() {
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  } });
  t.after(() => original ? Object.defineProperty(globalThis, 'indexedDB', original) : delete globalThis.indexedDB);
  return transactions;
}

test('guest and account history use scoped index and compound keys even with identical attempt IDs', async t => {
  const queries = [];
  const audio = new Blob(['private']);
  traceDatabase(t, {
    attempts: {
      index: index => ({ getAll(owner) { queries.push([index, owner]); return { result: [{ at: 1 }, { at: 2 }] }; } }),
      add(item) { queries.push(['attempt', item.owner, item.id]); return {}; },
      delete(key) { queries.push(['deleteAttempt', ...key]); return {}; },
    },
    audio: {
      add(blob, key) { assert.equal(blob, audio); queries.push(['audio', ...key]); },
      get(key) { queries.push(['load', ...key]); return { result: audio }; },
      delete(key) { queries.push(['deleteAudio', ...key]); },
    },
  });
  for (const owner of [undefined, null, '']) await assert.rejects(loadAttempts(owner), /所属账号/);
  assert.deepEqual(queries, []);
  for (const owner of ['guest', 'account:first', 'account:second']) {
    const item = { id: 'same-id', owner };
    await saveAttempt(item, audio);
    assert.deepEqual(await loadAttempts(owner), [{ at: 2 }, { at: 1 }]);
    assert.equal(await loadAudio(item), audio);
    await deleteAttempt(item);
    assert.deepEqual(queries.splice(0), [
      ['audio', owner, item.id], ['attempt', owner, item.id], ['owner', owner],
      ['load', owner, item.id], ['deleteAudio', owner, item.id], ['deleteAttempt', owner, item.id],
    ]);
  }
});

test('note updates reject stale versions or deleted records and allow retrying the same saved text', async t => {
  const item = { id: 'answer', owner: 'guest', note: 'old' };
  let stored = { ...item };
  traceDatabase(t, {
    attempts: {
      get(key) {
        assert.deepEqual(key, ['guest', 'answer']);
        const request = { result: stored };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
      put(value) { stored = value; },
    },
  });
  await updateNote(item, 'saved');
  await updateNote(item, 'saved');
  await assert.rejects(updateNote(item, 'other tab'), /记录已变更/);
  assert.equal(stored.note, 'saved');
  stored = undefined;
  await assert.rejects(updateNote(item, 'do not recreate'), /记录已变更/);
  assert.equal(stored, undefined);
});

test('a synchronous metadata failure rolls back the transaction containing the recording', async t => {
  const transactions = traceDatabase(t, {
    audio: { add() {} },
    attempts: { add() { throw new DOMException('bad metadata', 'DataCloneError'); } },
  });
  await assert.rejects(saveAttempt({ id: 'answer', owner: 'guest' }, new Blob(['audio'])), { name: 'DataCloneError' });
  assert.equal(transactions[0].aborted, true);
});
