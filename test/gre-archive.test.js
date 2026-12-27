import assert from 'node:assert/strict';
import test from 'node:test';
import { withArchive } from '../client/src/gre/practice/archive.ts';
import { answerStats } from '../client/src/gre/practice/breakdown.ts';

test('round and section metrics exclude stale answers and distinguish legacy records from first attempts', () => {
  const session = {
    queue: ['a', 'b', 'legacy', 'toString', 'constructor'],
    answers: {
      a: { repeat: false, correct: true }, b: { repeat: true, correct: false },
      legacy: { correct: true }, constructor: { repeat: true, correct: true },
      stale: { repeat: false, correct: true },
    },
  };
  assert.deepEqual(answerStats(session), {
    answered: 4, correct: 3, unknown: 1,
    first: { answered: 1, correct: 1 }, repeat: { answered: 2, correct: 1 },
  });
  assert.deepEqual(answerStats(session, ['b', 'toString']), {
    answered: 1, correct: 0, unknown: 0,
    first: { answered: 0, correct: 0 }, repeat: { answered: 1, correct: 0 },
  });
  assert.equal(answerStats(session, []).answered, 0);
  assert.equal(answerStats({ queue: session.queue }).answered, 0);
});

test('exact archive byte boundary includes array punctuation and skips only reports that exceed the budget', () => {
  const active = { id: 'active', queue: [] };
  const report = { id: 'exam', queue: ['q'], completed: true, updatedAt: 2, exam: { essay: '写' } };
  const older = { id: 'free', queue: [], completed: true, updatedAt: 1 };
  const remaining = 1024 * 1024 - Buffer.byteLength(JSON.stringify([report]));
  report.exam.essay += 'a'.repeat(remaining);
  const exact = withArchive({ ...active, archive: [older, report] });
  assert.deepEqual(exact.archive.map(r => r.id), ['exam']);
  assert.strictEqual(withArchive(exact), exact);
  const over = { ...report, exam: { essay: report.exam.essay + 'a' } };
  assert.deepEqual(withArchive({ ...active, archive: [over, older] }).archive, [older]);
});

test('invalid history entries cannot break a valid report from the same sync snapshot', () => {
  const active = { id: 'active', queue: [] };
  assert.deepEqual(withArchive({ ...active, archive: {} }).archive, []);
  const report = { id: 'valid', queue: [], completed: true };
  const archive = [report, null, { ...report, id: 1 }, { ...report, id: 'draft', completed: 'false' }];
  assert.deepEqual(withArchive({ ...active, archive }).archive, [report]);
});
