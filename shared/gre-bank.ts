export const BANK_VERSION = '1.0.0';
export const BLANK_BANK_VERSION = '1.1.0';
export const QUESTION_TYPES = Object.freeze({
  single_choice: '单选', multiple_choice: '多选', sentence_equivalence: '句子等价',
  quantitative_comparison: '数量比较', text_completion: '多空填空',
});
export const COMPARISON_LABELS = Object.freeze({
  a_greater: 'Quantity A is greater', b_greater: 'Quantity B is greater',
  equal: 'The two quantities are equal', cannot_determine: 'The relationship cannot be determined',
});
export const BANK_LIMITS = Object.freeze({ entries: 1500, archive: 64 * 1024 ** 2, total: 128 * 1024 ** 2, asset: 12 * 1024 ** 2, manifest: 5 * 1024 ** 2 });
export const ASSET_TYPES = Object.freeze({ png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' });

export type Box = [x: number, y: number, width: number, height: number];
export const BANK_CATEGORIES = Object.freeze({ gre: 'GRE', 'ielts-reading': '雅思阅读', 'ielts-listening': '雅思听力' });
export type BankCategory = keyof typeof BANK_CATEGORIES;

export function bankCategory(value: unknown): BankCategory {
  return value === 'ielts-reading' || value === 'ielts-listening' ? value : 'gre';
}

export function supportsQuestion(category: BankCategory | undefined, type: string) {
  return bankCategory(category) === 'gre' || type === 'single_choice' || type === 'multiple_choice';
}

export type Subject = 'verbal' | 'quant';
export type QuestionType = keyof typeof QUESTION_TYPES;

export interface SourceLocation {
  document_id: string;
  page: number;
  box?: Box;
}

export interface SourceRegion extends SourceLocation {
  box: Box;
}

export interface BankDocument {
  id: string;
  filename: string;
  sha256: string;
  page_count: number;
}

export interface BankAsset {
  id: string;
  path: string;
  media_type: typeof ASSET_TYPES[keyof typeof ASSET_TYPES];
  source?: SourceLocation[];
}

export interface BankContent {
  asset_ids: string[];
  text?: string;
}

export interface BankMaterial {
  id: string;
  title: string;
  source: SourceLocation[];
  content: BankContent;
}

interface QuestionFields {
  id: string;
  number: string;
  group: string;
  section: Subject;
  options: { id: string; label: string; text?: string }[];
  answer: string[];
  selection: { min: number; max: number };
  material_ids: string[];
  source: SourceLocation[];
  prompt: BankContent;
  explanation?: BankContent;
  answer_evidence: { kind: 'answer_key' | 'manual_verified' | 'original'; source: SourceLocation[]; note?: string };
}

export type BankQuestion = QuestionFields & (
  { type: Exclude<QuestionType, 'text_completion'> } |
  { type: 'text_completion'; blanks: string[][] }
);

export interface GreBank {
  category?: BankCategory;
  schema_version: typeof BANK_VERSION | typeof BLANK_BANK_VERSION;
  bank_id: string;
  title: string;
  documents: BankDocument[];
  assets: BankAsset[];
  materials: BankMaterial[];
  questions: BankQuestion[];
}

const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const id = (value: unknown): value is string => typeof value === 'string' && /^[a-z\d][a-z\d_-]{0,95}$/i.test(value);

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function mapRecords(items: unknown, label: string, maximum: number = BANK_LIMITS.entries) {
  check(Array.isArray(items) && items.length <= maximum, `${label}列表无效或过大。`);
  const result = new Map<string, Record<string, unknown>>();
  const entries: unknown[] = items;
  for (const item of entries) {
    check(isRecord(item) && id(item.id) && !result.has(item.id), `${label} ID 缺失、无效或重复。`);
    result.set(item.id, item);
  }
  return result;
}

function references(items: unknown, map: ReadonlyMap<string, unknown>, label: string): asserts items is string[] {
  check(Array.isArray(items) && new Set(items).size === items.length &&
    items.every((key: unknown) => typeof key === 'string' && map.has(key)), `${label}包含无效或重复的引用。`);
}

export function validBox(box: unknown): box is Box {
  return Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) &&
    box[0] >= 0 && box[1] >= 0 && box[2] > 0 && box[3] > 0 &&
    box[0] + box[2] <= 1.000001 && box[1] + box[3] <= 1.000001;
}

export function validBlankGroups(groups: unknown, options: readonly string[]): groups is string[][] {
  if (!Array.isArray(groups) || ![2, 3].includes(groups.length) ||
      !groups.every((group) => Array.isArray(group) && group.length === 3)) return false;
  const ids: unknown[] = groups.flat();
  return ids.length === options.length && new Set(ids).size === ids.length && ids.every((id) => typeof id === 'string' && options.includes(id));
}

export function fillsEveryBlank(groups: readonly (readonly string[])[], selected: readonly string[]) {
  return selected.length === groups.length && groups.every((group) => group.filter((id) => selected.includes(id)).length === 1);
}

function assertBank(bank: unknown): asserts bank is GreBank {
  check(isRecord(bank) && (bank.schema_version === BANK_VERSION || bank.schema_version === BLANK_BANK_VERSION), '题包版本不受支持。');
  check(id(bank.bank_id) && text(bank.title, 200), '题库需要有效的 ID 和名称。');
  check(bank.category === undefined || bank.category === bankCategory(bank.category), '题库分类无效。');
  const documents = mapRecords(bank.documents, '文档', 80);
  const assets = mapRecords(bank.assets, '图片');
  const materials = mapRecords(bank.materials, '共享材料');
  const questions = mapRecords(bank.questions, '题目');
  check(questions.size > 0, '题包里没有可练习的题。');
  const names = new Set<string>();

  function validateSource(locations: unknown, label: string): asserts locations is SourceLocation[] {
    check(Array.isArray(locations) && locations.length <= 50, `${label}的来源无效。`);
    const entries: unknown[] = locations;
    for (const source of entries) {
      const document = isRecord(source) && typeof source.document_id === 'string' ? documents.get(source.document_id) : undefined;
      check(isRecord(source) && document && isInteger(document.page_count) && isInteger(source.page) && source.page >= 1 && source.page <= document.page_count &&
        (source.box === undefined || validBox(source.box)), `${label}的页码或裁切范围无效。`);
    }
  }
  function validateContent(content: unknown, label: string) {
    check(isRecord(content) && (content.text === undefined || text(content.text, 20_000)), `${label}的内容无效。`);
    references(content.asset_ids, assets, label);
    check(content.asset_ids.length || content.text, `${label}缺少可显示内容。`);
  }

  for (const document of documents.values()) {
    check(text(document.filename, 260) && !/[\\/]/.test(document.filename) && typeof document.sha256 === 'string' &&
      /^[a-f\d]{64}$/.test(document.sha256) && isInteger(document.page_count) && document.page_count > 0 && document.page_count <= 3000, '源文档信息无效。');
  }
  for (const asset of assets.values()) {
    const extension = typeof asset.path === 'string' ? asset.path.split('.').at(-1) : '';
    check((extension === 'png' || extension === 'jpg' || extension === 'webp') && asset.path === `assets/${asset.id}.${extension}` &&
      asset.media_type === ASSET_TYPES[extension] && !names.has(asset.path), '题包图片路径或格式无效。');
    if (asset.source !== undefined) validateSource(asset.source, '图片');
    names.add(asset.path);
  }
  for (const material of materials.values()) {
    check(text(material.title, 200), '共享材料缺少名称。');
    validateContent(material.content, '共享材料');
    validateSource(material.source, '共享材料');
  }
  const scopedNumbers = new Set();
  for (const question of questions.values()) {
    const label = `题目 ${question.id}`;
    check((question.section === 'verbal' || question.section === 'quant') &&
      typeof question.type === 'string' && Object.hasOwn(QUESTION_TYPES, question.type) &&
      text(question.group, 120) && text(question.number, 80), `${label}的题型、章节、科目或编号无效。`);
    check(supportsQuestion(bankCategory(bank.category), question.type), `${label}的题型不适用于雅思，请使用单选或多选。`);
    const sources = question.source;
    validateSource(sources, label);
    const sourceKey = JSON.stringify([sources[0]?.document_id, question.group, question.number]);
    check(!scopedNumbers.has(sourceKey), `章节「${question.group}」的题号 ${question.number} 重复。`);
    scopedNumbers.add(sourceKey);
    validateContent(question.prompt, label);
    if (question.explanation !== undefined) validateContent(question.explanation, `${label}解析`);
    references(question.material_ids, materials, `${label}的共享材料`);
    const evidence = question.answer_evidence;
    check(isRecord(evidence) && (evidence.kind === 'answer_key' || evidence.kind === 'manual_verified' || evidence.kind === 'original'), `${label}缺少已核验的答案依据。`);
    const evidenceSources = evidence.source;
    validateSource(evidenceSources, `${label}答案依据`);
    check(evidence.kind === 'answer_key' ? evidenceSources.length > 0 : text(evidence.note, 1500), `${label}的答案依据不完整。`);
    check(evidence.kind === 'original' || sources.length > 0, `${label}缺少原题页码。`);
    const options = mapRecords(question.options, `${label}选项`, 12);
    check(options.size >= 2 && [...options.values()].every((option) => text(option.label, 16) &&
      (option.text === undefined || text(option.text, 3000))) &&
      new Set([...options.values()].map((option) => option.label)).size === options.size, `${label}的选项无效。`);
    if (question.type === 'quantitative_comparison') {
      check(question.section === 'quant' && options.size === 4 && Object.keys(COMPARISON_LABELS).every((key) => options.has(key)), `${label}的数量比较选项不完整。`);
    }
    const selection = question.selection;
    check(isRecord(selection) && isInteger(selection.min) && isInteger(selection.max) &&
      selection.min >= 1 && selection.max >= selection.min && selection.max <= options.size, `${label}的选择数量无效。`);
    if (question.type === 'single_choice' || question.type === 'quantitative_comparison') check(selection.min === 1 && selection.max === 1, `${label}要求选择一个答案。`);
    if (question.type === 'sentence_equivalence') check(question.section === 'verbal' && selection.min === 2 && selection.max === 2, `${label}要求选择两个答案。`);
    references(question.answer, options, `${label}答案`);
    if (question.type === 'text_completion') {
      check(bank.schema_version === BLANK_BANK_VERSION && question.section === 'verbal' &&
        validBlankGroups(question.blanks, [...options.keys()]), `${label}的填空分组无效。`);
      check(selection.min === question.blanks.length && selection.max === question.blanks.length &&
        fillsEveryBlank(question.blanks, question.answer), `${label}每空须有一个答案。`);
    }
    check(question.answer.length >= selection.min && question.answer.length <= selection.max, `${label}的答案数量不在允许范围内。`);
  }
}

export function validateBank(bank: unknown): GreBank {
  assertBank(bank);
  return bank;
}

export function gradeQuestion(question: BankQuestion, selection: readonly string[]) {
  const { min, max } = question.selection;
  const options = new Set(question.options.map((option) => option.id));
  if (question.type === 'text_completion' && (!Array.isArray(selection) || !fillsEveryBlank(question.blanks, selection))) {
    throw new Error('请为每个空各选一个答案。');
  }
  if (!Array.isArray(selection) || selection.length < min || selection.length > max ||
      new Set(selection).size !== selection.length || selection.some((answer) => !options.has(answer))) {
    throw new Error(min === max ? `请选择 ${min} 个选项。` : `请选择 ${min} 到 ${max} 个选项。`);
  }
  return selection.length === question.answer.length && selection.every((answer) => question.answer.includes(answer));
}
import { isInteger, isRecord } from './validation.ts';
