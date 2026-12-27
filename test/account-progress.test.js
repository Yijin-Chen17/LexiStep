import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAccountProgress, guestImport } from '../client/src/app/account-progress.ts';
import { createSnapshot } from '../shared/study-snapshot.ts';

test('typing batches draft changes until a pause, submit or page change', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const uploads = [];
  const progress = createAccountProgress(4, null, async (revision, data) => {
    uploads.push([revision, JSON.parse(data).decks.gre.input]);
    return revision + 1;
  });
  const snapshot = createSnapshot();
  snapshot.decks.gre = { input: '' };
  for (const character of '向上的斜坡') {
    snapshot.decks.gre.input += character;
    progress.scheduleDraft(snapshot);
    t.mock.timers.tick(100);
  }
  await Promise.resolve();
  assert.equal(progress.dirty, true);
  assert.equal(uploads.length, 0);
  t.mock.timers.tick(200);
  await Promise.resolve();
  assert.deepEqual(uploads, [[4, '向上的斜坡']]);
  snapshot.decks.gre.input = '上';
  progress.scheduleDraft(snapshot);
  snapshot.decks.gre.input = '上斜';
  await progress.save(snapshot);
  snapshot.decks.gre.input = '斜坡';
  progress.scheduleDraft(snapshot);
  progress.flushDraft();
  t.mock.timers.tick(500);
  assert.equal(await progress.flush(), true);
  assert.equal(progress.dirty, false);
  assert.deepEqual(uploads, [[4, '向上的斜坡'], [5, '上斜'], [6, '斜坡']]);
});

test('only the newest queued snapshot follows an in-flight write, even after reverting changes', async () => {
  const original = createSnapshot();
  const gate = Promise.withResolvers();
  const uploads = [];
  const progress = createAccountProgress(0, JSON.stringify(original), async (revision, data) => {
    uploads.push([revision, JSON.parse(data).greGoal]);
    await gate.promise;
    return revision + 1;
  });
  const first = progress.save({ ...original, greGoal: 20 });
  await Promise.resolve();
  const obsolete = progress.save({ ...original, greGoal: 30 });
  const reverted = progress.save(original);
  assert.equal(progress.dirty, true);
  assert.deepEqual(uploads, [[0, 20]]);
  gate.resolve();
  await Promise.all([first, obsolete, reverted]);
  assert.equal(progress.dirty, false);
  assert.deepEqual(uploads, [[0, 20], [1, undefined]]);
});

test('retry uses the confirmed revision and never replays a failed import on reconnect', async () => {
  const calls = [];
  let offline = true;
  const progress = createAccountProgress(7, null, async (revision, data) => {
    calls.push([revision, JSON.parse(data).greGoal]);
    if (offline) throw new Error('offline');
    return revision + 1;
  });
  const snapshot = { ...createSnapshot(), greGoal: 10 };
  assert.equal(await progress.save(snapshot), false);
  assert.equal(progress.dirty, true);
  offline = false;
  assert.equal(await progress.flush(), true);
  offline = true;
  assert.equal(await progress.replace({ ...snapshot, greGoal: 20 }), false);
  offline = false;
  assert.equal(await progress.flush(), true);
  assert.equal(await progress.replace({ ...snapshot, greGoal: 30 }), true);
  assert.equal(progress.dirty, false);
  assert.deepEqual(calls, [[7, 10], [7, 10], [8, 20], [8, 30]]);
});

test('guest import recognizes out-of-order learning, check-ins and GRE-only activity and preserves account preferences', () => {
  const blank = createSnapshot();
  const guest = { ...blank, decks: { gre: { offset: 0, memory: [{ id: 'acclivity' }] } } };
  for (const existing of [guest, { greDaily: { answered: 1 } }, { checkins: { '2026-12-01': {} } },
    { history: { '2026-11-30': { normal: 1, review: 0 } } }, { daily: { review: 1 } }]) {
    assert.equal(guestImport({ ...blank, ...existing }, guest), null);
  }
  const plan = { timeZone: 'UTC', reviews: 30, newWords: 20, mode: 'text' };
  const current = { ...blank, plan, greGoal: 20 };
  const imported = guestImport(current, { ...guest, greGoal: 5 });
  assert.equal(imported.plan, plan);
  assert.equal(imported.greGoal, 20);
  assert.deepEqual(imported.decks, guest.decks);
  assert.deepEqual(current.decks, {});
  assert.equal(guestImport(current, blank), null);
});
