import { PLAN_LIMITS } from '../../../shared/study-snapshot.ts';
import type { AnswerMode } from '../../../shared/study-snapshot.ts';
import { isRecord, isSafeInteger } from '../../../shared/validation.ts';
import type { StudyRound } from './study.ts';

export const LEARNING_BATCH_SIZE = 10;
const RECALL_GAP = { activities: 2, milliseconds: 15_000 };
const CHECKPOINT_GAP = { activities: 4, milliseconds: 30_000 };

export interface LearningWord {
  id: string;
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
  const pending = batch.items.filter((item) => item.stage !== 'mastered');
  const current = pending.find((item) => item.id === batch.prompt?.queue[0]);
  if (current) return current;
  const intro = pending.find((item) => item.stage === 'intro');
  if (intro) return intro;
  const due = pending.filter((item) => item.stage !== 'intro' && (batch.step >= item.dueStep || now >= item.dueTime));
  // A delayed check takes priority once due. The oldest scheduled recall comes first within a stage.
  return due.sort((a, b) => Number(b.stage === 'checkpoint') - Number(a.stage === 'checkpoint') || a.dueStep - b.dueStep)[0];
}

function schedule(batch: LearningBatch, item: LearningWord, now: number) {
  const gap = item.stage === 'checkpoint' ? CHECKPOINT_GAP : RECALL_GAP;
  item.dueStep = batch.step + gap.activities;
  item.dueTime = now + gap.milliseconds;
}

export function rememberWord(batch: LearningBatch, item: LearningWord, now: number) {
  if (item.stage !== 'intro') return;
  batch.step += 1;
  item.stage = 'recall';
  schedule(batch, item, now);
}

export function finishRecall(batch: LearningBatch, item: LearningWord, correct: boolean, now: number) {
  if (item.stage !== 'recall' && item.stage !== 'checkpoint') return false;
  batch.step += 1;
  batch.prompt = null;
  if (correct && item.stage === 'checkpoint') {
    item.stage = 'mastered';
    return true;
  }
  item.streak = correct ? item.streak + 1 : 0;
  item.stage = item.streak >= batch.target ? 'checkpoint' : 'recall';
  schedule(batch, item, now);
  return false;
}
