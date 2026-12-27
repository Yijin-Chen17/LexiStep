import { isInteger, isRecord, isSafeInteger } from './validation.ts';

export type CardMode = 'card' | 'reverse' | 'listen';
export type AnswerMode = 'text' | 'choice' | CardMode;

export function isCardMode(value: unknown): value is CardMode {
  return value === 'card' || value === 'reverse' || value === 'listen';
}

export function isAnswerMode(value: unknown): value is AnswerMode {
  return value === 'text' || value === 'choice' || isCardMode(value);
}

export type PracticeKind = 'normal' | 'review';

export interface StudyPlan {
  newWords: number;
  reviews: number;
  mode: AnswerMode;
  timeZone: string;
  repetitions?: number;
  unitSize?: number;
}

export interface DailyStudy {
  date: string;
  normal: number;
  review: number;
}

export type StudyHistory = Record<string, { normal: number; review: number }>;

export interface GreCounts {
  answered: number;
  correct: number;
  durationMs: number;
}

export interface GreDailyStats extends GreCounts {
  date: string;
  banks: string[];
}

export interface DailyCheckin {
  date: string;
  checkedAt: string;
  vocab: { normal: number; review: number; quizTotal: number; quizCorrect: number; sampleTerms: string[] };
  gre: { answered: number; correct: number; durationMs: number; banks: string[] };
  modes: ('vocab' | 'gre' | 'speaking')[];
  speaking?: number;
  streak: number;
  badge: string;
}

export interface ImportedVocabulary {
  name: string;
  csv: string;
}

export interface StudySnapshot {
  version: 1;
  learningVersion?: 2;
  activeDeck: string;
  imports: Record<string, ImportedVocabulary>;
  // Legacy deck entries are restored against the corresponding vocabulary.
  decks: Record<string, unknown>;
  practiceKind: PracticeKind;
  plan: StudyPlan | null;
  daily: DailyStudy | null;
  history?: StudyHistory;
  greGoal?: number;
  greDaily?: GreDailyStats | null;
  greHistory?: Record<string, GreCounts>;
  speakingHistory?: Record<string, number>;
  checkins?: Record<string, DailyCheckin>;
  quiz?: unknown;
}

export const BUILTIN_ID = 'gre';
export const HISTORY_LIMIT = 366;
export const STORAGE_KEY = 'lexistep.study.v1';
export const PLAN_DEFAULTS = { newWords: 20, reviews: 30, mode: 'text', repetitions: 2, unitSize: 50, greGoal: 10 } as const;
export const PLAN_LIMITS = { newWords: 200, reviews: 500, repetitions: 8, minUnitSize: 5, unitSize: 500, greGoal: 200 };

export function createSnapshot(): StudySnapshot {
  return { version: 1, learningVersion: 2, activeDeck: BUILTIN_ID, imports: {}, decks: {}, practiceKind: 'normal', plan: null, daily: null };
}

export function validatePlan(value: unknown): StudyPlan | null {
  if (!isRecord(value) || !isInteger(value.newWords) || value.newWords < 1 || value.newWords > PLAN_LIMITS.newWords ||
      !isInteger(value.reviews) || value.reviews < 0 || value.reviews > PLAN_LIMITS.reviews ||
      !isAnswerMode(value.mode) || typeof value.timeZone !== 'string') return null;
  const repetitions = value.repetitions;
  if (repetitions !== undefined && (!isInteger(repetitions) || repetitions < 1 || repetitions > PLAN_LIMITS.repetitions)) return null;
  const unitSize = value.unitSize;
  if (unitSize !== undefined && (!isInteger(unitSize) || unitSize < PLAN_LIMITS.minUnitSize || unitSize > PLAN_LIMITS.unitSize)) return null;
  try {
    const timeZone = new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).resolvedOptions().timeZone;
    return { newWords: value.newWords, reviews: value.reviews, mode: value.mode, timeZone,
      ...(repetitions === undefined ? {} : { repetitions }),
      ...(unitSize === undefined ? {} : { unitSize }) };
  } catch {
    return null;
  }
}

function isStudyDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isGreCounts(value: unknown): value is GreCounts {
  return isRecord(value) && isSafeInteger(value.answered) && value.answered >= 0 &&
    isSafeInteger(value.correct) && value.correct >= 0 && value.correct <= value.answered &&
    isSafeInteger(value.durationMs) && value.durationMs >= 0;
}

export function greCounts({ answered, correct, durationMs }: GreCounts): GreCounts {
  return { answered, correct, durationMs };
}

export function parseSnapshot(raw: string | null): StudySnapshot {
  if (raw === null) return createSnapshot();
  const snapshot: unknown = JSON.parse(raw);
  if (!isRecord(snapshot) || snapshot.version !== 1 || !isRecord(snapshot.imports) || !isRecord(snapshot.decks)) {
    throw new Error('保存的进度格式有误');
  }
  const imports = Object.fromEntries(Object.entries(snapshot.imports).filter((entry): entry is [string, ImportedVocabulary] => {
    const [id, item] = entry;
    return /^csv-[\da-f]{64}$/.test(id) && isRecord(item) && typeof item.name === 'string' && typeof item.csv === 'string';
  }));
  const decks = Object.fromEntries(Object.entries(snapshot.decks)
    .filter(([id]) => id === BUILTIN_ID || Object.hasOwn(imports, id))
    .map(([id, entry]) => {
      if (snapshot.learningVersion === 2 || !isRecord(entry) || !isRecord(entry.learning) || entry.learning.target !== 3) return [id, entry];
      return [id, { ...entry, learning: { ...entry.learning, target: 2 } }];
    }));
  const plan = validatePlan(snapshot.plan);
  const day = snapshot.daily;
  const daily = plan && isRecord(day) && isStudyDate(day.date) &&
    isSafeInteger(day.normal) && day.normal >= 0 && isSafeInteger(day.review) && day.review >= 0
    ? { date: day.date, normal: day.normal, review: day.review } : null;
  const historyEntries = isRecord(snapshot.history)
    ? Object.entries(snapshot.history)
      .filter((entry): entry is [string, { normal: number; review: number }] =>
        isStudyDate(entry[0]) && isRecord(entry[1]) &&
        isSafeInteger(entry[1].normal) && entry[1].normal >= 0 &&
        isSafeInteger(entry[1].review) && entry[1].review >= 0 &&
        (entry[1].normal > 0 || entry[1].review > 0))
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-HISTORY_LIMIT)
    : [];
  const history = historyEntries.length ? Object.fromEntries(historyEntries) : undefined;
  const greGoal = isInteger(snapshot.greGoal) && snapshot.greGoal >= 1 && snapshot.greGoal <= PLAN_LIMITS.greGoal
    ? snapshot.greGoal : undefined;
  const gd = snapshot.greDaily;
  const greDaily = isRecord(gd) && isStudyDate(gd.date) && isGreCounts(gd) && Array.isArray(gd.banks)
    ? {
      date: gd.date,
      ...greCounts(gd),
      banks: gd.banks.filter((b): b is string => typeof b === 'string' && b.length <= 200).slice(0, 20),
    } : undefined;
  const greHistory = isRecord(snapshot.greHistory)
    ? Object.entries(snapshot.greHistory)
      .filter((entry): entry is [string, GreCounts] =>
        isStudyDate(entry[0]) && isGreCounts(entry[1]) && entry[1].answered > 0)
      .sort(([a], [b]) => a.localeCompare(b)).slice(-HISTORY_LIMIT)
      .map(([date, value]) => [date, greCounts(value)] as const)
    : [];
  const speakingHistory = isRecord(snapshot.speakingHistory)
    ? Object.entries(snapshot.speakingHistory)
      .filter((entry): entry is [string, number] => isStudyDate(entry[0]) && isSafeInteger(entry[1]) && entry[1] > 0)
      .sort(([a], [b]) => a.localeCompare(b)).slice(-HISTORY_LIMIT)
    : [];
  const checkinEntries = isRecord(snapshot.checkins)
    ? Object.entries(snapshot.checkins)
      .filter((entry): entry is [string, DailyCheckin] => {
        const [date, item] = entry;
        if (!isStudyDate(date) || !isRecord(item) || item.date !== date ||
            typeof item.checkedAt !== 'string' || item.checkedAt.length > 40 ||
            typeof item.badge !== 'string' || item.badge.length > 80 ||
            !isInteger(item.streak) || item.streak < 1 ||
            !Array.isArray(item.modes) || !item.modes.length ||
            !item.modes.every((m) => m === 'vocab' || m === 'gre' || m === 'speaking') ||
            (item.modes.includes('speaking') && (!isSafeInteger(item.speaking) || item.speaking < 1)) ||
            !isRecord(item.vocab) || !isRecord(item.gre)) return false;
        return isSafeInteger(item.vocab.normal) && item.vocab.normal >= 0 &&
          isSafeInteger(item.vocab.review) && item.vocab.review >= 0 &&
          isSafeInteger(item.vocab.quizTotal) && item.vocab.quizTotal >= 0 &&
          isSafeInteger(item.vocab.quizCorrect) && item.vocab.quizCorrect >= 0 && item.vocab.quizCorrect <= item.vocab.quizTotal &&
          Array.isArray(item.vocab.sampleTerms) &&
          isGreCounts(item.gre) &&
          Array.isArray(item.gre.banks);
      })
      .map(([date, item]): [string, DailyCheckin] => [date, {
        date,
        checkedAt: item.checkedAt,
        badge: item.badge,
        streak: item.streak,
        modes: [...new Set(item.modes)],
        ...(item.modes.includes('speaking') ? { speaking: item.speaking } : {}),
        vocab: {
          normal: item.vocab.normal,
          review: item.vocab.review,
          quizTotal: item.vocab.quizTotal,
          quizCorrect: item.vocab.quizCorrect,
          sampleTerms: item.vocab.sampleTerms.filter((t): t is string => typeof t === 'string' && t.length <= 160).slice(0, 8),
        },
        gre: {
          answered: item.gre.answered,
          correct: item.gre.correct,
          durationMs: item.gre.durationMs,
          banks: item.gre.banks.filter((b): b is string => typeof b === 'string' && b.length <= 200).slice(0, 20),
        },
      }])
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-HISTORY_LIMIT)
    : [];
  const checkins = checkinEntries.length ? Object.fromEntries(checkinEntries) : undefined;
  return {
    version: 1,
    learningVersion: 2,
    activeDeck: typeof snapshot.activeDeck === 'string' && Object.hasOwn(imports, snapshot.activeDeck) ? snapshot.activeDeck : BUILTIN_ID,
    practiceKind: snapshot.practiceKind === 'review' ? 'review' : 'normal',
    imports,
    decks,
    plan: snapshot.learningVersion !== 2 && plan?.repetitions === 3 ? { ...plan, repetitions: 2 } : plan,
    daily,
    ...(history ? { history } : {}),
    ...(greGoal !== undefined ? { greGoal } : {}),
    ...(greDaily !== undefined ? { greDaily } : {}),
    ...(greHistory.length ? { greHistory: Object.fromEntries(greHistory) } : {}),
    ...(speakingHistory.length ? { speakingHistory: Object.fromEntries(speakingHistory) } : {}),
    ...(checkins ? { checkins } : {}),
    ...(isRecord(snapshot.quiz) ? { quiz: snapshot.quiz } : {}),
  };
}

