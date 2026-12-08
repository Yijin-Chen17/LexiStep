import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { Jieba } from '@node-rs/jieba';
import { dict } from '@node-rs/jieba/dict.js';
import { readVocabulary } from '../../client/src/vocabulary/vocabulary.ts';
import { createGrader, parseCilin } from './grader.mjs';

const { values } = parseArgs({ options: {
  cilin: { type: 'string' },
  csv: { type: 'string' },
  cases: { type: 'string' },
  word: { type: 'string' },
  answer: { type: 'string' },
} });
if (!values.cilin) throw new Error('请用 --cilin 指定本地同义词词林扩展版 TXT 文件。');
if ((values.word === undefined) !== (values.answer === undefined)) throw new Error('--word 和 --answer 需要同时填写。');

function decodeCilin(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('gb18030', { fatal: true }).decode(buffer);
  }
}

function readCases(text, eligible) {
  const [header, ...rows] = text.trim().split(/\r?\n/);
  assert.equal(header, 'word\tanswer\texpected\tcategory');
  const seen = new Set();
  return rows.map((row, index) => {
    const [word, answer, expected, category, ...extra] = row.split('\t');
    assert.ok(eligible.has(word) && answer && ['accept', 'reject'].includes(expected) && category && !extra.length,
      `第 ${index + 2} 行无效，或 CSV 没有该词的释义。`);
    const key = JSON.stringify([word, answer]);
    assert.ok(!seen.has(key), `第 ${index + 2} 行重复。`);
    seen.add(key);
    return { word, answer, expected, category };
  });
}

const [csv, cilinFile] = await Promise.all([
  readFile(values.csv ?? new URL('../../client/public/gre-words1300.csv', import.meta.url), 'utf8'),
  readFile(values.cilin),
]);
const start = performance.now();
const words = readVocabulary(csv);
const cilin = parseCilin(decodeCilin(cilinFile));
const jieba = Jieba.withDict(dict);
const grade = createGrader(words, jieba, cilin);
const setupMs = performance.now() - start;

if (values.word !== undefined) {
  console.dir(grade(values.word, values.answer), { depth: null });
} else {
  const eligible = words.filter((word) => word.senses.length);
  const cases = readCases(await readFile(values.cases ?? new URL('./cases.tsv', import.meta.url), 'utf8'),
    new Set(eligible.map((word) => word.id)));
  const results = cases.map((sample) => ({ ...sample, ...grade(sample.word, sample.answer) }));
  const positives = results.filter((sample) => sample.expected === 'accept');
  const negatives = results.filter((sample) => sample.expected === 'reject');
  assert.ok(positives.length && negatives.length, '标注集必须包含正例和反例。');
  const strategies = [
    ['精确匹配', (item) => item.exact],
    ['宽松基线', (item) => item.loose],
    ['有规则过滤', (item) => item.decision === 'accept'],
  ];
  const pct = (value, total) => total ? (100 * value / total).toFixed(1) + '%' : '—';
  console.log(`标注集 ${cases.length} 条 / ${new Set(cases.map(({ word }) => word)).size} 个词。正例 ${positives.length}，反例 ${negatives.length}。`);
  console.table(strategies.map(([name, accept]) => {
    const tp = positives.filter(accept).length;
    const fp = negatives.filter(accept).length;
    return { 方案: name, 正确自动接受: tp, 错误自动接受: fp, 正例覆盖率: pct(tp, positives.length),
      反例误放率: pct(fp, negatives.length), 自动接受精确率: pct(tp, tp + fp), 需人工: results.length - tp - fp };
  }));
  console.table(results.filter((item) => item.decision === 'accept' && !item.exact || item.expected === 'reject' && item.loose).map((item) => ({
    单词: item.word, 输入: item.answer, 类别: item.category, 人工标注: item.expected, 宽松基线: item.loose ? '放行' : '转人工',
    规则版: item.decision === 'accept' ? '放行' : '转人工', 参考释义: item.candidates?.[0]?.meaning ?? '',
  })));

  let canonical = 0;
  for (const word of eligible) {
    for (const sense of word.senses) {
      assert.equal(grade(word.id, sense.meaning).decision, 'accept', `${word.term} ${sense.meaning}`);
      canonical += 1;
    }
  }
  const nonExact = results.filter((item) => !item.exact);
  const timed = nonExact.length ? nonExact : results;
  for (let pass = 0; pass < 20; pass += 1) for (const item of timed) grade(item.word, item.answer);
  const measurements = [];
  for (let pass = 0; pass < 100; pass += 1) {
    for (const item of timed) {
      const before = performance.now();
      grade(item.word, item.answer);
      measurements.push(performance.now() - before);
    }
  }
  measurements.sort((a, b) => a - b);
  const quantile = (p) => Number(measurements[Math.ceil(measurements.length * p) - 1].toFixed(5));
  console.log({
    canonicalAccepted: canonical, corpusWords: words.length, cilinEntries: cilin.size,
    cpu: cpus()[0]?.model, node: process.version, setupMs: Number(setupMs.toFixed(2)),
    timingPath: nonExact.length ? 'non-exact' : 'exact', timedCalls: measurements.length,
    p50Ms: quantile(0.5), p95Ms: quantile(0.95), p99Ms: quantile(0.99),
    rssMB: Number((process.memoryUsage.rss() / 1e6).toFixed(1)),
  });
}
