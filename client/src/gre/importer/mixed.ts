import { parseAnswerTable, splitAnswerKey, textRows } from './extract.ts';
import { fillsEveryBlank } from '../../../../shared/gre-bank.ts';

import type { Box, Subject } from '../../../../shared/gre-bank.ts';
import type { DraftQuestionType } from '../types.ts';
import type { PdfText, TextRow } from './extract.ts';

type RowKind = ['topic' | 'set', string] | ['passage', number, number] |
  ['answers' | 'explanations' | 'instructions' | 'body'];
type BoundedRow = TextRow & { left: number; rightLimit: number };
type AnswerEntry = [number: string, labels: string[]];

interface ExtractedRegion {
  page: number;
  box: Box;
}

interface ExtractedAnswer extends ExtractedRegion {
  labels: string[];
}

interface ExtractedQuestion extends ExtractedRegion {
  group: string;
  number: string;
  type: DraftQuestionType;
  labels: string[];
  blanks?: string[][] | null;
  materialKey?: string;
  section?: Subject;
  ungrouped: boolean;
}

interface PassageRange {
  key: string;
  first: number;
  last: number;
}

interface ExtractedMaterial extends ExtractedRegion, PassageRange {
  group: string;
}

const questionHeading = /^(?:question\s+)?(\d{1,3})\s*[.):、．](?:\s+\S|(?=[^\d\s]))/i;
const choiceRow = /^(?:\(([A-L])\)|([A-L])[.):]|([A-L])\s+)\s*\S/;
const answerChoices = /\bchoices?\s+([A-L])\s*:/gi;

function rowKind(text: string): RowKind {
  const topic = /^(?:question type\s+(\d+)\s*:\s*(reading comprehension|text completion|sentence equivalence)|mixed practice sets)$/i.exec(text);
  if (topic) return ['topic', topic[0].replace(/\s+/g, ' ')];
  const set = /^practice\s+set\s+(\d+)\s*(?::\s*(easy|medium|hard))?$/i.exec(text);
  if (set) return ['set', `Practice Set ${set[1]}`];
  if (/^(?:answer\s+keys?|answers|参考答案|答案)\s*[:：]?$/i.test(text)) return ['answers'];
  if (/^(?:answers?\s+and\s+explanations?|solutions|答案解析)\s*[:：]?$/i.test(text)) return ['explanations'];
  const passage = /^questions?\s+(\d+)(?:\s+(?:to|through|and)\s+(\d+))?\s+(?:is|are)\s+based on\b/i.exec(text);
  if (passage) return ['passage', Number(passage[1]), Number(passage[2] ?? passage[1])];
  if (/^(?:for each of questions?\s+\d|for the following questions?\b|select the sentence\b|for each question, indicate)/i.test(text)) {
    return ['instructions'];
  }
  return ['body'];
}

function rectangle(rows: BoundedRow[], margin?: number): Box {
  const top = Math.max(0, rows[0].y - (margin ?? 0.008));
  const bottom = Math.min(0.99, Math.max(...rows.map((row) => row.bottom)) + (margin ?? 0.007));
  const left = Math.max(rows[0].left, Math.min(...rows.map((row) => row.x)) - 0.012);
  const rightEdge = Math.max(...rows.map((row) => row.right));
  const right = Math.min(rows[0].rightLimit, rightEdge - left > 0.08 ? rightEdge + 0.018 : rows[0].rightLimit);
  return [left, top, right - left, bottom - top];
}

function optionLabels(rows: BoundedRow[], left: number) {
  const labels: string[] = [];
  let optionLeft: number | undefined;
  for (const row of rows) {
    if (row.x < left - 0.012 || (row.x < left + 0.012 && !/^(?:\([A-L]\)|[A-L][.):])/.test(row.text))) continue;
    const match = choiceRow.exec(row.text);
    const firstPart = row.parts[0].text;
    const label = match?.[1] ?? match?.[2] ?? match?.[3] ?? (/^[A-L]$/.test(firstPart) ? firstPart : undefined);
    if (!label || label !== String.fromCharCode(65 + labels.length)) continue;
    if (optionLeft !== undefined && Math.abs(optionLeft - row.x) > 0.020) continue;
    optionLeft ??= row.x;
    labels.push(label);
  }
  return labels;
}

// A multi-blank table has a heading for each blank and three vertically aligned choices.
function blankColumns(rows: BoundedRow[]): string[][] | null {
  const header = rows.findIndex(({ text }) => /^blank\(i\)blank\(ii\)(blank\(iii\))?$/i.test(text.replace(/\s/g, '')));
  if (header < 0) return null;
  const count = /iii/i.test(rows[header].text) ? 3 : 2;
  const groups = Array.from({ length: count }, (): string[] => []);
  let positions: number[] | undefined;
  for (const row of rows.slice(header + 1)) {
    const depth = groups[0].length;
    const labels = groups.map((_, column) => String.fromCharCode(65 + 3 * column + depth));
    const starts = labels.map((label, column) => row.parts.find((part) =>
      (part.text === label || part.text.startsWith(label + ' ') || part.text.startsWith(label + '. ')) &&
      (!positions || Math.abs(part.x - positions[column]) < 0.025)));
    if (!starts.every((part) => part !== undefined)) continue;
    if (starts.some((part, index) => index && part.x - starts[index - 1].x < 0.065)) return null;
    positions ??= starts.map((part) => part.x);
    groups.forEach((group, index) => group.push(labels[index]));
    if (depth === 2) return groups;
  }
  return null;
}

function answerEntry(text: string): AnswerEntry | null {
  const official = /^(\d{1,3})\s*[.)]\s+(?=choices?\b)/i.exec(text);
  if (official) return [official[1], [...text.matchAll(answerChoices)].map((match) => match[1].toUpperCase())];
  const { answers } = parseAnswerTable(text, '');
  if (!answers.size) return null;
  const [[key, labels]] = answers;
  const [group, number] = splitAnswerKey(key);
  return group ? null : [number, labels];
}

const keyOf = (group: string, number: string) => JSON.stringify([group, String(number)]);

function answerEntries(text: string): AnswerEntry[] {
  const packed = /(\d{1,3})\s*[.:)]\s*([A-L](?:\s*[,/]\s*[A-L])*)(?=\s|$)/gi;
  const matches = [...text.matchAll(packed)];
  if (matches.length > 1 && !text.replace(packed, '').trim()) {
    return matches.map((match) => [match[1], match[2].toUpperCase().split(/\s*[,/]\s*/)]);
  }
  const entry = answerEntry(text);
  return entry ? [entry] : [];
}

export async function scanMixedPdf(pages: AsyncIterable<{ page: number; items: readonly PdfText[] }> | Iterable<{ page: number; items: readonly PdfText[] }>, { columns = 1, defaultGroup = 'Set 1' } = {}) {
  const questions = new Map<string, ExtractedQuestion>();
  const materials = new Map<string, ExtractedMaterial>();
  const answers = new Map<string, ExtractedAnswer | null>();
  const questionConflicts = new Set<string>();
  const ignoredPages = [];
  const skipped = [];
  let topic = '';
  let set = '';
  let mode = '';
  let explanationSet = '';
  let passage: PassageRange | undefined;
  let oneOffType: { type: DraftQuestionType; page?: number; index?: number } | undefined;
  let setType: DraftQuestionType | undefined;
  let textPages = 0;
  const group = () => topic ? `${topic} · ${set}` : set || defaultGroup;
  const scopedKey = (number: string) => keyOf((set ? 'set:' : 'ungrouped:') + group(), number);

  for await (const { page, items } of pages) {
    const visible = items.filter(({ x, y }) => x >= 0 && x < 1 && y >= 0 && y < 0.94);
    if (visible.length) textPages += 1;
    const ranges = columns === 2 ? [[0, 0.5], [0.5, 1]] : [[0, 1]];
    const rows = ranges.flatMap(([left, right]) => textRows(visible.filter((part) => part.x >= left && part.x < right))
      .map((row) => ({ ...row, left, rightLimit: right })))
      .filter(({ x, y, right, text }) => !(y > 0.88 && right - x < 0.05 && /^\d{1,6}$/.test(text.trim())));
    const kinds = rows.map(({ text }) => rowKind(text.trim()));
    let pendingAnswer: { key: string; labels: string[]; rows: BoundedRow[] } | undefined;
    let hasRegion = false;
    const finishAnswer = () => {
      if (!pendingAnswer) return;
      const { key, labels } = pendingAnswer;
      if (answers.has(key) || labels.length !== new Set(labels).size || !labels.length) answers.set(key, null);
      else {
        const box = rectangle(pendingAnswer.rows, 0.0015);
        const firstRow = pendingAnswer.rows[0];
        box[1] += Math.min((firstRow.bottom - firstRow.y) * 0.16, 0.99 - box[1] - box[3]);
        answers.set(key, { labels, page, box });
      }
      pendingAnswer = undefined;
    };

    for (let i = 0; i < rows.length; i += 1) {
      const { x, text } = rows[i];
      const [kind, first, last] = kinds[i];
      if (kind === 'topic') {
        if (topic.toLowerCase() !== first.toLowerCase()) {
          finishAnswer();
          topic = first;
          set = mode = explanationSet = '';
          passage = setType = oneOffType = undefined;
        }
        continue;
      }
      if (kind === 'answers' || kind === 'explanations') {
        finishAnswer();
        mode = kind;
        set = explanationSet = '';
        passage = setType = oneOffType = undefined;
        hasRegion = true;
        continue;
      }
      if (kind === 'set') {
        finishAnswer();
        if (set !== first) passage = setType = oneOffType = undefined;
        set = first;
        mode ||= 'questions';
        if (mode === 'explanations') explanationSet ||= set;
        hasRegion = true;
        continue;
      }
      if (kind === 'instructions' && /^for each question, indicate the best answer/i.test(text) &&
          mode === 'explanations' && set && set !== explanationSet && /^mixed practice sets$/i.test(topic)) {
        mode = 'questions';
      }
      if (mode === 'explanations') { hasRegion = true; continue; }
      if (!set && topic) continue;
      if (mode === 'answers') {
        hasRegion = true;
        const entries = answerEntries(text);
        if (entries.length) {
          for (const [number, labels] of entries) {
            finishAnswer();
            pendingAnswer = { key: scopedKey(number), labels, rows: [rows[i]] };
          }
        } else if (pendingAnswer && /^(?:and\s+)?choice\s+[A-L]\s*:/i.test(text)) {
          pendingAnswer.labels.push(...[...text.matchAll(answerChoices)].map((match) => match[1].toUpperCase()));
          pendingAnswer.rows.push(rows[i]);
        }
        continue;
      }
      if (kind === 'instructions') {
        const instructions = rows.slice(i, i + 2).filter((row, offset) => !offset ||
          kinds[i + offset][0] === 'body' && !questionHeading.test(row.text)).map((row) => row.text).join(' ');
        if (/^for the following question\b/i.test(text)) {
          if (/select all\s+that apply/i.test(instructions)) oneOffType = { type: 'multiple_choice', page, index: i };
          if (/select the sentence/i.test(instructions)) oneOffType = { type: 'unsupported', page, index: i };
        } else if (/^select the sentence/i.test(text)) oneOffType = { type: 'unsupported', page, index: i };
        else if (/select the two answer choices/i.test(instructions)) setType = 'sentence_equivalence';
        else if (/select one entry for each blank/i.test(instructions)) setType = 'text_completion';
        else if (/select one answer choice/i.test(instructions)) setType = 'single_choice';
        continue;
      }
      const nearMargin = (row: BoundedRow) => row.x < row.left + (row.rightLimit - row.left) * 0.55;
      const opener = kind === 'body' && nearMargin(rows[i]) && questionHeading.exec(text);
      if (!opener && kind !== 'passage') continue;

      let end = i + 1;
      while (end < rows.length && rows[end].left === rows[i].left && kinds[end][0] === 'body' &&
        !(nearMargin(rows[end]) && questionHeading.test(rows[end].text))) end += 1;
      const region = rows.slice(i, end);
      i = end - 1;
      hasRegion ||= !!set;
      if (kind === 'passage') {
        if (oneOffType?.page === page) oneOffType = { type: oneOffType.type };
        if (region.length < 2 || last < first) { passage = undefined; continue; }
        const key = JSON.stringify([group(), first, last]);
        passage = { key, first, last };
        if (!materials.has(key)) materials.set(key, { key, group: group(), first, last, page, box: rectangle(region) });
        continue;
      }
      let labels = optionLabels(region.slice(1), x);
      let blanks;
      let type = oneOffType?.type ?? setType ?? (/sentence equivalence/i.test(topic) ? 'sentence_equivalence' :
        /text completion/i.test(topic) ? 'text_completion' : 'single_choice');
      if (type === 'text_completion') {
        const multipleBlanks = region.some(({ text }) => /\bblank\s*\(\s*ii\s*\)|\(\s*ii\s*\)\s*blank\b/i.test(text));
        blanks = blankColumns(region);
        if (blanks) labels = blanks.flat();
        else type = labels.length === 5 && !multipleBlanks ? 'single_choice' : 'unsupported';
      }
      const prompt = oneOffType?.page === page ? rows.slice(oneOffType.index, end) : region;
      oneOffType = undefined;
      if (!opener) continue;
      const number = opener[1];
      if (labels.length < 2 && type !== 'unsupported') {
        if (set) skipped.push({ page, group: group(), number });
        continue;
      }
      const key = scopedKey(number);
      if (questions.has(key)) { questionConflicts.add(key); continue; }
      const materialKey = passage && Number(number) >= passage.first && Number(number) <= passage.last ? passage.key : undefined;
      questions.set(key, { group: group(), number, page, type, labels, blanks, materialKey,
        section: topic ? 'verbal' : undefined, ungrouped: !set, box: rectangle(prompt) });
    }
    finishAnswer();
    if (!hasRegion) ignoredPages.push(page);
  }

  for (const key of questionConflicts) questions.delete(key);
  const matchedQuestions = [...questions].map(([key, question]) => {
    const answer = answers.get(key);
    const count = answer?.labels.length ?? 0;
    const validCount = question.blanks ? fillsEveryBlank(question.blanks, answer?.labels ?? []) :
      question.type === 'multiple_choice' ? count > 0 : count === (question.type === 'sentence_equivalence' ? 2 : 1);
    return { ...question, answer: answer && validCount && question.type !== 'unsupported' &&
      answer.labels.every((label) => question.labels.includes(label)) ? answer : null };
  }).filter((question) => !question.ungrouped || question.answer);
  const usedMaterials = new Set(matchedQuestions.map(({ materialKey }) => materialKey));
  const foundPages = new Set(matchedQuestions.map((question) => question.page));
  return { questions: matchedQuestions, materials: [...materials.values()].filter(({ key }) => usedMaterials.has(key)),
    ignoredPages: ignoredPages.filter((p) => !foundPages.has(p)), skipped, duplicateQuestions: questionConflicts.size, textPages };
}
