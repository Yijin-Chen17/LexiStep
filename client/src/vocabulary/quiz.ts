import { isCardMode, PLAN_LIMITS } from '../../../shared/study-snapshot.ts';
import type { StudySnapshot } from '../../../shared/study-snapshot.ts';
import { isRecord } from '../../../shared/validation.ts';
import { dailyProgress, newPrompt, restoreRound } from './study.ts';
import type { StudyRound } from './study.ts';
import type { VocabularyWord } from './vocabulary.ts';

export function openDailyQuiz(snapshot: StudySnapshot, terms: ReadonlyMap<string, VocabularyWord>, now = Date.now()) {
  if (!snapshot.plan || !terms.size) return null;
  const { date } = dailyProgress(snapshot, now);
  const saved = snapshot.quiz;
  const mode = isCardMode(snapshot.plan.mode) ? 'text' : snapshot.plan.mode;
  const restored = isRecord(saved) && saved.date === date
    ? restoreRound(saved.round, terms, mode, PLAN_LIMITS.newWords) : null;
  const round = restored ?? newPrompt(date, [], mode);
  const existing = new Set(round.queue);
  round.queue.push(...[...terms.keys()].filter((id) => !existing.has(id)));
  snapshot.quiz = { date, round };
  return round;
}

export function settleQuiz(round: StudyRound) {
  if (!round.feedback || round.results.length >= round.queue.length) return false;
  round.results.push(round.feedback.manual ?? round.feedback.automatic);
  round.input = '';
  round.feedback = null;
  round.choices = null;
  return true;
}
