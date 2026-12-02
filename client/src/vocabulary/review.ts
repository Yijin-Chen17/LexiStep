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

export function dueReviews(progress: unknown, day: number): WordMemory[] {
  return memoryRecords(progress).filter((word): word is WordMemory =>
    isRecord(word) && typeof word.id === 'string' && isSafeInteger(word.lastDay) && isSafeInteger(word.dueDay) &&
    word.dueDay <= day && isFiniteNumber(word.stability) && word.stability > 0).sort((first, second) =>
    recallEstimate(first, day) - recallEstimate(second, day) || first.dueDay - second.dueDay || first.id.localeCompare(second.id));
}

export function reviewLoad(decks: Record<string, unknown>, today: number, excluded?: WordMemory | null): ReviewLoad {
  let due = 0;
  const future = new Map<number, number>();
  for (const progress of Object.values(decks)) {
    for (const record of memoryRecords(progress)) {
      if (record === excluded || !isRecord(record) || !isSafeInteger(record.dueDay)) continue;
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
