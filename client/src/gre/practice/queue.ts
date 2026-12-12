import type { BankQuestion } from '../../../../shared/gre-bank.ts';
import type { GreAttempt, GreMode } from '../types.ts';
import { shuffle } from '../../shuffle.ts';

export const roundSizes = [5, 10, 20];

export function matchingQuestions(questions: readonly BankQuestion[], attempts: ReadonlyMap<string, GreAttempt>,
  mode: GreMode, params: URLSearchParams) {
  const group = params.get('group');
  return questions.filter((question) => {
    const attempt = attempts.get(question.id);
    const tried = (attempt?.tries ?? 0) > 0;
    if (group && group !== 'all' && question.group !== group) return false;
    if (params.get('untried') === '1' && tried) return false;
    if (mode === 'wrong') return tried && !attempt?.lastCorrect;
    if (mode === 'starred') return !!attempt?.starred;
    return mode === 'all' || mode === question.section || mode === question.type;
  });
}

export function roundLimit(params: URLSearchParams, count: number) {
  const limit = Number(params.get('limit'));
  return roundSizes.includes(limit) ? Math.min(limit, count) : count;
}

export function questionQueue(questions: readonly BankQuestion[], attempts: ReadonlyMap<string, GreAttempt>,
  mode: GreMode, params: URLSearchParams) {
  const ids = matchingQuestions(questions, attempts, mode, params).map((question) => question.id);
  const ordered = params.get('shuffle') === '1' ? shuffle(ids) : ids;
  return ordered.slice(0, roundLimit(params, ids.length));
}
