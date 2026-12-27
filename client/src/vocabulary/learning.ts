import { PLAN_LIMITS } from '../../../shared/study-snapshot.ts';
import type { AnswerMode } from '../../../shared/study-snapshot.ts';
import { isRecord, isSafeInteger } from '../../../shared/validation.ts';
import type { StudyRound } from './study.ts';

export const LEARNING_BATCH_SIZE = 10;
const RECALL_GAP = { activities: 2, milliseconds: 15_000 };

export interface LearningWord {
  id: string;
  // Saved batches can still contain the former checkpoint stage.
  stage: 'intro' | 'recall' | 'checkpoint' | 'mastered';
  streak: number;
  dueStep: number;
  dueTime: number;
}

export interface LearningRange {
  start: number;
  end: number;
}

export interface LearningBatch {
  items: LearningWord[];
  step: number;
  target: number;
  mode: AnswerMode;
  prompt: StudyRound | null;
  range?: LearningRange;
  // First word not yet queued during an explicit restart, even between study days.
  repeatFrom?: number;
}

export function startLearning(ids: string[], target: number, mode: AnswerMode, range?: LearningRange): LearningBatch {
  return { items: ids.map((id) => ({ id, stage: 'intro', streak: 0, dueStep: 0, dueTime: 0 })),
    step: 0, target, mode, prompt: null, ...(range ? { range } : {}) };
}

export function addLearningWords(batch: LearningBatch, ids: string[]) {
  batch.items.push(...startLearning(ids, batch.target, batch.mode).items);
}

export function isLearningWord(value: unknown): value is LearningWord {
  return isRecord(value) && typeof value.id === 'string' &&
    (value.stage === 'intro' || value.stage === 'recall' || value.stage === 'checkpoint' || value.stage === 'mastered') &&
    isSafeInteger(value.streak) && value.streak >= 0 && value.streak <= PLAN_LIMITS.repetitions &&
    isSafeInteger(value.dueStep) && value.dueStep >= 0 && isSafeInteger(value.dueTime) && value.dueTime >= 0;
}

export function selectLearningWord(batch: LearningBatch, now: number) {
  const pending = batch.items.filter((item) => item.stage === 'intro' || item.stage === 'recall');
  const current = pending.find((item) => item.id === batch.prompt?.queue[0]);
  if (current) return current;
  const intro = pending.find((item) => item.stage === 'intro');
  if (intro) return intro;
  const due = pending.filter((item) => item.stage !== 'intro' && (batch.step >= item.dueStep || now >= item.dueTime));
  return due.sort((a, b) => a.dueStep - b.dueStep)[0];
}

function schedule(batch: LearningBatch, item: LearningWord, now: number) {
  item.dueStep = batch.step + RECALL_GAP.activities;
  item.dueTime = now + RECALL_GAP.milliseconds;
}

export function rememberWord(batch: LearningBatch, item: LearningWord, now: number) {
  if (item.stage !== 'intro') return;
  batch.step += 1;
  item.stage = 'recall';
  schedule(batch, item, now);
}

export function finishRecall(batch: LearningBatch, item: LearningWord, correct: boolean, now: number) {
  if (item.stage !== 'recall') return false;
  batch.step += 1;
  batch.prompt = null;
  item.streak = correct ? item.streak + 1 : 0;
  if (item.streak >= batch.target) {
    item.stage = 'mastered';
    return true;
  }
  schedule(batch, item, now);
  return false;
}
