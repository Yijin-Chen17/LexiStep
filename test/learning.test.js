import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshot, parseSnapshot } from '../shared/study-snapshot.ts';
import { rememberWord, selectLearningWord } from '../client/src/vocabulary/learning.ts';
import { openDailyQuiz, settleQuiz } from '../client/src/vocabulary/quiz.ts';
import { beginLearning, createProgress, dailyProgress, learningAllowance, newPrompt, restoreProgress, settleLearning, wordForPractice } from '../client/src/vocabulary/study.ts';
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

test('requires an initial look, consecutive correct recalls, and a later pass before charging a new word', () => {
  const { snapshot, progress } = setup();
  const batch = beginLearning(snapshot, progress, deck, now);
  assert.equal(selectLearningWord(batch, now).stage, 'intro');
  batch.items.forEach((item) => rememberWord(batch, item, now));
  const [item] = batch.items;
  assert.equal(selectLearningWord(batch, now).id, item.id);
  answer(snapshot, progress, item, now, true);
  answer(snapshot, progress, item, now + 15_000, false);
  assert.equal(item.streak, 0);
  answer(snapshot, progress, item, now + 30_000, true);
  answer(snapshot, progress, item, now + 45_000, true);
  assert.equal(item.stage, 'checkpoint');
  assert.equal(dailyProgress(snapshot, now).normal, 0);
  assert.notEqual(selectLearningWord(batch, now + 45_001)?.id, item.id);
  answer(snapshot, progress, item, now + 75_000, true);
  assert.equal(item.stage, 'mastered');
  assert.equal(dailyProgress(snapshot, now).normal, 1);
  assert.deepEqual(progress.learnedToday.ids, [item.id]);
  assert.equal(progress.memory.length, 1);
  assert.equal(learningAllowance(snapshot, now), 0);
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
