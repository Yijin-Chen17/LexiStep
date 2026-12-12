import type { BankQuestion, QuestionType } from '../../../../shared/gre-bank.ts';
import type { GreSession } from '../types.ts';

export const paceOptions = [45, 60, 90, 120];

export function paceTarget(value: number | undefined) {
  return value && paceOptions.includes(value) ? value : 0;
}

interface TypeStats {
  total: number;
  answered: number;
  correct: number;
  timed: number;
  durationMs: number;
  over: number;
}

export function practiceReport(session: GreSession, questions: ReadonlyMap<string, BankQuestion>) {
  const byType = new Map<QuestionType, TypeStats>();
  const wrong: string[] = [];
  const slow: string[] = [];
  const target = paceTarget(session.paceSeconds) * 1000;
  let answered = 0;
  for (const id of session.queue) {
    const question = questions.get(id);
    if (!question) continue;
    const stats = byType.get(question.type) ?? { total: 0, answered: 0, correct: 0, timed: 0, durationMs: 0, over: 0 };
    byType.set(question.type, stats);
    stats.total++;
    const answer = session.answers?.[id];
    if (!answer) continue;
    answered++;
    stats.answered++;
    if (answer.correct) stats.correct++;
    else wrong.push(id);
    const ms = answer.durationMs;
    if (ms === undefined || !Number.isFinite(ms) || ms < 0) continue;
    stats.timed++;
    stats.durationMs += ms;
    if (target && ms > target) {
      stats.over++;
      slow.push(id);
    }
  }
  return { byType, answered, correct: answered - wrong.length, wrong, slow };
}

// A report can include unanswered questions. Only explicit catch-up opens those for writing.
export function reviewNeighbors(session: GreSession, index: number) {
  let previous = -1;
  let next = -1;
  for (let i = 0; i < session.queue.length; i++) {
    if (!session.answers?.[session.queue[i]]) continue;
    if (i < index) previous = i;
    if (i > index) {
      next = i;
      break;
    }
  }
  return { previous, next };
}
