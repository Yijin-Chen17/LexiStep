import { isCorrect, normalizeAnswer } from './vocabulary.ts';
import { dueReviews, nextMemory, PLANNING_DAYS, reviewLoad, studyDay } from './review.ts';

import { PLAN_DEFAULTS } from '../../../shared/study-snapshot.ts';

import type { AnswerMode, DailyStudy, PracticeKind, StudySnapshot } from '../../../shared/study-snapshot.ts';
import { isFiniteNumber, isInteger, isRecord, isSafeInteger } from '../../../shared/validation.ts';
import type { WordMemory } from './review.ts';
import type { VocabularyDeck, VocabularyWord, WordChoice } from './vocabulary.ts';

export type WordFeedback =
  { source: 'text'; automatic: boolean; manual: boolean | null; selected: null } |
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
}

const ROUND_SIZE = 20;

export function createProgress(): VocabularyProgress {
  return { mode: 'text', offset: 0, normal: null, review: null, mistakes: [], memory: [] };
}

export function dailyProgress(snapshot: StudySnapshot, now: Date | number = new Date()): DailyStudy {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: snapshot.plan?.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return snapshot.daily?.date === date ? snapshot.daily : { date, normal: 0, review: 0 };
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

export function settleDailyQuestion(snapshot: StudySnapshot, progress: VocabularyProgress, kind: PracticeKind, roundId: string, index: number, now = Date.now()) {
  if (!snapshot.plan) return false;
  const remaining = kind === 'normal' ? newWordAllowance(snapshot, now) : dailyAllowance(snapshot, kind, now);
  const daily = dailyProgress(snapshot, now);
  const today = studyDay(daily.date);
  const round = progress[kind];
  const id = round?.queue[index];
  if (kind === 'review' && !progress.memory?.some((record) => record.id === id && record.dueDay <= today)) return false;
  if (!round || id === undefined || !remaining || !settleQuestion(progress, kind, roundId, index, now)) return false;
  snapshot.daily = { ...daily, [kind]: daily[kind] + 1 };
  progress.memory ??= [];
  const memoryIndex = progress.memory.findIndex((record) => record.id === id);
  const previous = progress.memory[memoryIndex];
  const load = reviewLoad(snapshot.decks, today, previous);
  const record = nextMemory(id, previous, round.results[index], today, snapshot.plan.reviews,
    load, dailyAllowance(snapshot, 'review', now));
  if (previous) progress.memory[memoryIndex] = record;
  else progress.memory.push(record);
  return true;
}

function restoreRound(round: unknown, terms: ReadonlyMap<string, VocabularyWord>, defaultMode: AnswerMode): StudyRound | null {
  if (!isRecord(round) || typeof round.id !== 'string' || !Array.isArray(round.queue) || !round.queue.length ||
      round.queue.length > ROUND_SIZE || new Set(round.queue).size !== round.queue.length ||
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
    } else if (saved.source === 'choice' && choices && isInteger(saved.selected) && choices[saved.selected]) {
      feedback = { source: 'choice', automatic: choices[saved.selected].correct, manual: null, selected: saved.selected };
    } else if (saved.source === 'shown') {
      feedback = { source: 'shown', automatic: false, manual: null, selected: null };
    }
  }
  const mode = round.mode === 'text' || round.mode === 'choice' ? round.mode : defaultMode;
  return { id: round.id, queue: round.queue, results: round.results, input, choices, feedback, mode };
}

export function restoreProgress(saved: unknown, deck: VocabularyDeck): VocabularyProgress {
  if (!isRecord(saved)) return createProgress();
  const terms = new Map(deck.eligible.map((word) => [word.id, word]));
  const mistakes: unknown[] = Array.isArray(saved.mistakes) ? saved.mistakes : [];
  const entries = new Map<string, Mistake>();
  for (const item of mistakes) {
    if (isRecord(item) && typeof item.id === 'string' && terms.has(item.id) && isSafeInteger(item.count) && item.count > 0 && isFiniteNumber(item.lastAt)) {
      entries.set(item.id, { id: item.id, count: item.count, lastAt: item.lastAt });
    }
  }
  const mode = saved.mode === 'choice' ? 'choice' : 'text';
  const memory = new Map<string, WordMemory>();
  const savedMemory: unknown[] | null = Array.isArray(saved.memory) ? saved.memory : null;
  for (const item of savedMemory ?? []) {
    if (isRecord(item) && typeof item.id === 'string' && terms.has(item.id) && isSafeInteger(item.lastDay) &&
        isSafeInteger(item.dueDay) && item.dueDay > item.lastDay &&
        isFiniteNumber(item.stability) && item.stability >= 0.5 && item.stability <= 365) {
      const { id, lastDay, dueDay, stability } = item;
      memory.set(id, { id, lastDay, dueDay, stability });
    }
  }
  return {
    mode,
    offset: isInteger(saved.offset) ? Math.max(0, Math.min(saved.offset, terms.size)) : 0,
    normal: restoreRound(saved.normal, terms, mode),
    review: restoreRound(saved.review, terms, mode),
    mistakes: [...entries.values()],
    memory: savedMemory ? [...memory.values()] : null,
  };
}

export function pruneReviewRound(progress: VocabularyProgress, today: number) {
  const round = progress.review;
  if (!round || round.results.length === round.queue.length) return false;
  const due = new Set(dueReviews(progress, today).map((word) => word.id));
  const pending = round.queue.slice(round.results.length);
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
    : dueReviews(progress, today).slice(0, size).map((item) => item.id);
  if (!queue.length) return null;
  const round: StudyRound = { id, queue, results: [], input: '', choices: null, feedback: null, mode: progress.mode };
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
  if (!correct) {
    const count = mistakeIndex < 0 ? 1 : progress.mistakes[mistakeIndex].count + 1;
    const entry = { id, count, lastAt: now };
    if (mistakeIndex < 0) progress.mistakes.push(entry);
    else progress.mistakes[mistakeIndex] = entry;
  } else if (kind === 'review' && mistakeIndex >= 0) {
    progress.mistakes.splice(mistakeIndex, 1);
  }
  return true;
}
