import { isFiniteNumber, isRecord, isSafeInteger } from '../../../shared/validation.ts';

export interface WordMemory {
  id: string;
  lastDay: number;
  dueDay: number;
  stability: number;
}

interface ReviewLoad {
  due: number;
  future: Map<number, number>;
}

function memoryRecords(progress: unknown): unknown[] {
  return isRecord(progress) && Array.isArray(progress.memory) ? progress.memory : [];
}

const DAY_MS = 86_400_000;
const TARGET_RECALL = 0.9;
const MAX_STABILITY = 365;
const MAX_RESCHEDULE_DAYS = 7;
export const PLANNING_DAYS = 3;

export function studyDay(date: string) {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

export function recallEstimate(memory: WordMemory, day: number) {
  return TARGET_RECALL ** (Math.max(0, day - memory.lastDay) / memory.stability);
}

export function isWordMemory(word: unknown): word is WordMemory {
  return isRecord(word) && typeof word.id === 'string' && word.id.length > 0 &&
    isSafeInteger(word.lastDay) && isSafeInteger(word.dueDay) && word.dueDay > word.lastDay &&
    isFiniteNumber(word.stability) && word.stability >= 0.5 && word.stability <= MAX_STABILITY;
}

function isDue(word: unknown, day: number): word is WordMemory {
  return isWordMemory(word) && word.dueDay <= day;
}

export function dueIds(progress: unknown, day: number, pending: readonly string[]) {
  const wanted = new Set(pending);
  const due = new Set<string>();
  for (const word of memoryRecords(progress)) {
    if (isDue(word, day) && wanted.has(word.id)) {
      due.add(word.id);
      if (due.size === wanted.size) break;
    }
  }
  return due;
}

interface RankedReview {
  word: WordMemory;
  recall: number;
}

function compareReviews(a: RankedReview, b: RankedReview) {
  return a.recall - b.recall || a.word.dueDay - b.word.dueDay || a.word.id.localeCompare(b.word.id);
}

export function dueReviews(progress: unknown, day: number, limit = Infinity): WordMemory[] {
  if (limit <= 0) return [];
  const ranked: RankedReview[] = [];
  // The dashboard needs only one candidate and practice takes at most one round.
  for (const word of memoryRecords(progress)) {
    if (!isDue(word, day)) continue;
    const candidate = { word, recall: recallEstimate(word, day) };
    if (limit === Infinity) {
      ranked.push(candidate);
      continue;
    }
    if (ranked.length === limit && compareReviews(candidate, ranked[limit - 1]) >= 0) continue;
    let position = ranked.length;
    while (position && compareReviews(candidate, ranked[position - 1]) < 0) position -= 1;
    ranked.splice(position, 0, candidate);
    if (ranked.length > limit) ranked.pop();
  }
  if (limit === Infinity) ranked.sort(compareReviews);
  return ranked.map(({ word }) => word);
}

export function reviewLoad(decks: Record<string, unknown>, today: number, excluded?: WordMemory | null): ReviewLoad {
  let due = 0;
  const future = new Map<number, number>();
  for (const progress of Object.values(decks)) {
    for (const record of memoryRecords(progress)) {
      if (record === excluded || !isWordMemory(record)) continue;
      if (record.dueDay <= today) due += 1;
      else future.set(record.dueDay, (future.get(record.dueDay) ?? 0) + 1);
    }
  }
  return { due, future };
}

export function reserveReviewDay(preferred: number, interval: number, limit: number, load: ReviewLoad, today: number, remainingToday: number) {
  if (!limit) return preferred;
  const flexibility = Math.min(MAX_RESCHEDULE_DAYS, Math.max(2, Math.floor(interval / 4)));
  const earliest = Math.max(today + 1, preferred - flexibility);
  const latest = preferred + flexibility;
  let carry = Math.max(0, load.due - remainingToday);
  let winner = preferred;
  let best = Infinity;
  for (let day = today + 1; day <= latest + MAX_RESCHEDULE_DAYS; day += 1) {
    if (day > latest && best < 100) break;
    const booked = (load.future.get(day) ?? 0) + carry;
    carry = Math.max(0, booked - limit);
    if (day < earliest) continue;
    if (day > latest) {
      if (booked < limit) return day;
      continue;
    }
    // Prefer an open day close to the memory target, with earlier reviews breaking ties.
    const score = (booked >= limit ? 100 + booked - limit : 0) + Math.abs(day - preferred);
    if (score < best) {
      winner = day;
      best = score;
    }
  }
  return winner;
}

export function nextMemory(id: string, previous: WordMemory | undefined, correct: boolean, today: number, limit: number, load: ReviewLoad, remainingToday: number): WordMemory {
  let stability;
  if (!correct) stability = previous ? Math.max(0.5, Math.min(1, previous.stability * 0.4)) : 0.75;
  else if (!previous) stability = 2;
  else if (today <= previous.lastDay) stability = Math.max(2, previous.stability);
  else {
    const growth = Math.min(2.4, 1.55 + 5 * (1 - recallEstimate(previous, today)));
    stability = Math.min(MAX_STABILITY, Math.max(2, previous.stability * growth));
  }
  const interval = Math.max(1, Math.round(stability));
  const dueDay = reserveReviewDay(today + interval, interval, limit, load, today, remainingToday);
  return { id, lastDay: today, stability, dueDay };
}
