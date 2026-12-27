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

// A question can refer to a passage and a chart. Follow all such links before
// applying filters so that a partial match never cuts a set in half.
export function materialGroups(questions: readonly BankQuestion[], eligible: readonly BankQuestion[], randomize: boolean) {
  const parents = questions.map((_, i) => i);
  function root(index: number) {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  }
  const owners = new Map<string, number>();
  questions.forEach((question, i) => {
    for (const id of question.material_ids) {
      const owner = owners.get(id);
      if (owner === undefined) owners.set(id, i);
      else parents[root(i)] = root(owner);
    }
  });
  const components = new Map<number, BankQuestion[]>();
  questions.forEach((question, i) => {
    const key = root(i);
    const group = components.get(key) ?? [];
    group.push(question);
    components.set(key, group);
  });
  const allowed = new Set(eligible.map((question) => question.id));
  const groups = [...components.values()].filter((group) => group.every((question) => allowed.has(question.id)));
  return randomize ? shuffle(groups) : groups;
}

// Fill the largest feasible number of slots. A greedy prefix can miss an
// exact fit, e.g. with groups of 4, 3 and 2 questions and a limit of 5.
export function fitGroups(groups: readonly BankQuestion[][], limit: number) {
  const total = groups.reduce((n, group) => n + group.length, 0);
  if (total <= limit) return groups.flat();
  const last = new Int32Array(limit + 1).fill(-1);
  last[0] = 0;
  for (let i = 0; i < groups.length && last[limit] < 0; i++) {
    const size = groups[i].length;
    for (let n = limit; n >= size; n--) {
      if (last[n] < 0 && last[n - size] >= 0) last[n] = i;
    }
  }
  let n = limit;
  while (last[n] < 0) n--;
  const selected: BankQuestion[][] = [];
  while (n > 0) {
    const group = groups[last[n]];
    selected.push(group);
    n -= group.length;
  }
  return selected.reverse().flat();
}

export function questionQueue(questions: readonly BankQuestion[], attempts: ReadonlyMap<string, GreAttempt>,
  mode: GreMode, params: URLSearchParams) {
  const matches = matchingQuestions(questions, attempts, mode, params);
  const start = params.get('start');
  const position = start ? matches.findIndex((question) => question.id === start) : 0;
  if (position < 0) return [];
  const eligible = matches.slice(position);
  if (params.get('grouped') === '1') {
    const groups = materialGroups(questions, eligible, params.get('shuffle') === '1');
    return fitGroups(groups, roundLimit(params, eligible.length)).map((item) => item.id);
  }
  const remaining = eligible.map((question) => question.id);
  const ordered = params.get('shuffle') === '1' ? shuffle(remaining) : remaining;
  return ordered.slice(0, roundLimit(params, ordered.length));
}
