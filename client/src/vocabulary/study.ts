import { isCorrect, normalizeAnswer, personalMeaning, withPersonalMeanings } from './vocabulary.ts';
import { dueIds, dueReviews, isWordMemory, nextMemory, PLANNING_DAYS, reviewLoad, studyDay } from './review.ts';
import { addLearningWords, finishRecall, isLearningWord, LEARNING_BATCH_SIZE, startLearning } from './learning.ts';
import type { LearningBatch, LearningRange, LearningWord } from './learning.ts';

import { HISTORY_LIMIT, isAnswerMode, PLAN_DEFAULTS, PLAN_LIMITS } from '../../../shared/study-snapshot.ts';

import type { AnswerMode, DailyStudy, PracticeKind, StudySnapshot } from '../../../shared/study-snapshot.ts';
import { isFiniteNumber, isInteger, isRecord, isSafeInteger } from '../../../shared/validation.ts';
import type { WordMemory } from './review.ts';
import type { VocabularyDeck, VocabularyWord, WordChoice } from './vocabulary.ts';

export type WordFeedback =
  { source: 'card'; automatic: false; manual: boolean; selected: null } |
  { source: 'text'; automatic: boolean; manual: boolean | null; selected: null; saveMeaning?: boolean } |
  { source: 'choice'; automatic: boolean; manual: null; selected: number } |
  { source: 'shown'; automatic: false; manual: null; selected: null };

export interface StudyRound {
  id: string;
  queue: string[];
  results: boolean[];
  input: string;
  choices: WordChoice[] | null;
  feedback: WordFeedback | null;
  mode: AnswerMode;
}

export interface Mistake {
  id: string;
  count: number;
  lastAt: number;
}

export interface VocabularyProgress {
  mode: AnswerMode;
  offset: number;
  normal: StudyRound | null;
  review: StudyRound | null;
  mistakes: Mistake[];
  memory: WordMemory[] | null;
  learning: LearningBatch | null;
  learnedToday: { date: string; ids: string[] } | null;
  meanings: Record<string, string[]>;
  difficult: string[];
}

const ROUND_SIZE = 20;

export function createProgress(): VocabularyProgress {
  return { mode: 'text', offset: 0, normal: null, review: null, mistakes: [], memory: [], learning: null, learnedToday: null, meanings: {}, difficult: [] };
}

let dateFormatter: Intl.DateTimeFormat | undefined;
let formatterZone: string | undefined;

export function wordCountsForDate(snapshot: StudySnapshot, date: string) {
  const daily = snapshot.daily?.date === date ? snapshot.daily : null;
  const history = snapshot.history?.[date];
  const proof = snapshot.checkins?.[date]?.vocab;
  return {
    normal: Math.max(daily?.normal ?? 0, history?.normal ?? 0, proof?.normal ?? 0),
    review: Math.max(daily?.review ?? 0, history?.review ?? 0, proof?.review ?? 0),
  };
}

export function dailyProgress(snapshot: StudySnapshot, now: Date | number = new Date()): DailyStudy {
  const timeZone = snapshot.plan?.timeZone;
  if (!dateFormatter || formatterZone !== timeZone) {
    dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatterZone = timeZone;
  }
  const date = dateFormatter.format(now);
  return { date, ...wordCountsForDate(snapshot, date) };
}

export function dailyAllowance(snapshot: StudySnapshot, kind: PracticeKind, now?: number) {
  const goal = kind === 'normal' ? snapshot.plan?.newWords : snapshot.plan?.reviews;
  return Math.max(0, (goal ?? 0) - dailyProgress(snapshot, now)[kind]);
}

export function newWordAllowance(snapshot: StudySnapshot, now?: number) {
  const configured = dailyAllowance(snapshot, 'normal', now);
  const limit = snapshot.plan?.reviews;
  if (!limit || !configured) return 0;
  const today = studyDay(dailyProgress(snapshot, now).date);
  const load = reviewLoad(snapshot.decks, today);
  if (load.due > dailyAllowance(snapshot, 'review', now)) return 0;
  let room = 0;
  let carry = 0;
  for (let offset = 1; offset <= PLANNING_DAYS; offset += 1) {
    const booked = (load.future.get(today + offset) ?? 0) + carry;
    room += Math.max(0, limit - booked);
    carry = Math.max(0, booked - limit);
  }
  return Math.min(configured, room);
}

export function initializeReviewHistory(snapshot: StudySnapshot, progress: VocabularyProgress, deck: VocabularyDeck, now = Date.now()) {
  if (progress.memory !== null || !snapshot.plan) return false;
  const today = studyDay(dailyProgress(snapshot, now).date);
  const limit = snapshot.plan.reviews || PLAN_DEFAULTS.reviews;
  const load = reviewLoad(snapshot.decks, today);
  const capacityToday = snapshot.plan.reviews ? dailyAllowance(snapshot, 'review', now) : 0;
  const mistakes = new Set(progress.mistakes.map((item) => item.id));
  const pending = new Set(progress.review?.queue.slice(progress.review.results.length) ?? []);
  const learned = new Set([...pending, ...mistakes, ...deck.eligible.slice(0, progress.offset).map((word) => word.id)]);
  let dueDay = today;
  let booked = load.due;
  let carry = Math.max(0, booked - capacityToday);
  progress.memory = [...learned].map((id) => {
    const stability = mistakes.has(id) ? 0.75 : 2;
    if (pending.has(id)) {
      booked += 1;
      carry = Math.max(0, booked - capacityToday);
      return { id, stability, lastDay: today - 2, dueDay: today };
    }
    while (booked >= (dueDay === today ? capacityToday : limit)) {
      dueDay += 1;
      booked = (load.future.get(dueDay) ?? 0) + carry;
      carry = Math.max(0, booked - limit);
    }
    booked += 1;
    return { id, stability, lastDay: today - 2, dueDay };
  });
  return true;
}

function recordDailyHistory(snapshot: StudySnapshot, nextDaily: DailyStudy) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(nextDaily.date)) {
    const history = { ...snapshot.history };
    const previous = snapshot.daily;
    // Older snapshots may only have the latest daily total, with no history entry.
    if (previous && previous.date !== nextDaily.date && (previous.normal || previous.review)) {
      history[previous.date] = wordCountsForDate(snapshot, previous.date);
    }
    history[nextDaily.date] = { normal: nextDaily.normal, review: nextDaily.review };
    const entries = Object.entries(history)
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-HISTORY_LIMIT);
    snapshot.history = Object.fromEntries(entries);
  }
  snapshot.daily = nextDaily;
}

export function settleDailyQuestion(snapshot: StudySnapshot, progress: VocabularyProgress, kind: PracticeKind, roundId: string, index: number, now = Date.now()) {
  if (!snapshot.plan) return false;
  const remaining = kind === 'normal' ? newWordAllowance(snapshot, now) : dailyAllowance(snapshot, kind, now);
  const daily = dailyProgress(snapshot, now);
  const today = studyDay(daily.date);
  const round = progress[kind];
  const id = round?.queue[index];
  if (kind === 'review' && !progress.memory?.some((record) => record.id === id && record.dueDay <= today)) return false;
  if (!round || id === undefined || !remaining || !settleQuestion(progress, kind, roundId, index, now)) return false;
  recordDailyHistory(snapshot, { ...daily, [kind]: daily[kind] + 1 });
  scheduleMemory(snapshot, progress, id, round.results[index], now);
  return true;
}

function scheduleMemory(snapshot: StudySnapshot, progress: VocabularyProgress, id: string, correct: boolean, now: number) {
  if (!snapshot.plan) return;
  const today = studyDay(dailyProgress(snapshot, now).date);
  progress.memory ??= [];
  const memoryIndex = progress.memory.findIndex((record) => record.id === id);
  const previous = progress.memory[memoryIndex];
  const load = reviewLoad(snapshot.decks, today, previous);
  const record = nextMemory(id, previous, correct, today, snapshot.plan.reviews,
    load, dailyAllowance(snapshot, 'review', now));
  if (previous) progress.memory[memoryIndex] = record;
  else progress.memory.push(record);
}

export function newPrompt(id: string, queue: string[], mode: AnswerMode): StudyRound {
  return { id, queue, results: [], input: '', choices: null, feedback: null, mode };
}

export function restoreRound(round: unknown, terms: ReadonlyMap<string, VocabularyWord>, defaultMode: AnswerMode, limit = ROUND_SIZE): StudyRound | null {
  if (!isRecord(round) || typeof round.id !== 'string' || !Array.isArray(round.queue) || !round.queue.length ||
      round.queue.length > limit || new Set(round.queue).size !== round.queue.length ||
      !round.queue.every((id: unknown): id is string => typeof id === 'string' && terms.has(id)) || !Array.isArray(round.results) ||
      round.results.length > round.queue.length || !round.results.every((result: unknown) => typeof result === 'boolean')) return null;
  const word = terms.get(round.queue[round.results.length]);
  const candidateChoices: unknown[] | null = Array.isArray(round.choices) ? round.choices : null;
  const hasOptions = candidateChoices && candidateChoices.length >= 2 && candidateChoices.length <= 4 &&
    candidateChoices.every((choice): choice is WordChoice => isRecord(choice) && typeof choice.label === 'string' && !!word &&
      typeof choice.correct === 'boolean' && choice.correct === isCorrect(choice.label, word)) &&
    candidateChoices.filter((choice) => choice.correct).length === 1 &&
    new Set(candidateChoices.map((choice) => normalizeAnswer(choice.label))).size === candidateChoices.length;
  const choices: WordChoice[] | null = hasOptions ? candidateChoices : candidateChoices?.length === 0 ? [] : null;
  const saved = round.feedback;
  let feedback: WordFeedback | null = null;
  const input = typeof round.input === 'string' ? round.input : '';
  if (word && isRecord(saved)) {
    if (saved.source === 'text' && normalizeAnswer(input)) {
      const manual = typeof saved.manual === 'boolean' ? saved.manual : null;
      feedback = { source: 'text', automatic: isCorrect(input, word), manual, selected: null };
      if (manual === true && saved.saveMeaning === true) feedback.saveMeaning = true;
    } else if (saved.source === 'choice' && choices && isInteger(saved.selected) && choices[saved.selected]) {
      feedback = { source: 'choice', automatic: choices[saved.selected].correct, manual: null, selected: saved.selected };
    } else if (saved.source === 'shown') {
      feedback = { source: 'shown', automatic: false, manual: null, selected: null };
    }
  }
  const mode = isAnswerMode(round.mode) ? round.mode : defaultMode;
  return { id: round.id, queue: round.queue, results: round.results, input, choices, feedback, mode };
}

export function restoreProgress(saved: unknown, deck: VocabularyDeck): VocabularyProgress {
  if (!isRecord(saved)) return createProgress();
  const meanings: VocabularyProgress['meanings'] = {};
  if (isRecord(saved.meanings)) for (const [id, values] of Object.entries(saved.meanings)) {
    if (!deck.byId.has(id) || !Array.isArray(values)) continue;
    const unique = new Map<string, string>();
    for (const value of values as unknown[]) {
      const meaning = typeof value === 'string' ? personalMeaning(value) : null;
      if (meaning) unique.set(normalizeAnswer(meaning), meaning);
    }
    if (unique.size) Object.defineProperty(meanings, id, { value: [...unique.values()], enumerable: true, writable: true, configurable: true });
  }
  const terms = new Map(deck.eligible.map((word) => [word.id, withPersonalMeanings(word, Object.hasOwn(meanings, word.id) ? meanings[word.id] : [])]));
  const mistakes: unknown[] = Array.isArray(saved.mistakes) ? saved.mistakes : [];
  const entries = new Map<string, Mistake>();
  for (const item of mistakes) {
    if (isRecord(item) && typeof item.id === 'string' && terms.has(item.id) && isSafeInteger(item.count) && item.count > 0 && isFiniteNumber(item.lastAt)) {
      entries.set(item.id, { id: item.id, count: item.count, lastAt: item.lastAt });
    }
  }
  const mode = isAnswerMode(saved.mode) ? saved.mode : 'text';
  const memory = new Map<string, WordMemory>();
  const savedMemory: unknown[] | null = Array.isArray(saved.memory) ? saved.memory : null;
  for (const item of savedMemory ?? []) {
    if (isWordMemory(item) && terms.has(item.id)) {
      const { id, lastDay, dueDay, stability } = item;
      memory.set(id, { id, lastDay, dueDay, stability });
    }
  }
  const offset = isInteger(saved.offset) ? Math.max(0, Math.min(saved.offset, terms.size)) : 0;
  const learned = saved.learnedToday;
  const learnedToday = isRecord(learned) && typeof learned.date === 'string' && Array.isArray(learned.ids)
    ? { date: learned.date, ids: [...new Set(learned.ids.filter((id: unknown): id is string => typeof id === 'string' && terms.has(id)))] } : null;
  const batch = saved.learning;
  let learning: LearningBatch | null = null;
  if (isRecord(batch) && isSafeInteger(batch.step) && batch.step >= 0 && isInteger(batch.target) && batch.target >= 1 &&
      batch.target <= PLAN_LIMITS.repetitions && Array.isArray(batch.items) &&
      batch.items.every(isLearningWord)) {
    let validItems = false;
    let range: LearningRange | undefined;
    if (isRecord(batch.range) && isInteger(batch.range.start) && isInteger(batch.range.end) &&
        batch.range.start >= 0 && batch.range.start < batch.range.end && batch.range.end <= deck.eligible.length) {
      const allowed = new Set(deck.eligible.slice(batch.range.start, batch.range.end).map((word) => word.id));
      const ids = batch.items.map((item) => item.id);
      if (new Set(ids).size === ids.length && ids.every((id) => allowed.has(id))) {
        validItems = true;
        range = { start: batch.range.start, end: batch.range.end };
      }
    } else if (batch.items.length <= deck.eligible.length - offset &&
        batch.items.every((item, index) => item.id === deck.eligible[offset + index]?.id)) {
      validItems = true;
    }
    const next = batch.repeatFrom;
    const repeating = isInteger(next) && next > (range?.start ?? 0) && next < (range?.end ?? deck.eligible.length) &&
      (range ? next - batch.items.length >= range.start : next === offset + batch.items.length) &&
      batch.items.every((item, i, items) => item.id === deck.eligible[next - items.length + i]?.id);
    if (validItems && (batch.items.length ? batch.items.some((item) => item.stage !== 'mastered') : repeating)) {
      const batchMode = isAnswerMode(batch.mode) ? batch.mode : 'text';
      const prompt = restoreRound(batch.prompt, terms, batchMode, 1);
      const active = batch.items.find((item) => item.id === prompt?.queue[0]);
      learning = { items: batch.items, step: batch.step, target: batch.target, mode: batchMode,
        ...(range ? { range } : {}),
        ...(repeating ? { repeatFrom: next } : {}),
        prompt: prompt && !prompt.results.length && (active?.stage === 'recall' || active?.stage === 'checkpoint') ? prompt : null };
    }
  }
  return {
    mode,
    offset,
    normal: restoreRound(saved.normal, terms, mode),
    review: restoreRound(saved.review, terms, mode),
    mistakes: [...entries.values()],
    memory: savedMemory ? [...memory.values()] : null,
    learning, learnedToday, meanings,
    difficult: Array.isArray(saved.difficult)
      ? [...new Set(saved.difficult.filter((id: unknown): id is string => typeof id === 'string' && terms.has(id)))] : [],
  };
}

export function wordForPractice(progress: VocabularyProgress, word: VocabularyWord) {
  return withPersonalMeanings(word, Object.hasOwn(progress.meanings, word.id) ? progress.meanings[word.id] : []);
}

export function learningAllowance(snapshot: StudySnapshot, now = Date.now(), replacing?: VocabularyProgress) {
  let reserved = 0;
  for (const entry of Object.values(snapshot.decks)) {
    if (entry === replacing || !isRecord(entry) || !isRecord(entry.learning) || !Array.isArray(entry.learning.items)) continue;
    reserved += entry.learning.items.filter((item: unknown) => isLearningWord(item) && item.stage !== 'mastered').length;
  }
  return Math.max(0, newWordAllowance(snapshot, now) - reserved);
}

export function learnedWordSet(progress: VocabularyProgress, deck: VocabularyDeck) {
  const learned = new Set<string>();
  if (progress.memory === null) {
    for (const word of deck.eligible.slice(0, progress.offset)) learned.add(word.id);
  } else {
    for (const record of progress.memory) learned.add(record.id);
  }
  for (const item of progress.learning?.items ?? []) {
    if (item.stage === 'mastered') learned.add(item.id);
  }
  return learned;
}

export function deckLearnedCount(progress: VocabularyProgress, deck: VocabularyDeck) {
  const learned = learnedWordSet(progress, deck);
  let count = 0;
  for (const word of deck.eligible) if (learned.has(word.id)) count += 1;
  return count;
}

export function deckSections(progress: VocabularyProgress, deck: VocabularyDeck, unitSize: number) {
  const size = Math.max(PLAN_LIMITS.minUnitSize, Math.min(PLAN_LIMITS.unitSize, Math.floor(unitSize) || PLAN_DEFAULTS.unitSize));
  const learned = learnedWordSet(progress, deck);
  const sections: { index: number; start: number; end: number; total: number; learned: number; firstTerm: string; lastTerm: string; active: boolean }[] = [];
  for (let start = 0, index = 0; start < deck.eligible.length; start += size, index += 1) {
    const end = Math.min(deck.eligible.length, start + size);
    const slice = deck.eligible.slice(start, end);
    let done = 0;
    for (const word of slice) if (learned.has(word.id)) done += 1;
    const range = progress.learning?.range;
    const active = !!range && range.start === start && range.end === end;
    sections.push({
      index, start, end, total: slice.length, learned: done,
      firstTerm: slice[0]?.term ?? '', lastTerm: slice.at(-1)?.term ?? '', active,
    });
  }
  return sections;
}

function unlearnedInRange(progress: VocabularyProgress, deck: VocabularyDeck, start: number, end: number, exclude: ReadonlySet<string> = new Set()) {
  const learned = learnedWordSet(progress, deck);
  return deck.eligible.slice(start, end)
    .map((word) => word.id)
    .filter((id) => !learned.has(id) && !exclude.has(id));
}

export function beginLearning(snapshot: StudySnapshot, progress: VocabularyProgress, deck: VocabularyDeck, now: number,
  options: boolean | { restart?: boolean; range?: LearningRange } = false) {
  if (!snapshot.plan) return progress.learning;
  const restart = typeof options === 'boolean' ? options : !!options.restart;
  const range = typeof options === 'object' ? options.range : undefined;
  const current = progress.learning?.range;
  if (progress.learning && (!range || (!restart && current?.start === range.start && current.end === range.end))) {
    refillLearning(snapshot, progress, deck, now);
    return progress.learning;
  }
  // Reuse the current reservation without discarding its draft if the switch fails.
  const size = Math.min(LEARNING_BATCH_SIZE, learningAllowance(snapshot, now, progress));
  if (!size) return null;
  const start = range?.start ?? (restart ? 0 : progress.offset);
  const end = range?.end ?? deck.eligible.length;
  const ids = range && !restart
    ? unlearnedInRange(progress, deck, start, end).slice(0, size)
    : deck.eligible.slice(start, Math.min(end, start + size)).map((word) => word.id);
  if (!ids.length) return null;
  if (restart && !range) progress.offset = 0;
  progress.normal = null;
  progress.learning = startLearning(ids, snapshot.plan.repetitions ?? PLAN_DEFAULTS.repetitions, snapshot.plan.mode, range);
  if (restart && start + ids.length < end) progress.learning.repeatFrom = start + ids.length;
  return progress.learning;
}

export function refillLearning(snapshot: StudySnapshot, progress: VocabularyProgress, deck: VocabularyDeck, now: number) {
  const batch = progress.learning;
  if (!batch) return false;
  const active = batch.items.filter((item) => item.stage !== 'mastered').length;
  if (active >= LEARNING_BATCH_SIZE) return false;
  const count = Math.min(LEARNING_BATCH_SIZE - active, learningAllowance(snapshot, now));
  if (count <= 0) return false;
  if (batch.range && batch.repeatFrom === undefined) {
    const existing = new Set(batch.items.map((item) => item.id));
    const ids = unlearnedInRange(progress, deck, batch.range.start, batch.range.end, existing).slice(0, count);
    if (!ids.length) return false;
    addLearningWords(batch, ids);
    return true;
  }
  const start = batch.repeatFrom ?? progress.offset + batch.items.length;
  const end = batch.range?.end ?? deck.eligible.length;
  const ids = deck.eligible.slice(start, Math.min(end, start + count)).map((word) => word.id);
  if (!ids.length) return false;
  addLearningWords(batch, ids);
  if (batch.repeatFrom !== undefined) {
    batch.repeatFrom += ids.length;
    if (batch.repeatFrom === end) delete batch.repeatFrom;
  }
  return true;
}

function savePromptMeaning(progress: VocabularyProgress, word: VocabularyWord, prompt: StudyRound) {
  const feedback = prompt.feedback;
  if (feedback?.source !== 'text' || feedback.manual !== true || !feedback.saveMeaning) return;
  const meaning = personalMeaning(prompt.input);
  if (meaning && !isCorrect(meaning, wordForPractice(progress, word))) {
    const previous = Object.hasOwn(progress.meanings, word.id) ? progress.meanings[word.id] : [];
    progress.meanings = { ...progress.meanings, [word.id]: [...previous, meaning] };
  }
}

function recordLearnedWord(snapshot: StudySnapshot, progress: VocabularyProgress, id: string, now: number) {
  const day = dailyProgress(snapshot, now);
  recordDailyHistory(snapshot, { ...day, normal: day.normal + 1 });
  const prior = progress.learnedToday?.date === day.date ? progress.learnedToday.ids : [];
  progress.learnedToday = { date: day.date, ids: [...new Set([...prior, id])] };
  scheduleMemory(snapshot, progress, id, true, now);
}

function finishLearningBatch(snapshot: StudySnapshot, progress: VocabularyProgress, batch: LearningBatch, now: number, deck?: VocabularyDeck) {
  while (batch.items[0]?.stage === 'mastered') {
    batch.items.shift();
    if (!batch.range) progress.offset += 1;
  }
  if (deck) refillLearning(snapshot, progress, deck, now);
  if (!batch.items.length && batch.repeatFrom === undefined) progress.learning = null;
}

export function completeLegacyCheckpoints(snapshot: StudySnapshot, progress: VocabularyProgress, deck: VocabularyDeck, now: number) {
  const batch = progress.learning;
  if (!snapshot.plan || !batch) return false;
  const checkpoints = batch.items.filter((item) => item.stage === 'checkpoint');
  if (!checkpoints.length) return false;
  for (const item of checkpoints) {
    if (batch.prompt?.queue[0] === item.id) {
      const word = deck.byId.get(item.id);
      if (word) savePromptMeaning(progress, word, batch.prompt);
      batch.prompt = null;
    }
    item.stage = 'mastered';
    recordLearnedWord(snapshot, progress, item.id, now);
  }
  finishLearningBatch(snapshot, progress, batch, now);
  return true;
}

export function settleLearning(snapshot: StudySnapshot, progress: VocabularyProgress, item: LearningWord, word: VocabularyWord, now: number, deck?: VocabularyDeck) {
  const batch = progress.learning;
  const prompt = batch?.prompt;
  if (!snapshot.plan?.reviews || !dailyAllowance(snapshot, 'normal', now) || !batch || !prompt?.feedback ||
      item.id !== word.id || item.id !== prompt.queue[0] || !batch.items.includes(item) || item.stage !== 'recall') return false;
  const feedback = prompt.feedback;
  const correct = feedback.manual ?? feedback.automatic;
  savePromptMeaning(progress, word, prompt);
  const mastered = finishRecall(batch, item, correct, now);
  if (!correct) markMistake(progress, word.id, now);
  if (mastered) {
    recordLearnedWord(snapshot, progress, item.id, now);
    finishLearningBatch(snapshot, progress, batch, now, deck);
  }
  return true;
}

export function pruneReviewRound(progress: VocabularyProgress, today: number) {
  const round = progress.review;
  if (!round || round.results.length === round.queue.length) return false;
  const pending = round.queue.slice(round.results.length);
  const due = dueIds(progress, today, pending);
  const valid = pending.filter((id) => due.has(id));
  if (valid.length === pending.length) return false;
  round.queue = [...round.queue.slice(0, round.results.length), ...valid];
  if (valid[0] !== pending[0]) {
    round.input = '';
    round.feedback = null;
    round.choices = null;
  }
  if (!round.queue.length) progress.review = null;
  return true;
}

export function startRound(progress: VocabularyProgress, kind: PracticeKind, deck: VocabularyDeck, id: string, restart = false, limit = ROUND_SIZE, today = NaN) {
  const size = Math.min(ROUND_SIZE, limit);
  if (!Number.isInteger(size) || size < 1) return null;
  if (kind === 'normal' && restart) progress.offset = 0;
  const queue = kind === 'normal'
    ? deck.eligible.slice(progress.offset, progress.offset + size).map((word) => word.id)
    : dueReviews(progress, today, size).map((item) => item.id);
  if (!queue.length) return null;
  const round = newPrompt(id, queue, progress.mode);
  progress[kind] = round;
  return round;
}

export function settleQuestion(progress: VocabularyProgress, kind: PracticeKind, roundId: string, index: number, now = Date.now()) {
  const round = progress[kind];
  if (!round || round.id !== roundId || round.results.length !== index || !round.feedback || index >= round.queue.length) return false;
  const id = round.queue[index];
  const correct = round.feedback.manual ?? round.feedback.automatic;
  round.results.push(correct);
  round.input = '';
  round.choices = null;
  round.feedback = null;
  if (kind === 'normal') progress.offset += 1;

  const mistakeIndex = progress.mistakes.findIndex((item) => item.id === id);
  if (!correct) markMistake(progress, id, now);
  else if (kind === 'review' && mistakeIndex >= 0) {
    progress.mistakes.splice(mistakeIndex, 1);
  }
  return true;
}

function markMistake(progress: VocabularyProgress, id: string, now: number) {
  const index = progress.mistakes.findIndex((item) => item.id === id);
  if (index < 0) progress.mistakes.push({ id, count: 1, lastAt: now });
  else progress.mistakes[index] = { id, count: progress.mistakes[index].count + 1, lastAt: now };
}
