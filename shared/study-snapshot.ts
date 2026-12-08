import { isInteger, isRecord, isSafeInteger } from './validation.ts';

export type AnswerMode = 'text' | 'choice';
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
  quiz?: unknown;
}

export const BUILTIN_ID = 'gre';
export const STORAGE_KEY = 'lexistep.study.v1';
export const PLAN_DEFAULTS = { newWords: 20, reviews: 30, mode: 'text', repetitions: 2, unitSize: 50 } as const;
export const PLAN_LIMITS = { newWords: 200, reviews: 500, repetitions: 8, minUnitSize: 5, unitSize: 500 };

export function createSnapshot(): StudySnapshot {
  return { version: 1, learningVersion: 2, activeDeck: BUILTIN_ID, imports: {}, decks: {}, practiceKind: 'normal', plan: null, daily: null };
}

export function validatePlan(value: unknown): StudyPlan | null {
  if (!isRecord(value) || !isInteger(value.newWords) || value.newWords < 1 || value.newWords > PLAN_LIMITS.newWords ||
      !isInteger(value.reviews) || value.reviews < 0 || value.reviews > PLAN_LIMITS.reviews ||
      (value.mode !== 'text' && value.mode !== 'choice') || typeof value.timeZone !== 'string') return null;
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
  const daily = plan && isRecord(day) && typeof day.date === 'string' && day.date.length <= 24 &&
    isSafeInteger(day.normal) && day.normal >= 0 && isSafeInteger(day.review) && day.review >= 0
    ? { date: day.date, normal: day.normal, review: day.review } : null;
  const historyEntries = isRecord(snapshot.history)
    ? Object.entries(snapshot.history)
      .filter((entry): entry is [string, { normal: number; review: number }] =>
        /^\d{4}-\d{2}-\d{2}$/.test(entry[0]) && isRecord(entry[1]) &&
        isSafeInteger(entry[1].normal) && entry[1].normal >= 0 &&
        isSafeInteger(entry[1].review) && entry[1].review >= 0 &&
        (entry[1].normal > 0 || entry[1].review > 0))
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-366)
    : [];
  const history = historyEntries.length ? Object.fromEntries(historyEntries) : undefined;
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
    ...(isRecord(snapshot.quiz) ? { quiz: snapshot.quiz } : {}),
  };
}

