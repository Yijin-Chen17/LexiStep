import { BANK_LIMITS, BANK_VERSION, BLANK_BANK_VERSION, COMPARISON_LABELS, QUESTION_TYPES, supportsQuestion, bankCategory, fillsEveryBlank, validBlankGroups, validBox, validateBank } from '../../../../shared/gre-bank.ts';

import type { BankContent, Box, GreBank, SourceLocation, SourceRegion, Subject } from '../../../../shared/gre-bank.ts';
import { errorMessage } from '../../../../shared/validation.ts';
import { randomGreId } from '../crypto.ts';
import { parseAnswerTable, splitAnswerKey } from '../importer/extract.ts';
import type { scanMixedPdf } from '../importer/mixed.ts';
import type { DraftMaterial, DraftQuestion, GreDraft } from '../types.ts';

interface NewQuestion {
  number: string;
  group: string;
  section: Subject;
  source: SourceRegion;
  labels?: string[];
}

export type AnswerSources = Map<string, { labels: string; page: SourceLocation } | null>;

export function applyAnswerTable(draft: GreDraft, text: string, group: string, sources: AnswerSources) {
  const { answers, issues } = parseAnswerTable(text, group);
  const questions = new Map<string, DraftQuestion | null>();
  for (const item of draft.questions) {
    const key = JSON.stringify([item.group, item.number]);
    questions.set(key, questions.has(key) ? null : item);
  }
  let applied = 0;
  let verified = 0;
  for (const [key, options] of answers) {
    const [chapter, number] = splitAnswerKey(key);
    const item = questions.get(key);
    if (!item) { issues.push(`${chapter} 第 ${number} 题无法唯一配对。`); continue; }
    if (item.verified) { verified++; continue; }
    if (options.some((option) => !item.labels.includes(option))) {
      issues.push(`${chapter} 第 ${number} 题有不存在的选项。`);
      continue;
    }
    const origin = sources.get(key);
    if (origin && origin.labels === options.join(',')) item.answerPage = origin.page;
    else if (item.answers.join(',') !== options.join(',')) item.answerPage = null;
    item.answers = options;
    applied++;
  }
  return { applied, verified, issues };
}

export function makeQuestion({ number, group, section, source, labels = [] }: NewQuestion): DraftQuestion {
  return { id: randomGreId(), number, group, section, type: 'single_choice', labels: labels.length >= 2 ? labels : ['A', 'B', 'C', 'D', 'E'],
    min: 1, max: 1, answers: [], answerPage: null, evidence: '', explanation: '', source: [source], materialIds: [], verified: false };
}

export function mergeMixedPdfDraft(draft: GreDraft, documentId: string, result: Awaited<ReturnType<typeof scanMixedPdf>>, defaultSection: Subject = 'verbal') {
  const key = (group: string, number: string) => JSON.stringify([group, number]);
  const known = new Map(draft.questions.filter((item) => item.source[0]?.document_id === documentId)
    .map((item) => [key(item.group, item.number), item]));
  const materials = new Map<string, DraftMaterial>();
  for (const item of draft.materials) {
    if (item.source[0]?.document_id === documentId && item.importKey) materials.set(item.importKey, item);
  }
  const needed = new Set(result.questions.filter((item) => !known.has(key(item.group, item.number))).map((item) => item.materialKey));
  const source = ({ page, box }: { page: number; box: Box }): SourceRegion => ({ document_id: documentId, page, box });
  for (const item of result.materials) {
    if (!needed.has(item.key) || materials.has(item.key)) continue;
    const suffix = item.first === item.last ? item.first : `${item.first}–${item.last}`;
    const material = { id: randomGreId(), title: `第 ${suffix} 题的阅读材料`, source: [source(item)], importKey: item.key };
    materials.set(item.key, material);
    draft.materials.push(material);
  }
  const added: DraftQuestion[] = [];
  let paired = 0;
  let updated = 0;
  for (const item of result.questions) {
    const existing = known.get(key(item.group, item.number));
    const question = existing ?? makeQuestion({ ...item, section: item.section ?? defaultSection, source: source(item) });
    // Upgrade an untouched legacy candidate only when its original detected box and labels agree.
    const upgrade = existing && item.blanks && existing.type === 'unsupported' && !existing.verified &&
      !existing.answers.length && !existing.evidence && !existing.answerPage && existing.source.length === 1 &&
      existing.source[0].page === item.page && existing.source[0].box.every((v, i) => Math.abs(v - item.box[i]) < 0.001) &&
      existing.labels.join() === item.blanks[0].join();
    if (item.blanks && supportsQuestion(draft.category, 'text_completion') && (!existing || upgrade)) {
      question.type = 'text_completion';
      question.section = 'verbal';
      question.blanks = item.blanks.map((group) => [...group]);
      question.labels = [...item.labels];
      if (upgrade) updated += 1;
    }
    if (!existing) {
      if (bankCategory(draft.category) !== 'gre') question.section = 'verbal';
      question.type = supportsQuestion(draft.category, item.type) ? item.type : 'unsupported';
      question.max = item.type === 'multiple_choice' ? item.labels.length : question.max;
      const material = item.materialKey ? materials.get(item.materialKey) : undefined;
      if (material) question.materialIds.push(material.id);
      draft.questions.push(question);
      added.push(question);
    }
    if (!question.verified && !question.answers.length && item.answer && question.type === item.type &&
        question.labels.join() === item.labels.join()) {
      question.answers = [...item.answer.labels];
      question.answerPage = source(item.answer);
      paired += 1;
    } else if (item.answer?.box && question.answerPage?.document_id === documentId &&
        question.answerPage.page === item.answer.page && !question.answerPage.box &&
        question.answers.join() === item.answer.labels.join()) {
      question.answerPage = source(item.answer);
      updated += 1;
    }
  }
  return { added, paired, updated };
}

export function draftQuestionIssues(draft: GreDraft, question: DraftQuestion) {
  const issues = [];
  if (!supportsQuestion(draft.category, question.type)) issues.push('雅思题库支持单选和多选');
  if (!question.number.trim() || !question.group.trim()) issues.push('请填写章节和原题号');
  if (draft.questions.filter((candidate) => candidate.group === question.group && candidate.number === question.number &&
    candidate.source[0]?.document_id === question.source[0]?.document_id).length !== 1) issues.push('同一章节的原题号重复');
  if (!question.source.length || !question.source.every((region) => validBox(region.box))) issues.push('题框缺失或范围无效');
  if (!Object.hasOwn(QUESTION_TYPES, question.type)) issues.push('此题型暂不支持判分');
  if (question.type === 'quantitative_comparison' && question.section !== 'quant') issues.push('数量比较题请选择 Quant');
  if (question.type === 'sentence_equivalence' && question.section !== 'verbal') issues.push('句子等价题请选择 Verbal');
  if (question.type === 'text_completion') {
    if (question.section !== 'verbal' || !validBlankGroups(question.blanks, question.labels)) issues.push('请按空分组，每空三个不同选项');
    else if (!fillsEveryBlank(question.blanks, question.answers)) issues.push('请为每个空填写一个正确选项');
  }
  if (question.labels.length < 2 || question.labels.length > 12 ||
      question.labels.length !== new Set(question.labels).size || question.labels.some((label) => !/^[A-L]$/.test(label))) issues.push('请填写 2–12 个不同的选项标签');
  if (question.type === 'quantitative_comparison' && question.labels.join() !== 'A,B,C,D') issues.push('数量比较使用 A、B、C、D 四个标签');
  const { min, max } = selectionFor(question);
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || min > max || max > question.labels.length) issues.push('选择数量无效');
  if (question.answers.length < min || question.answers.length > max ||
      question.answers.length !== new Set(question.answers).size || question.answers.some((answer) => !question.labels.includes(answer))) issues.push('请核对正确选项和数量');
  if (!question.answerPage && !question.evidence.trim()) issues.push('请记录答案所在页或依据');
  if (question.materialIds.some((id) => !draft.materials.some((material) => material.id === id && material.source.length &&
    material.source.every((region) => validBox(region.box))))) issues.push('共享材料缺失或题框无效');
  return issues;
}

function selectionFor(question: DraftQuestion) {
  if (question.type === 'multiple_choice') return { min: question.min ?? NaN, max: question.max ?? NaN };
  if (question.type === 'text_completion') return { min: question.blanks?.length ?? 0, max: question.blanks?.length ?? 0 };
  const count = question.type === 'sentence_equivalence' ? 2 : 1;
  return { min: count, max: count };
}

export async function publishDraft(draft: GreDraft, crop: (region: SourceRegion) => Promise<Blob>,
  { readyOnly, signal }: { readyOnly?: boolean; signal?: AbortSignal } = {}) {
  const excluded: { id: string; number: string; group: string; issues: string[] }[] = [];
  const ready = draft.questions.filter((question) => {
    const issues = draftQuestionIssues(draft, question);
    if (!question.verified) issues.push('待人工核对');
    if (issues.length) excluded.push({ id: question.id, number: question.number, group: question.group, issues });
    return issues.length === 0;
  });
  if (!ready.length) throw new Error('请至少核对一道可发布的题。');
  if (excluded.length && !readyOnly) throw new Error(`还有 ${excluded.length} 道题待处理。如需部分发布，请勾选「仅发布已核对的题」。`);
  const bank: GreBank = { schema_version: BANK_VERSION, bank_id: draft.id, title: draft.title, documents: draft.documents.map(({ role, ...document }) => document), assets: [], materials: [], questions: [] };
  if (draft.category) bank.category = draft.category;
  if (ready.some((q) => q.type === 'text_completion')) bank.schema_version = BLANK_BANK_VERSION;
  const assets = new Map<string, Blob>();
  const usedRegions = new Map<string, string>();
  let totalBytes = 0;
  async function contentFor(regions: readonly SourceRegion[]): Promise<BankContent> {
    const asset_ids: string[] = [];
    for (const region of regions) {
      signal?.throwIfAborted();
      const key = JSON.stringify(region);
      let id = usedRegions.get(key);
      if (!id) {
        let image;
        try { image = await crop(region); }
        catch (error) {
          signal?.throwIfAborted();
          const filename = draft.documents.find((doc) => doc.id === region.document_id)?.filename ?? region.document_id;
          throw new Error(`${filename} 第 ${region.page} 页裁切失败。${errorMessage(error)}`, { cause: error });
        }
        totalBytes += image.size;
        if (image.size > BANK_LIMITS.asset || totalBytes > BANK_LIMITS.archive - BANK_LIMITS.manifest || assets.size >= BANK_LIMITS.entries - 2) {
          throw new Error('图片总量超过题包限制，请减少页面或分批发布。');
        }
        id = `crop-${assets.size + 1}`;
        usedRegions.set(key, id);
        assets.set(id, image);
        bank.assets.push({ id, path: `assets/${id}.png`, media_type: 'image/png', source: [region] });
      }
      if (!asset_ids.includes(id)) asset_ids.push(id);
    }
    return { asset_ids };
  }
  const selected = new Set(ready.flatMap((item) => item.materialIds));
  for (const material of draft.materials.filter((item) => selected.has(item.id))) {
    bank.materials.push({ id: material.id, title: material.title, source: material.source, content: await contentFor(material.source) });
  }
  for (const item of ready) {
    const compare = item.type === 'quantitative_comparison';
    const optionIds = compare ? Object.keys(COMPARISON_LABELS) : item.labels;
    const options = item.labels.map((label, index) => ({ id: optionIds[index], label, ...(compare ? { text: Object.values(COMPARISON_LABELS)[index] } : {}) }));
    if (item.type === 'unsupported') throw new Error('此题型暂不支持判分。');
    const format = item.type === 'text_completion' ? { type: item.type, blanks: item.blanks ?? [] } : { type: item.type };
    bank.questions.push({ id: item.id, number: item.number, group: item.group, section: item.section, ...format, options,
      selection: selectionFor(item),
      answer: item.answers.map((label) => optionIds[item.labels.indexOf(label)]),
      prompt: await contentFor(item.source), source: item.source, material_ids: item.materialIds,
      ...(item.explanation.trim() ? { explanation: { asset_ids: [], text: item.explanation.trim() } } : {}),
      answer_evidence: { kind: item.answerPage ? 'answer_key' : 'manual_verified', source: item.answerPage ? [item.answerPage] : [],
        ...(item.evidence.trim() ? { note: item.evidence.trim() } : {}) },
    });
  }
  validateBank(bank);
  return { bank, assets, report: { ready: ready.length, excluded } };
}
