import assert from 'node:assert/strict';
import test from 'node:test';
import { dueReviews, recallEstimate, reviewLoad, studyDay } from '../client/src/vocabulary/review.ts';
import { createSnapshot, parseSnapshot } from '../shared/study-snapshot.ts';
import {
  createProgress, dailyAllowance, dailyProgress, initializeReviewHistory, newWordAllowance, pruneReviewRound, restoreProgress, settleDailyQuestion, startRound,
} from '../client/src/vocabulary/study.ts';

const now = Date.parse('2026-12-02T06:00:00Z');
const today = studyDay('2026-12-02');
const day = 86_400_000;
const deck = { eligible: Array.from({ length: 24 }, (_, index) => ({ id: `word-${index}` })) };
const otherDeck = { eligible: Array.from({ length: 4 }, (_, index) => ({ id: `other-${index}` })) };
const imported = `csv-${'a'.repeat(64)}`;

function setup(reviews) {
  const snapshot = createSnapshot();
  snapshot.plan = { newWords: 20, reviews, mode: 'text', timeZone: 'Asia/Shanghai' };
  const progress = createProgress();
  snapshot.decks.gre = progress;
  return { snapshot, progress };
}

function submit(round, automatic, manual = null, source = 'text') {
  round.feedback = { source, automatic, manual, selected: null };
}

test('learned correct words and missed words both get due dates, and final judgments update memory', () => {
  const { snapshot, progress } = setup(30);
  const round = startRound(progress, 'normal', deck, 'learn', false, 2);
  submit(round, false, true);
  assert.equal(settleDailyQuestion(snapshot, progress, 'normal', round.id, 0, now), true);
  submit(round, false, null, 'shown');
  assert.equal(settleDailyQuestion(snapshot, progress, 'normal', round.id, 1, now), true);
  const [remembered, forgotten] = progress.memory;
  assert.equal(remembered.dueDay, today + 2);
  assert.equal(forgotten.dueDay, today + 1);
  assert.equal(progress.mistakes.length, 1);
  assert.deepEqual(dueReviews(progress, today), []);
  assert.deepEqual(dueReviews(progress, today + 1).map(({ id }) => id), ['word-1']);
  assert.deepEqual(dueReviews(progress, today + 2).map(({ id }) => id), ['word-1', 'word-0']);
  assert.ok(recallEstimate(remembered, today + 2) > recallEstimate(forgotten, today + 2));

  const review = startRound(progress, 'review', deck, 'review', false, 20, today + 2);
  submit(review, true);
  assert.equal(settleDailyQuestion(snapshot, progress, 'review', review.id, 0, now + 2 * day), true);
  submit(review, true, false);
  assert.equal(settleDailyQuestion(snapshot, progress, 'review', review.id, 1, now + 2 * day), true);
  assert.ok(progress.memory[1].stability > forgotten.stability);
  assert.ok(progress.memory[0].stability < remembered.stability);
  assert.deepEqual(progress.mistakes.map(({ id }) => id), ['word-0']);
});

test('uses review capacity across decks to spread dates and stop admitting new words', () => {
  const { snapshot, progress } = setup(2);
  const second = createProgress();
  snapshot.decks[imported] = second;
  assert.equal(newWordAllowance(snapshot, now), 6);
  for (const [active, source] of [[progress, deck], [second, otherDeck]]) {
    const round = startRound(active, 'normal', source, 'learn', false, 3);
    for (let index = 0; index < 3; index += 1) {
      submit(round, true);
      assert.equal(settleDailyQuestion(snapshot, active, 'normal', round.id, index, now), true);
    }
  }
  assert.deepEqual([...reviewLoad(snapshot.decks, today).future.entries()].sort(), [[today + 1, 2], [today + 2, 2], [today + 3, 2]]);
  assert.equal(newWordAllowance(snapshot, now), 0);
  snapshot.plan.reviews = 1;
  assert.equal(newWordAllowance(snapshot, now + day), 0);
  assert.equal(newWordAllowance(snapshot, now), 0);
  snapshot.plan.reviews = 5;
  assert.ok(newWordAllowance(snapshot, now) > 0);
  snapshot.plan.reviews = 0;
  assert.equal(newWordAllowance(snapshot, now), 0);
});

test('migrates old progress once, preserves pending answers, and staggers legacy words', () => {
  const { snapshot } = setup(2);
  const progress = restoreProgress({ offset: 9, mistakes: [{ id: 'word-8', count: 2, lastAt: now }],
    review: { id: 'old', queue: ['word-8'], results: [], input: '旧答案' } }, deck);
  snapshot.decks.gre = progress;
  assert.equal(progress.memory, null);
  assert.equal(initializeReviewHistory(snapshot, progress, deck, now), true);
  assert.equal(progress.memory.length, 9);
  assert.equal(progress.review.input, '旧答案');
  assert.equal(pruneReviewRound(progress, today), false);
  assert.equal(reviewLoad(snapshot.decks, today).due, 2);
  const next = restoreProgress({ offset: 4 }, otherDeck);
  snapshot.decks[imported] = next;
  assert.equal(initializeReviewHistory(snapshot, next, otherDeck, now), true);
  const load = reviewLoad(snapshot.decks, today);
  assert.equal(load.due, 2);
  assert.ok([...load.future.values()].every((count) => count <= 2));
  assert.equal(initializeReviewHistory(snapshot, progress, deck, now), false);
  const restored = restoreProgress(parseSnapshot(JSON.stringify(snapshot)).decks.gre, deck);
  assert.deepEqual(restored.memory, progress.memory);
});

test('migrates a legacy deck while its daily review quota is paused', () => {
  const { snapshot } = setup(0);
  const progress = restoreProgress({ offset: 3 }, deck);
  snapshot.decks.gre = progress;
  assert.equal(initializeReviewHistory(snapshot, progress, deck, now), true);
  assert.equal(progress.memory.length, 3);
  assert.equal(dailyAllowance(snapshot, 'review', now), 0);
});

test('does not review scheduled future words when resuming a stale queue', () => {
  const { snapshot, progress } = setup(10);
  progress.memory = [
    { id: 'word-0', lastDay: today - 3, dueDay: today, stability: 2 },
    { id: 'word-1', lastDay: today - 2, dueDay: today, stability: 2 },
  ];
  const round = startRound(progress, 'review', deck, 'review', false, 10, today);
  round.input = '旧答案';
  submit(round, true);
  progress.memory[0].dueDay = today + 1;
  assert.equal(settleDailyQuestion(snapshot, progress, 'review', round.id, 0, now), false);
  assert.equal(pruneReviewRound(progress, today), true);
  assert.deepEqual(round.queue, ['word-1']);
  assert.equal(round.input, '');
  assert.equal(round.feedback, null);
});

test('finds later free dates when nearby slots fill under repeated lapses', () => {
  const { snapshot, progress } = setup(1);
  let peak = 0;
  for (let offset = 0; offset < 60; offset += 1) {
    const date = now + offset * day;
    const currentDay = studyDay(dailyProgress(snapshot, date).date);
    peak = Math.max(peak, reviewLoad(snapshot.decks, currentDay).due);
    for (const kind of ['review', 'normal']) {
      const left = kind === 'normal' ? newWordAllowance(snapshot, date) : dailyAllowance(snapshot, 'review', date);
      const round = startRound(progress, kind, deck, `${offset}-${kind}`, false, left, currentDay);
      if (!round) continue;
      for (let index = 0; index < round.queue.length; index += 1) {
        submit(round, (offset + index) % 4 !== 0);
        assert.equal(settleDailyQuestion(snapshot, progress, kind, round.id, index, date), true);
      }
    }
  }
  assert.equal(peak, 1);
  assert.ok(progress.offset > 3);
});

test('bounded review selection matches full ranking with ties, overdue words and invalid records', () => {
  const memory = Array.from({ length: 500 }, (_, index) => ({
    id: `word-${500 - index}`, lastDay: today - 20 - index % 7,
    dueDay: today + 1 - index % 6, stability: 0.5 + index % 3,
  }));
  const expected = memory.filter((item) => item.dueDay <= today).sort((a, b) =>
    recallEstimate(a, today) - recallEstimate(b, today) || a.dueDay - b.dueDay || a.id.localeCompare(b.id));
  const progress = { memory: [...memory, null, { ...memory[3], stability: 0 }] };
  assert.deepEqual(dueReviews(progress, today), expected);
  for (const limit of [0, 1, 5, 20]) assert.deepEqual(dueReviews(progress, today, limit), expected.slice(0, limit));
});

test('invalid records in inactive decks neither enter review nor occupy new-word capacity', () => {
  const { snapshot } = setup(1);
  const due = { id: 'other-0', lastDay: today - 2, dueDay: today, stability: 2 };
  const saved = snapshot.decks[imported] = { memory: [
    due, { ...due, id: 'other-1', lastDay: today },
    { ...due, id: 'other-2', dueDay: today + 1, stability: 0.1 },
    { ...due, id: 'other-3', stability: 500 }, { dueDay: today + 2 }, null,
  ] };
  assert.deepEqual(dueReviews(saved, today), [due]);
  assert.deepEqual(restoreProgress(saved, otherDeck).memory, [due]);
  const load = reviewLoad(snapshot.decks, today);
  assert.equal(load.due, 1);
  assert.equal(load.future.size, 0);
  assert.equal(newWordAllowance(snapshot, now), 3);
});

test('daily progress follows changes to the plan time zone in the same session', () => {
  const { snapshot } = setup(30);
  const time = Date.parse('2026-12-02T18:00:00Z');
  assert.equal(dailyProgress(snapshot, time).date, '2026-12-03');
  snapshot.plan.timeZone = 'UTC';
  assert.equal(dailyProgress(snapshot, time).date, '2026-12-02');
});
