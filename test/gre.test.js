import { practiceReport, reviewNeighbors } from '../client/src/gre/practice/report.ts';
import { questionQueue } from '../client/src/gre/practice/queue.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { gradeQuestion, validateBank } from '../shared/gre-bank.ts';
import { readBundle, writeBundle } from '../client/src/gre/bundle.ts';
import { draftQuestionIssues, makeQuestion, publishDraft } from '../client/src/gre/editor/draft.ts';
import { parseAnswerTable, suggestQuestionBoxes } from '../client/src/gre/importer/extract.ts';
import { sampleBank } from '../client/src/gre/sample.ts';
import { mergeAttempts, normalizeSession } from '../client/src/gre/storage.ts';
import { makeZip, readZip } from '../client/src/gre/zip.ts';
import { createStaticHandler } from '../server/static.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2QAAAAASUVORK5CYII=', 'base64');

test('validates all four GRE formats and grades with exact answer sets', () => {
  assert.equal(validateBank(sampleBank), sampleBank);
  const [single, comparison, equivalence, multiple] = sampleBank.questions;
  assert.equal(gradeQuestion(single, ['option-1']), true);
  assert.equal(gradeQuestion(single, ['option-0']), false);
  assert.equal(gradeQuestion(comparison, ['equal']), true);
  assert.equal(gradeQuestion(comparison, ['cannot_determine']), false);
  assert.equal(gradeQuestion(equivalence, ['option-3', 'option-1']), true);
  assert.equal(gradeQuestion(multiple, ['option-2', 'option-0']), true);
  assert.equal(gradeQuestion(multiple, ['option-0']), false);
  assert.throws(() => gradeQuestion(multiple, ['option-0', 'option-0']), /请选择/);
  assert.throws(() => gradeQuestion(equivalence, ['option-1']), /2 个/);

  const damaged = structuredClone(sampleBank);
  damaged.questions[0].material_ids = ['missing'];
  assert.throws(() => validateBank(damaged), /共享材料/);
  damaged.questions[0].material_ids = ['library'];
  damaged.questions[1].options[3].id = 'another';
  assert.throws(() => validateBank(damaged), /数量比较选项不完整/);
});

test('exports only verified PDF questions with stable IDs, shared crops and answer evidence', async () => {
  const region = (page, y) => ({ document_id: 'questions', page, box: [0.1, y, 0.75, 0.15] });
  const materialRegion = region(1, 0.1);
  const question = Object.assign(makeQuestion({ number: '7', group: 'Set 1', section: 'verbal', source: region(1, 0.75) }),
    { answers: ['B'], answerPage: { document_id: 'answers', page: 1 }, explanation: 'The original answer note.', materialIds: ['reading'], verified: true });
  question.source.push(region(2, 0.12));
  const multiple = Object.assign(makeQuestion({ number: '8', group: 'Set 1', section: 'verbal', source: question.source[1] }),
    { type: 'multiple_choice', min: 1, max: 3, answers: ['C', 'A'], evidence: 'Checked against the original key.', materialIds: ['reading'], verified: true });
  const pending = makeQuestion({ number: '7', group: 'Set 2', section: 'quant', source: region(2, 0.55) });
  const draft = {
    id: 'practice-bank', title: 'PDF fixture',
    documents: [
      { id: 'questions', filename: 'questions.pdf', sha256: 'a'.repeat(64), page_count: 2, role: 'questions' },
      { id: 'answers', filename: 'solutions.pdf', sha256: 'b'.repeat(64), page_count: 1, role: 'answers' },
    ],
    materials: [{ id: 'reading', title: 'Shared passage', source: [materialRegion] }], questions: [question, multiple, pending],
  };
  const seen = [];
  const crop = async (item) => { seen.push(item); return new Blob([png], { type: 'image/png' }); };
  await assert.rejects(publishDraft(draft, crop), /还有 1 道题/);
  assert.equal(seen.length, 0);
  const { bank, assets, report } = await publishDraft(draft, crop, { readyOnly: true });
  assert.equal(seen.length, 3);
  assert.deepEqual(seen, [materialRegion, ...question.source]);
  assert.deepEqual(bank.questions[0].source.map(({ page }) => page), [1, 2]);
  assert.deepEqual(bank.questions[0].answer_evidence.source, [question.answerPage]);
  assert.deepEqual(bank.questions[0].material_ids, bank.questions[1].material_ids);
  assert.equal(bank.questions[0].prompt.asset_ids[1], bank.questions[1].prompt.asset_ids[0]);
  assert.deepEqual(report.excluded.map(({ id }) => id), [pending.id]);
  const zip = await writeBundle(bank, assets, report);
  const result = await readBundle(zip);
  assert.deepEqual(result.bank, bank);
  assert.equal(result.assets.size, 3);
  assert.deepEqual(Buffer.from(await result.assets.get('crop-1').arrayBuffer()), png);
  assert.deepEqual(JSON.parse(new TextDecoder().decode((await readZip(zip)).get('report.json'))), report);
  await assert.rejects(writeBundle(bank, new Map()), /图片缺失/);

  question.source[0] = region(1, 0.65);
  assert.equal((await publishDraft(draft, crop, { readyOnly: true })).bank.questions[0].id, question.id);
  pending.group = 'Set 1';
  assert.ok(draftQuestionIssues(draft, question).includes('同一章节的原题号重复'));
  const aborted = AbortSignal.abort();
  await assert.rejects(publishDraft({ ...draft, questions: [question] }, crop, { signal: aborted }), { name: 'AbortError' });
});

test('reads answer tables by chapter and avoids ambiguous duplicates', () => {
  const { answers, issues } = parseAnswerTable('5:A,C\nSet 2 | 5:B\n6:D\n6:C\n7:A,A\ninvalid\n8: c / a', 'Set 1');
  assert.deepEqual([...answers.entries()].map(([key, values]) => [JSON.parse(key), values]), [
    [['Set 1', '5'], ['A', 'C']], [['Set 2', '5'], ['B']], [['Set 1', '8'], ['C', 'A']],
  ]);
  assert.equal(issues.length, 3);
});

test('suggests question boxes in reading order with independent columns', () => {
  const left = [
    { x: .06, y: .10, text: '1.' }, { x: .1, y: .101, text: 'First question' }, { x: .1, y: .14, text: '(A) First' },
    { x: .1, y: .16, text: '(B) Second' }, { x: .06, y: .25, text: '2. Second question' }, { x: .1, y: .30, text: 'B. Answer' },
  ];
  const right = [{ x: .56, y: .1, text: '3. Third question' }, { x: .6, y: .14, text: 'C. Answer' }];
  const boxes = suggestQuestionBoxes([...right, ...left].reverse(), 2);
  assert.deepEqual(boxes.map(({ number, labels }) => [number, labels]), [['1', ['A', 'B']], ['2', ['B']], ['3', ['C']]]);
  assert.ok(boxes[0].box[1] + boxes[0].box[3] < boxes[1].box[1]);
  assert.deepEqual(suggestQuestionBoxes([], 2), []);
});

test('round trips stored and conventional deflated ZIPs, rejecting corrupt paths and checksums', async () => {
  const zip = await writeBundle(sampleBank, new Map());
  assert.deepEqual((await readBundle(zip)).bank, sampleBank);
  const original = Buffer.from(await zip.arrayBuffer());
  const nameLength = original.readUInt16LE(26);
  const dataStart = 30 + nameLength;
  const centralStart = original.readUInt32LE(original.length - 6);
  const compressed = deflateRawSync(original.subarray(dataStart, centralStart));
  const local = Buffer.from(original.subarray(0, dataStart));
  const central = Buffer.from(original.subarray(centralStart));
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(dataStart + compressed.length, central.length - 6);
  assert.deepEqual((await readBundle(new Blob([local, compressed, central]))).bank, sampleBank);

  const damaged = Buffer.from(original);
  damaged[dataStart] ^= 1;
  await assert.rejects(readZip(new Blob([damaged])), /校验失败/);
  const unsafe = Buffer.from(original);
  unsafe.write('../a.json', 30);
  unsafe.write('../a.json', centralStart + 46);
  await assert.rejects(readZip(new Blob([unsafe])), /路径无效/);
  assert.throws(() => makeZip(new Map([['bank.json', new Uint8Array()], ['../bad.png', new Uint8Array()]])), /路径/);
});

test('static serving preserves the home and CSV without exposing backend source', async () => {
  const handler = await createStaticHandler();
  const serverOnly = await createStaticHandler({ apiOnly: true });
  async function request(route, serve = handler) {
    const response = {
      writeHead(status, headers) { this.status = status; this.headers = headers; return this; },
      end(body) { this.body = body?.toString(); },
    };
    await serve({ method: 'GET' }, response, route);
    return response;
  }
  const home = await request('/');
  assert.equal(home.status, 200);
  assert.match(home.body, /GRE 刷题/);
  assert.match(home.body, /src="[^"]+\.js"/);
  const words = await request('/gre-words1300.csv');
  assert.equal(words.status, 200);
  assert.match(words.body, /acclivity/);
  for (const route of ['/server/accounts.js', '/package.json', '/src/app/main.ts', '/shared/study-snapshot.ts',
    '/src/../../serve.js', '/vendor/pdfjs/package.json']) {
    assert.equal((await request(route)).status, 404);
  }
  assert.equal((await request('/', serverOnly)).status, 404);
});

test('normalizes legacy GRE sessions and merges synced attempts while preserving stars', () => {
  const legacy = normalizeSession({
    id: 's1',
    queue: ['q1', 'q2'],
    index: 1,
    selection: ['option-0'],
    results: [true],
    records: [{ questionId: 'q1', submitted: ['option-1'], correct: true }],
    feedback: null,
  });
  assert.equal(legacy.answers?.q1?.correct, true);
  assert.deepEqual(legacy.selections?.q2, ['option-0']);

  const merged = mergeAttempts(
    [{ questionId: 'q1', tries: 1, wrong: 1, lastCorrect: false, lastSelection: ['a'], lastAt: '2026-12-07T10:00:00Z', starred: true }],
    [
      { questionId: 'q1', tries: 2, wrong: 1, lastCorrect: true, lastSelection: ['b'], lastAt: '2026-12-08T10:00:00Z', lastDurationMs: 12000 },
      { questionId: 'q2', tries: 0, wrong: 0, lastCorrect: true, lastSelection: [], lastAt: '2026-12-08T11:00:00Z', starred: true },
    ],
  );
  assert.equal(merged.length, 2);
  const q1 = merged.find((item) => item.questionId === 'q1');
  assert.equal(q1?.tries, 2);
  assert.equal(q1?.lastCorrect, true);
  assert.equal(q1?.starred, true);
  assert.equal(q1?.lastDurationMs, 12000);
});

test('short GRE sessions filter before limiting and keep starred unanswered questions eligible', () => {
  const questions = Array.from({ length: 24 }, (_, i) => ({
    ...sampleBank.questions[i % 2], id: String(i), group: i < 20 ? 'First' : 'Second',
  }));
  const attempts = new Map([['0', { tries: 2, lastCorrect: false }], ['2', { tries: 0, starred: true }]]);
  const params = new URLSearchParams('group=First&untried=1&limit=5');
  assert.deepEqual(questionQueue(questions, attempts, 'verbal', params), ['2', '4', '6', '8', '10']);
  params.set('shuffle', '1');
  const sampled = questionQueue(questions, attempts, 'verbal', params);
  assert.equal(sampled.length, 5);
  assert.equal(new Set(sampled).size, 5);
  assert.ok(sampled.every((id) => Number(id) > 0 && Number(id) < 20 && Number(id) % 2 === 0));
  assert.deepEqual(questionQueue(questions, attempts, 'starred', params), ['2']);
  assert.deepEqual(questionQueue(questions, attempts, 'wrong', new URLSearchParams()), ['0']);
  assert.deepEqual(questionQueue(questions, attempts, 'wrong', params), []);
  assert.equal(questionQueue(questions, attempts, 'all', new URLSearchParams('limit=-1')).length, 24);
});

test('round reports keep skipped, incorrect, over-target and historical questions separate', () => {
  const questions = new Map(sampleBank.questions.map((q) => [q.id, q]));
  const [a, b, c, outside] = [...questions.keys()];
  questions.set('same-type', { ...questions.get(a), id: 'same-type' });
  const session = { queue: [a, b, c, 'same-type'], paceSeconds: 60, answers: {
    [a]: { correct: false, durationMs: 60000 }, [b]: { correct: true, durationMs: 61000 },
    'same-type': { correct: true }, [outside]: { correct: false, durationMs: 120000 },
  } };
  const report = practiceReport(session, questions);
  assert.deepEqual(report.wrong, [a]);
  assert.deepEqual(report.slow, [b]);
  assert.equal(report.correct, 2);
  assert.equal(report.answered, 3);
  assert.deepEqual(report.byType.get(questions.get(a).type), {
    total: 2, answered: 2, correct: 1, timed: 1, durationMs: 60000, over: 0,
  });
  assert.equal(report.byType.get(questions.get(c).type).answered, 0);
  assert.deepEqual(practiceReport({ ...session, paceSeconds: undefined }, questions).slow, []);
  assert.deepEqual(practiceReport({ ...session, paceSeconds: -2 }, questions).slow, []);
});

test('report review skips unanswered questions in both directions without reopening a completed session', () => {
  const session = { completed: true, queue: ['a', 'b', 'c', 'd', 'e'], index: 4,
    answers: { b: { correct: false }, d: { correct: true } } };
  const saved = structuredClone(session);
  assert.equal(reviewNeighbors(session, -1).next, 1);
  assert.deepEqual(reviewNeighbors(session, 1), { previous: -1, next: 3 });
  assert.deepEqual(reviewNeighbors(session, 3), { previous: 1, next: -1 });
  assert.deepEqual(session, saved);
  assert.equal(reviewNeighbors({ ...session, answers: {} }, -1).next, -1);
});
