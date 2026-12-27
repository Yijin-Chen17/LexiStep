import type { BankQuestion } from '../../../../shared/gre-bank.ts';
import type { GreAttempt, GreMode } from '../types.ts';
import { shuffle } from '../../shuffle.ts';

export const roundSizes = [5, 10, 20];

export function questionSearchText(question: BankQuestion) {
  return `${question.number} ${question.group} ${question.prompt.text ?? ''}`.normalize('NFKC').toLowerCase();
}

export function matchingQuestions(questions: readonly BankQuestion[], attempts: ReadonlyMap<string, GreAttempt>,
  mode: GreMode, params: URLSearchParams, searchIndex?: readonly string[]) {
  const group = params.get('group');
  const term = params.get('q')?.trim().normalize('NFKC').toLowerCase();
  const untried = params.get('untried') === '1';
  const correct = params.get('correct') === '1';
  return questions.filter((question, index) => {
    if (group && question.group !== group) return false;
    if (term && !(searchIndex?.[index] ?? questionSearchText(question)).includes(term)) return false;
    const attempt = attempts.get(question.id);
    const tried = (attempt?.tries ?? 0) > 0;
    if (untried && tried) return false;
    if (correct && (!tried || !attempt?.lastCorrect)) return false;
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
  const start = params.get('start');
  const position = start ? ids.indexOf(start) : 0;
  if (position < 0) return [];
  const remaining = ids.slice(position);
  const ordered = params.get('shuffle') === '1' ? shuffle(remaining) : remaining;
  return ordered.slice(0, roundLimit(params, ordered.length));
}
