import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withArchive } from '../client/src/gre/practice/archive.ts';
import { examSubmission, examUpdate, mergeSessions, normalizeSession, sessionWithNote } from '../client/src/gre/storage.ts';

function round(id, updatedAt, options = {}) {
  return {
    id, updatedAt, queue: ['constructor', 'b', 'toString'], index: 0,
    selection: [], feedback: null, results: [], completed: true, ...options,
  };
}

function draft() {
  return round('exam', Date.now() + 60_000, {
    completed: false,
    exam: {
      kind: 'mock', shortened: true, section: 0, deadline: 10_000, marked: [], essay: '', prompt: 'Example',
      sections: [
        { subject: 'issue', ids: [], seconds: 1800 },
        { subject: 'verbal', ids: ['constructor', 'b', 'toString'], seconds: 300 },
      ],
    },
  });
}

test('saving an exam advances the version across section changes and refuses stale drafts', () => {
  const original = draft();
  original.archive = [round('prior', 1)];
  const edited = {
    ...original, archive: [], index: 1, selections: { b: ['A'] },
    exam: { ...original.exam, section: 1, essay: 'Edited', marked: ['b'] },
  };
  const saved = examUpdate(original, edited);
  assert.equal(saved.updatedAt, original.updatedAt + 1);
  assert.equal(saved.index, 1);
  assert.deepEqual(saved.selections, edited.selections);
  assert.deepEqual(saved.exam, edited.exam);
  assert.deepEqual(saved.archive, original.archive);
  assert.equal(saved.completed, false);
  assert.throws(() => examUpdate(saved, edited), /更新/);
  assert.throws(() => examUpdate(original, { ...edited, id: 'other' }), /更新/);
  assert.throws(() => examUpdate(original, { ...edited, queue: ['foreign'] }), /试题已变更/);
  assert.throws(() => examUpdate({ ...original, exam: undefined }, edited), /更新/);
  assert.throws(() => examUpdate(original, { ...edited, exam: undefined }), /更新/);
});

test('exam submission orders answers, skips blanks, records repeats from tries and preserves stars', () => {
  const original = draft();
  const responses = [
    { questionId: 'toString', submitted: ['A'], correct: false, durationMs: 111 },
    { questionId: 'b', submitted: [], correct: false },
    { questionId: 'constructor', submitted: ['B'], correct: true, repeat: false },
  ];
  const previous = new Map([
    ['constructor', { tries: 2, wrong: 1, starred: false, starredAt: 7 }],
    ['toString', { tries: 0, wrong: 0, starred: true, starredAt: 9 }],
  ]);
  const final = { ...original, index: 2, exam: { ...original.exam, essay: 'Final', section: 1 } };
  const { session, attempts } = examSubmission(original, final, responses, previous);
  assert.equal(session.completed, true);
  assert.equal(session.index, 2);
  assert.deepEqual(session.exam, final.exam);
  assert.deepEqual(session.results, [true, false]);
  assert.deepEqual(session.records.map(item => item.questionId), ['constructor', 'toString']);
  assert.equal(session.answers.constructor.repeat, true);
  assert.equal(session.answers.toString.repeat, false);
  assert.equal(session.answers.b, undefined);
  assert.equal(attempts.length, 2);
  const repeated = attempts.find(item => item.questionId === 'constructor');
  assert.equal(repeated.tries, 3);
  assert.equal(repeated.wrong, 1);
  assert.equal(repeated.starred, false);
  const first = attempts.find(item => item.questionId === 'toString');
  assert.equal(first.wrong, 1);
  assert.equal(first.starred, true);
  assert.equal(first.starredAt, 9);
  assert.equal(first.lastDurationMs, 111);
  assert.equal(previous.get('constructor').tries, 2);
  assert.throws(() => examSubmission(session, session, responses, previous), /交卷/);
  assert.throws(() => examSubmission(examUpdate(original, final), original, responses, previous), /更新/);
  assert.throws(() => examSubmission(original, final, [...responses, responses[0]], previous), /重复/);
  assert.throws(() => examSubmission(original, final, [{ ...responses[0], questionId: 'foreign' }], previous), /本轮/);
  const empty = examSubmission(original, final, [], previous);
  assert.equal(empty.session.completed, true);
  assert.deepEqual(empty.attempts, []);
  assert.deepEqual(empty.session.results, []);
});

test('session notes are scoped to the active free question, bounded, and removable without mutating saved data', () => {
  const original = round('practice', 1, { completed: false });
  const saved = sessionWithNote(original, original, 'constructor', '练习📖');
  assert.equal(saved.notes.constructor, '练习📖');
  assert.equal(original.notes, undefined);
  const cleared = sessionWithNote(saved, original, 'constructor', '');
  assert.equal(cleared.notes.constructor, undefined);
  assert.equal(saved.notes.constructor, '练习📖');
  assert.throws(() => sessionWithNote(original, original, 'b', 'other'), /变更/);
  assert.throws(() => sessionWithNote(original, original, 'constructor', '写'.repeat(2001)), /2000/);
  const notes = Object.fromEntries(Array.from({ length: 44 }, (_, i) => [i, '写'.repeat(2000)]));
  assert.throws(() => sessionWithNote({ ...original, notes }, original, 'constructor', 'note'), /256/);
  const exam = draft();
  const completed = { ...saved, completed: true };
  assert.throws(() => sessionWithNote(exam, exam, 'constructor', 'no'));
  assert.throws(() => sessionWithNote(completed, completed, 'constructor', 'no'));
});

test('archives merge by round ID, retain completed reports, and never recursively copy earlier history', () => {
  const older = round('report', 2, { archive: [round('nested', 1)] });
  const prior = round('prior', 4, { archive: [older, round('incomplete', 5, { completed: false })], notes: { b: 'draft' } });
  const active = round('active', 6, { completed: false });
  const started = withArchive(active, prior);
  assert.deepEqual(started.archive.map(item => item.id), ['prior', 'report']);
  assert.equal(started.archive[0].notes, undefined);
  assert.ok(started.archive.every(item => !item.archive));
  assert.equal(prior.archive.length, 2);
  const remote = round('remote', 5, { archive: [round('report', 3), round('active', 1)] });
  for (const combined of [mergeSessions(started, remote), mergeSessions(remote, started)]) {
    assert.equal(combined.id, 'active');
    assert.deepEqual(combined.archive.map(item => item.id), ['remote', 'prior', 'report']);
    assert.equal(combined.archive[2].updatedAt, 3);
    assert.deepEqual(withArchive(combined, remote), combined);
  }
  const resumed = withArchive(round('prior', 5, { completed: false }), prior);
  assert.deepEqual(resumed.archive.map(item => item.id), ['report']);
});

test('old sync data cannot add removed questions to the answer sheet or break an active draft', () => {
  const current = normalizeSession({
    id: 'old', queue: ['a', 'b'], index: 1, answers: { removed: { correct: true } },
    records: [{ questionId: 'a', correct: true }, null, { questionId: 'removed', correct: true }],
    selections: { b: {}, removed: ['unused'] }, selection: ['valid'],
  });
  assert.deepEqual(Object.keys(current.answers), ['a']);
  assert.deepEqual({ ...current.selections }, { b: ['valid'] });
  assert.deepEqual(normalizeSession({ ...current, selection: null }).selection, []);
  const remote = { ...current, archive: [null], updatedAt: 1 };
  assert.equal(mergeSessions({ ...current, updatedAt: 2, exam: {} }, remote).updatedAt, 2);
});

test('submitted exams cannot be reopened by a later autosave and archive budgets count UTF-8 bytes', () => {
  const active = draft();
  const done = { ...active, completed: true, updatedAt: 1 };
  assert.equal(mergeSessions(active, done).completed, true);
  assert.equal(mergeSessions(done, active).completed, true);
  const following = withArchive(round('next', 2, { completed: false }), done);
  assert.equal(mergeSessions(following, active).id, 'next');
  assert.equal(mergeSessions(active, following).id, 'next');
  const many = Array.from({ length: 30 }, (_, i) => round(String(i), i));
  const small = withArchive({ ...active, archive: many }).archive;
  assert.equal(small.length, 20);
  assert.equal(small[0].id, '29');
  const large = many.map(item => ({ ...item, exam: { ...active.exam, essay: '写'.repeat(20_000) } }));
  const trimmed = withArchive({ ...active, archive: large }).archive;
  assert.ok(trimmed.length > 0 && trimmed.length < 20);
  assert.equal(trimmed[0].id, '29');
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed)) <= 1024 * 1024);
});
