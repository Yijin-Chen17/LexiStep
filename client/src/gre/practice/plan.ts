import { BANK_LIMITS, type BankQuestion, type Subject } from '../../../../shared/gre-bank.ts';
import type { ExamSection, GreAttempt, GreExam, GreMode } from '../types.ts';
import { fitGroups, matchingQuestions, materialGroups } from './queue.ts';

export type ExamPlan = Pick<GreExam, 'kind' | 'sections' | 'shortened'>;

export const timedPresets = [
  { id: 'v1', subject: 'verbal', count: 12, minutes: 18, name: 'Verbal 1' },
  { id: 'q1', subject: 'quant', count: 12, minutes: 21, name: 'Quant 1' },
  { id: 'v2', subject: 'verbal', count: 15, minutes: 23, name: 'Verbal 2' },
  { id: 'q2', subject: 'quant', count: 15, minutes: 26, name: 'Quant 2' },
] as const;

export const issuePromptLimit = 1200;
export const maxMinutes = 24 * 60;

function integer(value: string | null, label: string, max: number) {
  if (!value || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
    throw new Error(`${label}请填写 1–${max} 的整数。`);
  }
  return Number(value);
}

// Reachable pairs of section sizes. Assign each material group to one section
// at most once. Filling the first section greedily can make the second impossible.
function allocatePair(groups: BankQuestion[][], subject: Subject, short: boolean) {
  const [first, second] = timedPresets.filter((preset) => preset.subject === subject);
  const a = first.count;
  const b = second.count;
  type Pair = [string[], string[]];
  const table = Array.from({ length: a + 1 }, () => Array<Pair | undefined>(b + 1));
  table[0][0] = [[], []];
  for (const group of groups) {
    if (!group.every((question) => question.section === subject)) continue;
    const ids = group.map((question) => question.id);
    const size = ids.length;
    for (let i = a; i >= 0; i--) {
      for (let j = b; j >= 0; j--) {
        const pair = table[i][j];
        if (!pair) continue;
        if (i + size <= a) table[i + size][j] ??= [pair[0].concat(ids), pair[1]];
        if (j + size <= b) table[i][j + size] ??= [pair[0], pair[1].concat(ids)];
      }
    }
    if (table[a][b]) break;
  }
  const name = subject === 'verbal' ? 'Verbal' : 'Quant';
  if (table[a][b]) return table[a][b];
  if (!short) throw new Error(`${name} 无法整组分成 ${a} 题和 ${b} 题两节。请补充题目、调整筛选或选择缩短版。`);
  // Keep both sections nonempty, maximizing coverage then matching the full ratio.
  let best: Pair | undefined;
  let bestScore = 0;
  for (let i = 1; i <= a; i++) {
    for (let j = 1; j <= b; j++) {
      const score = i + j - Math.abs(i / a - j / b);
      if (table[i][j] && score > bestScore) {
        bestScore = score;
        best = table[i][j];
      }
    }
  }
  if (!best) throw new Error(`缩短版的 ${name} 也需要至少两道能分到不同节的题。请调整筛选或补充独立题组。`);
  return best;
}

export function buildExamPlan(questions: readonly BankQuestion[], attempts: ReadonlyMap<string, GreAttempt>,
  mode: GreMode, params: URLSearchParams): ExamPlan {
  const kind = params.get('kind');
  const matches = matchingQuestions(questions, attempts, mode, params);
  const groups = materialGroups(questions, matches, params.get('shuffle') === '1');
  if (kind === 'timed') {
    const key = params.get('preset');
    const preset = timedPresets.find((entry) => entry.id === key);
    if (!preset && key !== 'custom') throw new Error('请选择限时训练的节次或自定义训练。');
    const count = preset?.count ?? integer(params.get('count'), '题数', BANK_LIMITS.entries);
    const minutes = preset?.minutes ?? integer(params.get('minutes'), '分钟数', maxMinutes);
    const subject = preset?.subject ?? (mode === 'verbal' || mode === 'quant' ? mode : 'mixed');
    const candidates = groups.filter((group) => subject === 'mixed' || group.every((question) => question.section === subject));
    const ids = fitGroups(candidates, count).map((question) => question.id);
    if (ids.length !== count) {
      throw new Error(`整组抽题无法凑齐 ${count} 题，在该上限内最多可选 ${ids.length} 题。请调整范围或自定义题数。`);
    }
    return { kind, shortened: false, sections: [{ subject, ids, seconds: minutes * 60 }] };
  }
  if (kind !== 'mock') throw new Error('请选择限时训练或完整模考。');
  if ((params.get('prompt')?.length ?? 0) > issuePromptLimit) throw new Error(`Issue 题目最多 ${issuePromptLimit} 字。`);
  const allowShort = params.get('short') === '1';
  const [v1, v2] = allocatePair(groups, 'verbal', allowShort);
  const [q1, q2] = allocatePair(groups, 'quant', allowShort);
  const parts = [v1, q1, v2, q2];
  const count = parts.reduce((sum, part) => sum + part.length, 0);
  const fullCount = timedPresets.reduce((sum, item) => sum + item.count, 0);
  const shortened = count < fullCount;
  const issueMinutes = Math.max(5, Math.round(30 * count / fullCount));
  const sections: ExamSection[] = [{ subject: 'issue', ids: [], seconds: issueMinutes * 60 }];
  timedPresets.forEach(({ subject, minutes, count }, index) => {
    const ids = parts[index];
    sections.push({ subject, ids, seconds: Math.round(minutes * ids.length / count) * 60 });
  });
  return { kind, sections, shortened };
}
