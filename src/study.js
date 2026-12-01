import { isCorrect, normalizeAnswer } from './vocabulary.js';

export const BUILTIN_ID = 'gre';
export const STORAGE_KEY = 'lexistep.study.v1';
const ROUND_SIZE = 20;
export const PLAN_DEFAULTS = { newWords: 20, reviews: 30, mode: 'text' };
export const PLAN_LIMITS = { newWords: 200, reviews: 500 };

export function createProgress() {
  return { mode: 'text', offset: 0, normal: null, review: null, mistakes: [] };
}

export function createSnapshot() {
  return { version: 1, activeDeck: BUILTIN_ID, imports: {}, decks: {}, practiceKind: 'normal', plan: null, daily: null };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validatePlan(value) {
  if (!isRecord(value) || !Number.isInteger(value.newWords) || value.newWords < 1 || value.newWords > PLAN_LIMITS.newWords ||
      !Number.isInteger(value.reviews) || value.reviews < 0 || value.reviews > PLAN_LIMITS.reviews ||
      !['text', 'choice'].includes(value.mode) || typeof value.timeZone !== 'string') return null;
  try {
    const timeZone = new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).resolvedOptions().timeZone;
    return { newWords: value.newWords, reviews: value.reviews, mode: value.mode, timeZone };
  } catch {
    return null;
  }
}

export function dailyProgress(snapshot, now = new Date()) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: snapshot.plan?.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return snapshot.daily?.date === date ? snapshot.daily : { date, normal: 0, review: 0 };
}

export function dailyAllowance(snapshot, kind, now) {
  const goal = kind === 'normal' ? snapshot.plan.newWords : snapshot.plan.reviews;
  return Math.max(0, goal - dailyProgress(snapshot, now)[kind]);
}

export function settleDailyQuestion(snapshot, progress, kind, roundId, index, now = Date.now()) {
  if (!snapshot.plan || !dailyAllowance(snapshot, kind, now) || !settleQuestion(progress, kind, roundId, index, now)) return false;
  const daily = dailyProgress(snapshot, now);
  snapshot.daily = { ...daily, [kind]: daily[kind] + 1 };
  return true;
}

export function parseSnapshot(raw) {
  if (raw === null) return createSnapshot();
  const snapshot = JSON.parse(raw);
  if (!isRecord(snapshot) || snapshot.version !== 1 || !isRecord(snapshot.imports) || !isRecord(snapshot.decks)) {
    throw new Error('保存的进度格式有误');
  }
  const imports = Object.fromEntries(Object.entries(snapshot.imports).filter(([id, item]) => (
    /^csv-[\da-f]{64}$/.test(id) && isRecord(item) && typeof item.name === 'string' && typeof item.csv === 'string'
  )));
  const decks = Object.fromEntries(Object.entries(snapshot.decks).filter(([id]) => id === BUILTIN_ID || Object.hasOwn(imports, id)));
  const plan = validatePlan(snapshot.plan);
  const day = snapshot.daily;
  const daily = plan && isRecord(day) && typeof day.date === 'string' && day.date.length <= 24 &&
    Number.isSafeInteger(day.normal) && day.normal >= 0 && Number.isSafeInteger(day.review) && day.review >= 0
    ? { date: day.date, normal: day.normal, review: day.review } : null;
  return {
    version: 1,
    activeDeck: Object.hasOwn(imports, snapshot.activeDeck) ? snapshot.activeDeck : BUILTIN_ID,
    practiceKind: snapshot.practiceKind === 'review' ? 'review' : 'normal',
    imports,
    decks,
    plan,
    daily,
  };
}

function restoreRound(round, terms, defaultMode) {
  if (!isRecord(round) || typeof round.id !== 'string' || !Array.isArray(round.queue) || !round.queue.length ||
      round.queue.length > ROUND_SIZE || new Set(round.queue).size !== round.queue.length ||
      !round.queue.every((id) => terms.has(id)) || !Array.isArray(round.results) ||
      round.results.length > round.queue.length || !round.results.every((result) => typeof result === 'boolean')) return null;
  const word = terms.get(round.queue[round.results.length]);
  const hasOptions = Array.isArray(round.choices) && round.choices.length >= 2 && round.choices.length <= 4 &&
    round.choices.every((choice) => isRecord(choice) && typeof choice.label === 'string' && word &&
      typeof choice.correct === 'boolean' && choice.correct === isCorrect(choice.label, word)) &&
    round.choices.filter((choice) => choice.correct).length === 1 &&
    new Set(round.choices.map((choice) => normalizeAnswer(choice.label))).size === round.choices.length;
  const choices = hasOptions || (Array.isArray(round.choices) && !round.choices.length) ? round.choices : null;
  const saved = round.feedback;
  let feedback = null;
  const input = typeof round.input === 'string' ? round.input : '';
  if (word && isRecord(saved)) {
    if (saved.source === 'text' && normalizeAnswer(input)) {
      const manual = typeof saved.manual === 'boolean' ? saved.manual : null;
      feedback = { source: 'text', automatic: isCorrect(input, word), manual, selected: null };
    } else if (saved.source === 'choice' && choices && Number.isInteger(saved.selected) && choices[saved.selected]) {
      feedback = { source: 'choice', automatic: choices[saved.selected].correct, manual: null, selected: saved.selected };
    } else if (saved.source === 'shown') {
      feedback = { source: 'shown', automatic: false, manual: null, selected: null };
    }
  }
  const mode = round.mode === 'text' || round.mode === 'choice' ? round.mode : defaultMode;
  return { id: round.id, queue: round.queue, results: round.results, input, choices, feedback, mode };
}

export function restoreProgress(saved, deck) {
  if (!isRecord(saved)) return createProgress();
  const terms = new Map(deck.eligible.map((word) => [word.id, word]));
  const mistakes = Array.isArray(saved.mistakes) ? saved.mistakes : [];
  const entries = new Map();
  for (const item of mistakes) {
    if (isRecord(item) && terms.has(item.id) && Number.isSafeInteger(item.count) && item.count > 0 && Number.isFinite(item.lastAt)) {
      entries.set(item.id, { id: item.id, count: item.count, lastAt: item.lastAt });
    }
  }
  const mode = saved.mode === 'choice' ? 'choice' : 'text';
  return {
    mode,
    offset: Number.isInteger(saved.offset) ? Math.max(0, Math.min(saved.offset, terms.size)) : 0,
    normal: restoreRound(saved.normal, terms, mode),
    review: restoreRound(saved.review, terms, mode),
    mistakes: [...entries.values()],
  };
}

export function startRound(progress, kind, deck, id, restart = false, limit = ROUND_SIZE) {
  const size = Math.min(ROUND_SIZE, limit);
  if (!Number.isInteger(size) || size < 1) return null;
  if (kind === 'normal' && restart) progress.offset = 0;
  const queue = kind === 'normal'
    ? deck.eligible.slice(progress.offset, progress.offset + size).map((word) => word.id)
    : [...progress.mistakes].sort((first, second) => second.lastAt - first.lastAt)
      .slice(0, size).map((item) => item.id);
  if (!queue.length) return null;
  const round = { id, queue, results: [], input: '', choices: null, feedback: null, mode: progress.mode };
  progress[kind] = round;
  return round;
}

export function settleQuestion(progress, kind, roundId, index, now = Date.now()) {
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
