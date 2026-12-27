import { isCardMode, PLAN_LIMITS } from '../../../shared/study-snapshot.ts';
import type { StudySnapshot } from '../../../shared/study-snapshot.ts';
import { isRecord } from '../../../shared/validation.ts';
import { dailyProgress, newPrompt, restoreRound } from './study.ts';
import type { StudyRound } from './study.ts';
import type { VocabularyWord } from './vocabulary.ts';

function restoreQuiz(saved: unknown, date: string, terms: ReadonlyMap<string, VocabularyWord>, mode: 'text' | 'choice') {
  if (!isRecord(saved) || saved.date !== date || !isRecord(saved.round)) return null;
  const { queue, results } = saved.round;
  const limit = Math.max(PLAN_LIMITS.newWords, terms.size);
  if (!Array.isArray(queue) || queue.length > limit || !Array.isArray(results) || results.length > queue.length) return null;
  // A removed deck can take both graded and pending words out of today's test.
  // Keep the grades aligned by original index and never move a draft to a different word.
  return restoreRound({
    ...saved.round, id: date,
    mode: isCardMode(saved.round.mode) ? mode : saved.round.mode,
    queue: queue.filter((id) => terms.has(id)),
    results: results.filter((_, i) => terms.has(queue[i])),
    ...(terms.has(queue[results.length]) ? {} : { input: '', feedback: null, choices: null }),
  }, terms, mode, limit);
}

export function dailyQuizRound(snapshot: StudySnapshot, terms: ReadonlyMap<string, VocabularyWord>, now = Date.now()) {
  if (!snapshot.plan || !terms.size) return null;
  const { date } = dailyProgress(snapshot, now);
  const mode = isCardMode(snapshot.plan.mode) ? 'text' : snapshot.plan.mode;
  const restored = restoreQuiz(snapshot.quiz, date, terms, mode);
  const round = restored ?? newPrompt(date, [], mode);
  const existing = new Set(round.queue);
  round.queue.push(...[...terms.keys()].filter((id) => !existing.has(id)));
  return round;
}

export function openDailyQuiz(snapshot: StudySnapshot, terms: ReadonlyMap<string, VocabularyWord>, now = Date.now()) {
  const round = dailyQuizRound(snapshot, terms, now);
  if (round) snapshot.quiz = { date: round.id, round };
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
