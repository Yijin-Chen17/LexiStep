import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshot, parseSnapshot } from '../shared/study-snapshot.ts';
import { rememberWord, selectLearningWord } from '../client/src/vocabulary/learning.ts';
import { dailyQuizRound, openDailyQuiz, settleQuiz } from '../client/src/vocabulary/quiz.ts';
import { beginLearning, completeLegacyCheckpoints, createProgress, dailyProgress, deckLearnedCount, deckSections, learningAllowance, newPrompt, restoreProgress, settleLearning, wordForPractice } from '../client/src/vocabulary/study.ts';
import { isCorrect, readVocabulary } from '../client/src/vocabulary/vocabulary.ts';

const now = Date.parse('2026-12-02T08:00:00Z');
const words = readVocabulary('alfa,甲\nbeta,乙\ngamma,丙\ndelta,丁');
const deck = { id: 'gre', name: 'Test', words, eligible: words, byId: new Map(words.map((word) => [word.id, word])) };
const plan = { newWords: 4, reviews: 30, repetitions: 2, mode: 'text', timeZone: 'UTC' };

function setup(overrides = {}) {
  const snapshot = { ...createSnapshot(), plan: { ...plan, ...overrides } };
  const progress = snapshot.decks.gre = createProgress();
  return { snapshot, progress };
}

function answer(snapshot, progress, item, when, correct, manual = null, saveMeaning = false) {
  const batch = progress.learning;
  const word = deck.byId.get(item.id);
  batch.prompt = newPrompt('current', [item.id], 'text');
  batch.prompt.input = correct ? word.lines[0] : '个人释义';
  batch.prompt.feedback = { source: 'text', automatic: correct, manual, selected: null, saveMeaning };
  assert.equal(settleLearning(snapshot, progress, item, word, when), true);
}

test('masters a new word as soon as the required consecutive recalls are correct', () => {
  const { snapshot, progress } = setup();
  const batch = beginLearning(snapshot, progress, deck, now);
  assert.equal(selectLearningWord(batch, now).stage, 'intro');
  batch.items.forEach((item) => rememberWord(batch, item, now));
  const [item] = batch.items;
  assert.equal(selectLearningWord(batch, now).id, item.id);
  answer(snapshot, progress, item, now, true);
  assert.equal(item.stage, 'recall');
  assert.equal(dailyProgress(snapshot, now).normal, 0);
  answer(snapshot, progress, item, now + 15_000, false);
  assert.equal(item.streak, 0);
  answer(snapshot, progress, item, now + 30_000, true);
  answer(snapshot, progress, item, now + 45_000, true);
  assert.equal(item.stage, 'mastered');
  assert.notEqual(selectLearningWord(batch, now + 45_001)?.id, item.id);
  assert.equal(dailyProgress(snapshot, now).normal, 1);
  assert.deepEqual(progress.learnedToday.ids, [item.id]);
  assert.equal(progress.memory.length, 1);
  assert.ok(progress.memory[0].dueDay > progress.memory[0].lastDay);
  assert.deepEqual(openDailyQuiz(snapshot, new Map([[item.id, deck.byId.get(item.id)]]), now).queue, [item.id]);
  assert.equal(learningAllowance(snapshot, now), 0);
});

test('credits legacy checkpoints once and keeps an in-progress recall in the same batch', () => {
  const { snapshot, progress } = setup();
  const batch = beginLearning(snapshot, progress, deck, now);
  const [earned, pending] = batch.items;
  earned.stage = 'checkpoint';
  earned.streak = batch.target;
  earned.dueTime = now + 30_000;
  pending.stage = 'recall';
  batch.prompt = newPrompt('pending-recall', [pending.id], 'text');
  batch.prompt.input = '乙';

  const stored = parseSnapshot(JSON.stringify(snapshot));
  const restored = stored.decks.gre = restoreProgress(stored.decks.gre, deck);
  assert.equal(completeLegacyCheckpoints(stored, restored, deck, now), true);
  assert.equal(restored.offset, 1);
  assert.equal(restored.learning.prompt.input, '乙');
  assert.deepEqual(restored.learnedToday.ids, [earned.id]);
  assert.equal(restored.memory[0].id, earned.id);
  assert.equal(dailyProgress(stored, now).normal, 1);

  const reloaded = parseSnapshot(JSON.stringify(stored));
  const reopened = reloaded.decks.gre = restoreProgress(reloaded.decks.gre, deck);
  assert.equal(completeLegacyCheckpoints(reloaded, reopened, deck, now), false);
  assert.equal(dailyProgress(reloaded, now).normal, 1);
});

test('restores an active prompt and its chosen personal meaning without changing the source vocabulary', () => {
  const { snapshot, progress } = setup({ newWords: 1 });
  const batch = beginLearning(snapshot, progress, deck, now);
  const [item] = batch.items;
  rememberWord(batch, item, now);
  assert.equal(selectLearningWord(batch, now), undefined);
  assert.equal(selectLearningWord(batch, now + 15_000).id, item.id);

  batch.prompt = newPrompt('saved', [item.id], 'text');
  batch.prompt.input = '个人释义';
  batch.prompt.feedback = { source: 'text', automatic: false, manual: true, selected: null, saveMeaning: true };
  const stored = parseSnapshot(JSON.stringify(snapshot));
  const restored = stored.decks.gre = restoreProgress(stored.decks.gre, deck);
  assert.equal(restored.learning.prompt.feedback.saveMeaning, true);
  const word = deck.byId.get(item.id);
  assert.equal(settleLearning(stored, restored, restored.learning.items[0], word, now + 15_000), true);
  assert.equal(isCorrect('个人释义', wordForPractice(restored, word)), true);
  assert.equal(isCorrect('个人释义', word), false);
  assert.equal(settleLearning(stored, restored, restored.learning.items[0], word, now + 15_000), false);
});

test('retains a completed test attempt and only appends newly learned words after resuming', () => {
  const { snapshot } = setup();
  const terms = new Map([[words[0].id, words[0]]]);
  let quiz = openDailyQuiz(snapshot, terms, now);
  quiz.input = '其他释义';
  quiz.feedback = { source: 'text', automatic: false, manual: true, selected: null };
  assert.equal(settleQuiz(quiz), true);
  assert.equal(settleQuiz(quiz), false);
  terms.set(words[1].id, words[1]);

  const stored = parseSnapshot(JSON.stringify(snapshot));
  quiz = openDailyQuiz(stored, terms, now);
  assert.deepEqual(quiz.queue, [words[0].id, words[1].id]);
  assert.deepEqual(quiz.results, [true]);
  assert.deepEqual(openDailyQuiz(stored, terms, now + 86_400_000).results, []);
});

test('restores a revealed daily quiz answer and counts it wrong exactly once', () => {
  const { snapshot } = setup();
  const terms = new Map([[words[0].id, words[0]]]);
  const quiz = openDailyQuiz(snapshot, terms, now);
  quiz.feedback = { source: 'shown', automatic: false, manual: null, selected: null };

  const restored = openDailyQuiz(parseSnapshot(JSON.stringify(snapshot)), terms, now);
  assert.deepEqual(restored.feedback, quiz.feedback);
  assert.equal(restored.input, '');
  assert.equal(settleQuiz(restored), true);
  assert.deepEqual(restored.results, [false]);
  assert.equal(settleQuiz(restored), false);
});

test('removing a deck preserves other quiz grades and the current draft without mutating the dashboard snapshot', () => {
  const { snapshot } = setup();
  const terms = new Map(deck.byId);
  terms.delete('delta');
  const quiz = openDailyQuiz(snapshot, terms, now);
  quiz.results.push(false, true);
  quiz.input = '丙';
  quiz.feedback = { source: 'text', automatic: true, manual: null, selected: null };
  terms.delete('alfa');
  terms.set('delta', words[3]);

  const before = JSON.stringify(snapshot);
  const preview = dailyQuizRound(snapshot, terms, now);
  assert.equal(JSON.stringify(snapshot), before);
  assert.deepEqual(preview.queue, ['beta', 'gamma', 'delta']);
  assert.deepEqual(preview.results, [true]);
  assert.equal(preview.input, '丙');
  assert.equal(preview.feedback.automatic, true);
  const resumed = openDailyQuiz(snapshot, terms, now);
  assert.deepEqual(resumed, preview);
  assert.ok(settleQuiz(resumed));
  assert.deepEqual(resumed.results, [true, true]);
  assert.equal(resumed.queue[resumed.results.length], 'delta');
});

test('removing the current quiz term clears its feedback and restores a usable mode and round id', () => {
  const { snapshot } = setup({ mode: 'choice' });
  const terms = new Map(deck.byId);
  const quiz = openDailyQuiz(snapshot, terms, now);
  quiz.results.push(false);
  quiz.id = 'stale';
  quiz.mode = 'listen';
  quiz.input = '乙';
  quiz.choices = [{ label: '甲', correct: false }, { label: '乙', correct: true }];
  quiz.feedback = { source: 'shown', automatic: false, manual: null, selected: null };
  terms.delete('beta');
  const resumed = openDailyQuiz(snapshot, terms, now);
  assert.equal(resumed.id, dailyProgress(snapshot, now).date);
  assert.equal(resumed.mode, 'choice');
  assert.deepEqual(resumed.results, [false]);
  assert.deepEqual(resumed.queue, ['alfa', 'gamma', 'delta']);
  assert.equal(resumed.input, '');
  assert.equal(resumed.feedback, null);
  assert.equal(resumed.choices, null);
  assert.equal(settleQuiz(resumed), false);
});

test('refills a rolling pool after out-of-order mastery and restores it without duplicates', () => {
  const many = readVocabulary(Array.from({ length: 16 }, (_, i) => `word${String.fromCharCode(97 + i)},释义${i}`).join('\n'));
  const large = { id: 'gre', name: 'Large', words: many, eligible: many, byId: new Map(many.map((word) => [word.id, word])) };
  const snapshot = { ...createSnapshot(), plan: { ...plan, newWords: 16, repetitions: 2 } };
  const progress = snapshot.decks.gre = createProgress();
  const batch = beginLearning(snapshot, progress, large, now);
  assert.equal(batch.items.length, 10);
  const item = batch.items[4];
  item.stage = 'recall';
  item.streak = batch.target - 1;
  batch.prompt = newPrompt('mastery', [item.id], 'text');
  batch.prompt.input = '释义4';
  batch.prompt.feedback = { source: 'text', automatic: true, manual: null, selected: null };
  assert.equal(settleLearning(snapshot, progress, item, many[4], now, large), true);
  assert.equal(batch.items.filter((entry) => entry.stage !== 'mastered').length, 10);
  assert.equal(batch.items.at(-1).id, many[10].id);
  assert.equal(progress.offset, 0);
  const restoredSnapshot = parseSnapshot(JSON.stringify(snapshot));
  const restored = restoreProgress(restoredSnapshot.decks.gre, large);
  assert.equal(restored.learning.items.length, 11);
  assert.equal(new Set(restored.learning.items.map((entry) => entry.id)).size, 11);
  assert.equal(restored.learning.items[4].stage, 'mastered');
});

test('migrates old default repetitions once while preserving later explicit settings', () => {
  const legacy = { ...createSnapshot(), plan: { ...plan, repetitions: 3 } };
  delete legacy.learningVersion;
  const progress = legacy.decks.gre = createProgress();
  progress.learning = { items: [{ id: words[0].id, stage: 'recall', streak: 1, dueStep: 2, dueTime: now }],
    step: 1, target: 3, mode: 'text', prompt: null };
  const migrated = parseSnapshot(JSON.stringify(legacy));
  assert.equal(migrated.plan.repetitions, 2);
  assert.equal(restoreProgress(migrated.decks.gre, deck).learning.target, 2);
  migrated.plan.repetitions = 3;
  migrated.decks.gre.learning.target = 3;
  const reloaded = parseSnapshot(JSON.stringify(migrated));
  assert.equal(reloaded.plan.repetitions, 3);
  assert.equal(restoreProgress(reloaded.decks.gre, deck).learning.target, 3);
});

test('supports jumping directly to a later deck section without starting from the beginning', () => {
  const many = readVocabulary(Array.from({ length: 16 }, (_, i) => `word${String.fromCharCode(97 + i)},释义${i}`).join('\n'));
  const large = { id: 'gre', name: 'Large', words: many, eligible: many, byId: new Map(many.map((word) => [word.id, word])) };
  const snapshot = { ...createSnapshot(), plan: { ...plan, newWords: 16, repetitions: 2, unitSize: 6 } };
  const progress = snapshot.decks.gre = createProgress();
  const initialSections = deckSections(progress, large, 6);
  assert.deepEqual(initialSections.map((s) => [s.start, s.end, s.learned]), [[0, 6, 0], [6, 12, 0], [12, 16, 0]]);

  const batch = beginLearning(snapshot, progress, large, now, { range: { start: 12, end: 16 } });
  assert.deepEqual(batch.items.map((item) => item.id), many.slice(12, 16).map((w) => w.id));
  assert.deepEqual(batch.range, { start: 12, end: 16 });

  const reloaded = parseSnapshot(JSON.stringify(snapshot));
  const restored = reloaded.decks.gre = restoreProgress(reloaded.decks.gre, large);
  assert.deepEqual(restored.learning.range, { start: 12, end: 16 });
  assert.equal(restored.learning.items[0].id, many[12].id);

  const item = restored.learning.items[0];
  item.stage = 'recall';
  item.streak = restored.learning.target - 1;
  restored.learning.prompt = newPrompt('section-mastery', [item.id], 'text');
  restored.learning.prompt.input = '释义12';
  restored.learning.prompt.feedback = { source: 'text', automatic: true, manual: null, selected: null };
  assert.equal(settleLearning(reloaded, restored, item, many[12], now, large), true);
  assert.equal(restored.offset, 0);
  assert.equal(deckLearnedCount(restored, large), 1);
  assert.deepEqual(reloaded.history?.['2026-12-02'], { normal: 1, review: 0 });
  const updatedSections = deckSections(restored, large, 6);
  assert.deepEqual(updatedSections.map((s) => [s.learned, s.active]), [[0, false], [0, false], [1, true]]);
});

test('relearning a completed section refills beyond ten words and resumes after the daily limit', () => {
  const many = readVocabulary(Array.from({ length: 20 }, (_, i) => `word${i},释义${i}`).join('\n'));
  const large = { id: 'gre', name: 'Large', words: many, eligible: many, byId: new Map(many.map((word) => [word.id, word])) };
  const range = { start: 2, end: 18 };
  let { snapshot, progress } = setup({ newWords: 12, repetitions: 1 });
  const today = Math.floor(now / 86_400_000);
  progress.memory = many.map(({ id }) => ({ id, lastDay: today - 2, dueDay: today + 8, stability: 10 }));
  const seen = [];
  function master(index, when) {
    const batch = progress.learning;
    const item = batch.items[index];
    seen.push(item.id);
    rememberWord(batch, item, when);
    batch.prompt = newPrompt('repeat', [item.id], 'card');
    batch.prompt.feedback = { source: 'card', automatic: false, manual: true, selected: null };
    assert.ok(settleLearning(snapshot, progress, item, large.byId.get(item.id), when, large));
  }
  function reload() {
    snapshot = parseSnapshot(JSON.stringify(snapshot));
    progress = snapshot.decks.gre = restoreProgress(snapshot.decks.gre, large);
  }

  beginLearning(snapshot, progress, large, now, { range, restart: true });
  master(4, now);
  assert.equal(progress.learning.items.at(-1).id, many[12].id);
  reload();
  for (let i = 1; i < 12; i += 1) master(0, now);
  assert.equal(dailyProgress(snapshot, now).normal, 12);
  reload();
  assert.equal(beginLearning(snapshot, progress, large, now).items.length, 0);
  const tomorrow = now + 86_400_000;
  const resumed = beginLearning(snapshot, progress, large, tomorrow, { range });
  assert.deepEqual(resumed.items.map(({ id }) => id), ['word14', 'word15', 'word16', 'word17']);
  for (let i = 0; i < 4; i += 1) master(0, tomorrow);
  assert.equal(progress.learning, null);
  assert.equal(progress.offset, 0);
  assert.equal(dailyProgress(snapshot, tomorrow).normal, 4);
  assert.deepEqual(seen.sort(), many.slice(range.start, range.end).map(({ id }) => id).sort());
  assert.equal(progress.memory.length, many.length);
});

test('relearning a whole deck continues at the next word after an overnight reload', () => {
  const { snapshot, progress } = setup({ newWords: 1, repetitions: 1 });
  const today = Math.floor(now / 86_400_000);
  progress.memory = words.map(({ id }) => ({ id, lastDay: today - 2, dueDay: today + 8, stability: 10 }));
  const batch = beginLearning(snapshot, progress, deck, now, true);
  const [item] = batch.items;
  rememberWord(batch, item, now);
  answer(snapshot, progress, item, now, true);
  const saved = parseSnapshot(JSON.stringify(snapshot));
  const restored = saved.decks.gre = restoreProgress(saved.decks.gre, deck);
  assert.equal(restored.offset, 1);
  assert.ok(restored.learning);
  const resumed = beginLearning(saved, restored, deck, now + 86_400_000);
  assert.deepEqual(resumed.items.map(({ id }) => id), ['beta']);
});

test('rejects an empty restart with an invalid cursor instead of restoring a stalled batch', () => {
  const { snapshot, progress } = setup({ newWords: 1, repetitions: 1 });
  const range = { start: 1, end: 4 };
  const batch = beginLearning(snapshot, progress, deck, now, { range, restart: true });
  rememberWord(batch, batch.items[0], now);
  answer(snapshot, progress, batch.items[0], now, true);
  for (const repeatFrom of [undefined, 0, range.start, 2.5, range.end, 5]) {
    assert.equal(restoreProgress({ ...progress, learning: { ...batch, repeatFrom } }, deck).learning, null);
  }
});

test('failed section switches keep the active prompt and successful switches reuse its quota', () => {
  const { snapshot, progress } = setup({ newWords: 1 });
  const batch = beginLearning(snapshot, progress, deck, now, { range: { start: 0, end: 2 } });
  rememberWord(batch, batch.items[0], now);
  batch.prompt = newPrompt('draft', [batch.items[0].id], 'text');
  batch.prompt.input = '草稿';
  const next = { range: { start: 2, end: 4 } };
  snapshot.plan.reviews = 0;
  assert.equal(beginLearning(snapshot, progress, deck, now, next), null);
  assert.equal(progress.learning, batch);
  assert.equal(progress.learning.prompt.input, '草稿');
  snapshot.plan.reviews = 30;
  assert.equal(learningAllowance(snapshot, now), 0);
  assert.equal(beginLearning(snapshot, progress, deck, now, next).items[0].id, 'gamma');
});

test('flashcard directions survive reload and self-ratings follow the learning plan, separate from the quiz', () => {
  for (const mode of ['card', 'reverse', 'listen']) {
    const { snapshot, progress } = setup({ mode });
    const batch = beginLearning(snapshot, progress, deck, now);
    batch.items.forEach((item) => rememberWord(batch, item, now));
    const id = batch.items[0].id;
    batch.prompt = newPrompt('card-recall', [id], batch.mode);
    progress.difficult = [id, 'unknown', id, null];
    const saved = parseSnapshot(JSON.stringify(snapshot));
    const restored = saved.decks.gre = restoreProgress(saved.decks.gre, deck);
    assert.equal(saved.plan.mode, mode);
    assert.deepEqual(restored.difficult, [id]);
    assert.equal(restored.learning.prompt.mode, mode);
    const item = restored.learning.items[0];
    for (const [i, known] of [true, false, true, true].entries()) {
      const prompt = restored.learning.prompt ??= newPrompt('next', [id], mode);
      prompt.feedback = { source: 'card', automatic: false, manual: known, selected: null };
      assert.ok(settleLearning(saved, restored, item, deck.byId.get(id), now + i * 16000));
      assert.equal(restored.memory.length, i === 3 ? 1 : 0);
    }
    assert.equal(restored.mistakes[0].id, id);
    assert.equal(openDailyQuiz(saved, new Map([[id, deck.byId.get(id)]]), now).mode, 'text');
  }
});
