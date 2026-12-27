import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceExam, beginExam, essayWords, examFeedback, responseState, sectionName, selectQuestion, trackTime } from '../client/src/gre/practice/exam.ts';
import { buildExamPlan } from '../client/src/gre/practice/plan.ts';
import { normalizeSession } from '../client/src/gre/storage.ts';
import { sampleBank } from '../client/src/gre/sample.ts';
import { mockBank } from '../client/src/gre/mock/bank.ts';
import { readBundle, writeBundle } from '../client/src/gre/bundle.ts';
import { gradeQuestion } from '../shared/gre-bank.ts';

function start(query = 'kind=mock&short=1') {
  const plan = buildExamPlan(sampleBank.questions, new Map(), 'all', new URLSearchParams(query));
  return normalizeSession({
    exam: beginExam(plan, '  Test prompt  ', 1000), queue: plan.sections.flatMap(s => s.ids),
    index: 0, selection: [], results: [], feedback: null, id: 'session',
  });
}

test('early submission locks the previous section and starts a fresh clock for the next section only', () => {
  const session = start();
  const { exam } = session;
  assert.equal(exam.prompt, 'Test prompt');
  assert.equal(essayWords("We're re-opening 3 stores.\n"), 4);
  assert.equal(essayWords('— ...'), 0);
  assert.deepEqual(exam.sections.map((_, i) => sectionName(exam, i)), ['Issue 写作', 'Verbal 1', 'Quant 1', 'Verbal 2', 'Quant 2']);
  assert.equal(selectQuestion(session, session.queue[0], 3000), false);
  assert.equal(advanceExam(session, 6000), 'continue');
  assert.equal(exam.deadline, 126000);
  assert.equal(session.elapsedMs, 5000);
  assert.equal(selectQuestion(session, session.queue[1], 15000), false);
  assert.equal(advanceExam(session, 16000), 'continue');
  assert.equal(selectQuestion(session, session.queue[0], 17000), false);
  assert.equal(session.pendingTimes[session.queue[0]], 10000);
  assert.equal(exam.section, 2);
  assert.equal(session.index, 1);
});

test('reload and multiple skipped deadlines cannot add time or double count elapsed milliseconds', () => {
  const session = start();
  session.exam.essay = 'Draft';
  trackTime(session, 70000);
  const restored = normalizeSession(JSON.parse(JSON.stringify(session)));
  assert.equal(advanceExam(restored, 550000), 'continue');
  assert.equal(restored.exam.essay, 'Draft');
  assert.equal(restored.exam.section, 3);
  assert.equal(restored.exam.deadline, 661000);
  assert.equal(restored.elapsedMs, 540000);
  assert.equal(advanceExam(restored, 810000), 'submit');
  assert.equal(restored.elapsedMs, 780000);
  assert.deepEqual(restored.exam.sections.map(s => s.usedMs), [300000, 120000, 120000, 120000, 120000]);
  assert.equal(advanceExam(restored, 820000), 'submit');
  assert.equal(restored.elapsedMs, 780000);
});

test('timed drafts keep the last answer, preserve marks, and only count complete responses on submission', () => {
  const session = start('kind=timed&preset=custom&count=4&minutes=1');
  const map = new Map(sampleBank.questions.map(q => [q.id, q]));
  const [a, b, c] = session.queue;
  session.selections[a] = ['option-0'];
  session.exam.marked.push(a);
  assert.ok(selectQuestion(session, b, 4000));
  session.selections[b] = ['a_greater'];
  assert.ok(selectQuestion(session, a, 7000));
  assert.deepEqual(session.selection, ['option-0']);
  session.selections[a] = ['option-1'];
  assert.ok(selectQuestion(session, c, 12000));
  session.selections[c] = ['option-1'];
  assert.equal(responseState(map.get(c), session.selections[c]), '未完成');
  assert.equal(selectQuestion(session, a, 61000), false);
  assert.equal(advanceExam(session, 62000), 'submit');
  assert.deepEqual(session.exam.marked, [a]);
  assert.deepEqual(examFeedback(session, map), [
    { questionId: a, correct: true, submitted: ['option-1'], durationMs: 8000 },
    { questionId: b, correct: false, submitted: ['a_greater'], durationMs: 3000 },
  ]);
  assert.equal(session.elapsedMs, 60000);
  assert.equal(session.pendingTimes[c], 49000);
  assert.equal(Object.keys(session.answers).length, 0);
});

test('multi-blank answers require one choice per blank and may be cleared', () => {
  const q = { type: 'text_completion', selection: { min: 2, max: 2 }, blanks: [['a','b'], ['c','d']] };
  assert.equal(responseState(q, ['a', 'b']), '未完成');
  assert.equal(responseState(q, ['a', 'd']), '已答');
  assert.equal(responseState(q, []), '未答');
});

test('answer sheet agrees with grading for every choice subset and ignores stale or duplicated options', () => {
  const questions = new Map(mockBank.questions.map(q => [q.id, q]));
  for (const q of questions.values()) {
    for (let mask = 0; mask < 2 ** q.options.length; mask++) {
      const ids = q.options.filter((_, i) => mask & (1 << i)).map(o => o.id);
      const state = responseState(q, ids);
      if (state === '已答') assert.doesNotThrow(() => gradeQuestion(q, ids), q.id);
      else assert.throws(() => gradeQuestion(q, ids), q.id);
    }
    assert.equal(responseState(q, ['obsolete', ...q.answer.slice(1)]), '未完成', q.id);
    assert.equal(responseState(q, [q.answer[0], q.answer[0]]), '未完成', q.id);
  }
  const [valid, stale] = [...questions.values()];
  const session = { queue: [stale.id, valid.id], selections: {
    [stale.id]: ['obsolete', ...stale.answer.slice(1)], [valid.id]: valid.answer.toReversed(),
  } };
  assert.deepEqual(examFeedback(session, questions).map(r => [r.questionId, r.correct]), [[valid.id, true]]);
});

test('every mock deadline is exclusive and repeated starts never inherit another round’s elapsed time', () => {
  const plan = buildExamPlan(sampleBank.questions, new Map(), 'all', new URLSearchParams('kind=mock&short=1'));
  const queue = plan.sections.flatMap(s => s.ids);
  const deadlines = [300000, 420000, 540000, 660000, 780000];
  for (const deadline of deadlines) {
    for (const now of [deadline, deadline + 1]) {
      const exam = beginExam(plan, null, 0);
      const session = { exam, queue, index: 0 };
      const index = deadlines.indexOf(deadline) + 1;
      assert.equal(advanceExam(session, now), index < deadlines.length ? 'continue' : 'submit');
      trackTime(session, now);
      assert.equal(exam.section, Math.min(index, deadlines.length - 1));
      assert.equal(exam.deadline, deadlines[exam.section]);
      assert.equal(session.elapsedMs, Math.min(now, deadlines.at(-1)));
      assert.equal(Object.values(session.pendingTimes).reduce((a, b) => a + b, 0), session.elapsedMs - deadlines[0]);
    }
  }
  assert.ok(plan.sections.every(s => s.usedMs === undefined));
});

test('ordinary JSON maps preserve valid question IDs, monotonic durations and read-only completed rounds', () => {
  const queue = ['constructor', 'toString'];
  const exam = beginExam({ kind: 'timed', shortened: false, sections: [
    { subject: 'mixed', ids: queue, seconds: 60 },
  ] }, null, 0);
  const session = { queue, index: 0, exam, pendingTimes: {}, selections: {} };
  assert.equal(selectQuestion(session, 'toString', 1000), true);
  assert.deepEqual(session.selection, []);
  trackTime(session, 800);
  trackTime(session, 2000);
  assert.deepEqual(session.pendingTimes, { constructor: 1000, toString: 1000 });
  const questions = new Map(queue.map(id => [id, { ...sampleBank.questions[0], id }]));
  assert.deepEqual(examFeedback(session, questions), []);
  session.completed = true;
  const saved = structuredClone(session);
  assert.equal(selectQuestion(session, 'constructor', 3000), false);
  trackTime(session, 3000);
  assert.deepEqual(session, saved);
});

test('bundled practice set supports a complete five-section exam and ZIP round-trip', async () => {
  const { bank } = await readBundle(await writeBundle(mockBank, new Map()));
  assert.deepEqual(bank, mockBank);
  const questions = new Map(bank.questions.map(q => [q.id, q]));
  assert.equal(questions.size, 54);
  assert.ok(bank.questions.every(q => q.explanation?.text && q.answer_evidence.kind === 'original'));
  const plan = buildExamPlan(bank.questions, new Map(), 'all', new URLSearchParams('kind=mock&shuffle=1'));
  const exam = beginExam(plan, null, 1000);
  assert.ok(exam.prompt);
  assert.equal(exam.shortened, false);
  const queue = plan.sections.flatMap(s => s.ids);
  assert.equal(new Set(queue).size, 54);
  const session = normalizeSession({ exam, queue, index: 0, selection: [], feedback: null, results: [], id: 'full' });
  for (const q of bank.questions) session.selections[q.id] = q.answer;
  assert.equal(advanceExam(session, 1000 + 118 * 60000), 'submit');
  assert.equal(session.elapsedMs, 118 * 60000);
  assert.equal(examFeedback(session, questions).filter(r => r.correct).length, 54);
});
