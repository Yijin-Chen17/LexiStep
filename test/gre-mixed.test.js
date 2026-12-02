import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { sha256Hex } from '../client/src/gre/crypto.ts';
import { draftQuestionIssues, mergeMixedPdfDraft } from '../client/src/gre/editor/draft.ts';
import { scanMixedPdf } from '../client/src/gre/importer/mixed.ts';

function page(number, rows, chapter) {
  return { page: number, items: [
    ...(chapter ? [{ text: chapter, x: 0.65, y: 0.021, width: 0.3, height: 0.013 }] : []),
    ...rows.map((text, index) => ({ text: text.trim(), x: text.startsWith(' ') ? 0.29 : 0.25,
      y: 0.07 + index * 0.038, width: Math.min(text.length * 0.007, 0.60), height: 0.014 })),
  ] };
}

test('PDF import can fingerprint a file and create draft items on ordinary HTTP', async (t) => {
  const bytes = await readFile(new URL('../output/pdf/gre-mixed-sample.pdf', import.meta.url));
  const expected = createHash('sha256').update(bytes).digest('hex');
  assert.equal(await sha256Hex(bytes), expected);

  t.mock.getter(globalThis, 'crypto', () => ({ getRandomValues: webcrypto.getRandomValues.bind(webcrypto) }));
  assert.equal(await sha256Hex(bytes), expected);

  const result = await scanMixedPdf([page(1, ['PRACTICE SET 1', 'Questions 1 and 2 are based on this passage.',
    'A paragraph shared by two questions.', '1. First question', ' A First option', ' B Second option',
    '2. Second question', ' A First option', ' B Second option'], 'Question Type 1: Reading Comprehension')]);
  const draft = { questions: [], materials: [] };
  mergeMixedPdfDraft(draft, `pdf-${expected}`, result);
  assert.equal(draft.questions.length, 2);
  assert.equal(draft.materials.length, 1);
  const ids = [...draft.questions, ...draft.materials].map(({ id }) => id);
  assert.equal(new Set(ids).size, 3);
  for (const id of ids) assert.match(id, /^[a-f0-9]{32}$/);
  assert.deepEqual(draft.questions[0].materialIds, [draft.materials[0].id]);
});

test('same-file import uses chapter and set, retains shared material, and skips reprinted explanations', async () => {
  const reading = 'Question Type 1: Reading Comprehension';
  const equivalence = 'Question Type 3: Sentence Equivalence';
  const result = await scanMixedPdf([
    page(1, ['PRACTICE SET 1: Easy', 'Questions 1 and 2 are based on this passage.', 'A paragraph shared by two questions.',
      '1. First reading question', ' A A sentence', ' B Another sentence'], reading),
    page(2, ['For the following question, consider each choice and select all', 'that apply.',
      '2. Second reading question', ' A First option', ' B Second option', ' C Third option'], reading),
    page(3, ['ANSWER KEY', 'PRACTICE SET 1: Easy', '1. Choice B: Another sentence', '2. Choice C: Third option'], reading),
    page(4, ['PRACTICE SET 1: Easy', '1. Complete this sentence', ' A First option', ' B Second option', ' C Third option',
      'PRACTICE SET 2: Medium', '1. Complete the next sentence', ' A First option', ' B Second option', ' C Third option'], equivalence),
    page(5, ['ANSWER KEY', 'PRACTICE SET 1: Easy', '1. Choice A: First option; AND',
      ' AND Choice C: Third option', 'PRACTICE SET 2: Medium', '1. Choice B: Second option; AND Choice C: Third option'], equivalence),
    page(6, ['Answers and Explanations', 'PRACTICE SET 1: Easy', '1. Complete this sentence', ' A First option',
      ' B Second option', ' C Third option', 'Explanation', 'The original solution goes here.'], equivalence),
    page(7, []),
  ]);

  assert.deepEqual(result.questions.map(({ number, type, answer }) => [number, type, answer.page, answer.labels]), [
    ['1', 'single_choice', 3, ['B']],
    ['2', 'multiple_choice', 3, ['C']],
    ['1', 'sentence_equivalence', 5, ['A', 'C']],
    ['1', 'sentence_equivalence', 5, ['B', 'C']],
  ]);
  assert.equal(new Set(result.questions.map(({ group }) => group)).size, 3);
  assert.equal(result.materials.length, 1);
  assert.equal(result.questions[0].materialKey, result.questions[1].materialKey);
  assert.deepEqual(result.ignoredPages, [7]);
  const { box } = result.materials[0];
  assert.ok(box[1] + box[3] < result.questions[0].box[1]);

  const draft = { questions: [], materials: [] };
  const first = mergeMixedPdfDraft(draft, 'same-document', result);
  assert.equal(first.added.length, 4);
  assert.equal(first.paired, 4);
  assert.equal(draft.questions[1].max, 3);
  assert.ok(draft.questions.every((question) => !question.verified && !draftQuestionIssues(draft, question).length));
  assert.deepEqual(draft.questions[0].answerPage, { document_id: 'same-document', page: 3, box: result.questions[0].answer.box });
  assert.deepEqual(draft.questions[0].materialIds, draft.questions[1].materialIds);

  const originalId = draft.questions[0].id;
  draft.questions[0].answers = ['A'];
  assert.deepEqual(mergeMixedPdfDraft(draft, 'same-document', result), { added: [], paired: 0, updated: 0 });
  assert.equal(draft.questions[0].id, originalId);
  assert.deepEqual(draft.questions[0].answers, ['A']);
  assert.equal(draft.materials.length, 1);
});

test('ambiguous keys, missing options and unknown page headings require human review', async () => {
  const result = await scanMixedPdf([
    page(1, ['1. A page with no recognized heading', ' A First option', ' B Second option']),
    page(2, ['PRACTICE SET 1', '1. Two competing keys', ' A First option', ' B Second option',
      '2. An unknown option in the key', ' A First option', ' B Second option', '3. No labels found']),
    page(3, ['ANSWER KEY', 'PRACTICE SET 1', '1. Choice A: First option', '1. Choice B: Second option', '2. Choice E: Unknown option']),
  ]);
  assert.deepEqual(result.ignoredPages, [1]);
  assert.deepEqual(result.skipped.map(({ number }) => number), ['3']);
  assert.deepEqual(result.questions.map(({ number, answer }) => [number, answer]), [['1', null], ['2', null]]);
});

test('ignores off-page text and same-set explanations, admitting only one-blank choices', async () => {
  const topic = 'Mixed Practice Sets';
  const directions = 'For each question, indicate the best answer, using the directions given.';
  const questions = (set) => page(set, [`PRACTICE SET ${set}`, directions,
    'For each of Questions 1 to 2, select one entry for each blank',
    '1. One blank', ' A One', ' B Two', ' C Three', ' D Four', ' E Five',
    '2. Two blanks', ' Blank (i) Blank (ii)', ' A One', ' B Two', ' C Three', ' D Four', ' E Five'], topic);
  const first = questions(1);
  first.items.push({ text: 'Text from an adjacent PDF page', x: 1.21, y: 0.07, width: 0.6 });
  first.items.push({ text: '1818', x: 0.10, y: 0.93, width: 0.018 });
  const reprint = page(8, ['Answers and Explanations', 'PRACTICE SET 1', directions,
    '1. Repeated first question', ' A One', ' B Two', ' C Three', ' D Four', ' E Five'], topic);
  const second = { ...questions(2), page: 9 };
  const result = await scanMixedPdf([first, page(7, ['ANSWER KEY', 'PRACTICE SET 1', '1. Choice C: Three', '2. Choice A: One; Choice D: Four'], topic),
    reprint, second, page(10, ['ANSWER KEY', 'PRACTICE SET 2', '1. Choice D: Four', '2. Choice B: Two; Choice E: Five'], topic)]);
  assert.equal(result.duplicateQuestions, 0);
  assert.ok(result.questions[1].box[1] + result.questions[1].box[3] < 0.9);
  assert.deepEqual(result.questions.map(({ page, type, answer }) => [page, type, answer?.labels]), [
    [1, 'single_choice', ['C']], [1, 'unsupported', undefined], [9, 'single_choice', ['D']], [9, 'unsupported', undefined],
  ]);
});

test('aligns two- and three-blank columns, upgrades old untouched candidates and grades every blank', async () => {
  const { gradeQuestion, validateBank } = await import('../shared/gre-bank.ts');
  const { publishDraft } = await import('../client/src/gre/editor/draft.ts');
  const { writeBundle, readBundle } = await import('../client/src/gre/bundle.ts');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2QAAAAASUVORK5CYII=', 'base64');
  const title = 'Question Type 2: Text Completion';
  for (const count of [2, 3]) {
    const input = page(1, ['PRACTICE SET 1', '1. Complete each blank.'], title);
    const headers = ['Blank (i)', 'Blank (ii)', 'Blank (iii)'];
    const groups = [['A','B','C'], ['D','E','F'], ['G','H','I']].slice(0, count);
    groups.forEach((group, column) => {
      const x = .24 + column * .22;
      input.items.push({ text: headers[column], x, y: .25, width: .10, height: .014 });
      group.forEach((key, i) => input.items.push({ text: key + ' option', x, y: .3 + i * .04, width: .12, height: .014 }));
    });
    const answers = ['B', 'D', 'H'].slice(0, count);
    const keyPage = page(2, ['ANSWER KEY', 'PRACTICE SET 1', '1. ' + answers.map((key) => 'Choice ' + key + ': option').join('; ')], title);
    const result = await scanMixedPdf([input, keyPage]);
    assert.deepEqual(result.questions[0].blanks, groups);
    assert.deepEqual(result.questions[0].answer.labels, answers);
    const draft = { id: 'test', title: 'Test', questions: [], materials: [], documents: [
      { id: 'pdf', filename: 'source.pdf', page_count: 2, sha256: 'a'.repeat(64) },
    ] };
    const previous = { ...result.questions[0], type: 'unsupported', blanks: undefined, labels: groups[0], answer: null };
    mergeMixedPdfDraft(draft, 'pdf', { ...result, questions: [previous] });
    const id = draft.questions[0].id;
    assert.equal(mergeMixedPdfDraft(draft, 'pdf', result).updated, 1);
    assert.equal(draft.questions[0].id, id);
    assert.deepEqual(draftQuestionIssues(draft, draft.questions[0]), []);
    draft.questions[0].verified = true;
    const { bank, assets } = await publishDraft(draft, async () => new Blob([png], { type: 'image/png' }));
    const restored = await readBundle(await writeBundle(bank, assets));
    assert.deepEqual(restored.bank, bank);
    assert.equal(bank.schema_version, '1.1.0');
    const [question] = restored.bank.questions;
    assert.equal(gradeQuestion(question, answers.toReversed()), true);
    assert.equal(gradeQuestion(question, ['A', ...answers.slice(1)]), false);
    assert.throws(() => gradeQuestion(question, ['A','B',...answers.slice(2)]), /每个空/);
    assert.throws(() => validateBank({ ...bank, schema_version: '1.0.0' }), /分组/);
    const invalid = structuredClone(bank);
    invalid.questions[0].blanks[1][0] = 'B';
    assert.throws(() => validateBank(invalid), /分组/);
  }
});

test('reads an unsectioned two-column worksheet and compact answer key without crossing the gutter', async () => {
  const item = (text, x, y) => ({ text, x, y, width: .16, height: .014 });
  const questions = { page: 1, items: [
    item('Question 1: First?', .08, .14), item('2. Second?', .59, .14),
    item('(A) Left one', .08, .20), item('(A) Right one', .59, .20),
    item('(B) Left two', .08, .25), item('(B) Right two', .59, .25),
  ] };
  const result = await scanMixedPdf([questions,
    { page: 2, items: [item('参考答案', .09, .14), item('1:A  2:B', .09, .25)] }], { columns: 2, defaultGroup: '练习卷' });
  assert.deepEqual(result.questions.map((q) => [q.group, q.number, q.answer.labels]), [['练习卷','1',['A']],['练习卷','2',['B']]]);
  assert.ok(result.questions[0].box[0] + result.questions[0].box[2] <= .5);
  assert.ok(result.questions[1].box[0] >= .5);
  assert.equal((await scanMixedPdf([questions], { columns: 2 })).questions.length, 0);
});

test('reconstructs a fragmented practice heading and discards overprinted identical pieces', async () => {
  const start = page(1, ['PRACTICE SET 1', '1. A question', ' A First', ' B Second']);
  const [original] = start.items.splice(0, 1);
  start.items.push(
    { ...original, text: 'PRA', width: .024 },
    { ...original, text: 'CTICE', x: original.x + .024, width: .04 },
    { ...original, text: 'CTICE', x: original.x + .024, width: .04 },
    { ...original, text: 'SET 1', x: original.x + .074, width: .045 },
  );
  const result = await scanMixedPdf([start, page(2, ['ANSWER KEY', 'PRACTICE SET 1', '1:A'])]);
  assert.equal(result.questions[0].group, 'Practice Set 1');
  assert.deepEqual(result.questions[0].answer.labels, ['A']);
});
