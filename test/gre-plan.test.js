import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExamPlan } from '../client/src/gre/practice/plan.ts';
import { questionQueue } from '../client/src/gre/practice/queue.ts';
import { sampleBank } from '../client/src/gre/sample.ts';

function sets(section, sizes) {
  return sizes.flatMap((size, group) => Array.from({ length: size }, (_, i) => ({
    id: `${section}-${group}-${i}`, section, material_ids: [`${section}-${group}`],
  })));
}

const full = ['verbal', 'quant'].flatMap((section) => sets(section, Array(27).fill(1)));
const plan = (questions, query, mode = 'all', attempts = new Map()) =>
  buildExamPlan(questions, attempts, mode, new URLSearchParams(query));

test('free practice groups linked charts and passages before applying filters and limits', () => {
  const items = [
    { id: 'a', material_ids: ['passage'] }, { id: 'x', material_ids: [] },
    { id: 'b', material_ids: ['chart'] }, { id: 'c', material_ids: ['passage', 'chart'] },
  ];
  const params = new URLSearchParams('grouped=1');
  const attempts = new Map([['b', { tries: 1 }]]);
  assert.deepEqual(questionQueue(items, attempts, 'all', params), ['a', 'b', 'c', 'x']);
  params.set('untried', '1');
  assert.deepEqual(questionQueue(items, attempts, 'all', params), ['x']);
  params.delete('grouped');
  assert.deepEqual(questionQueue(items, attempts, 'all', params), ['a', 'x', 'c']);
});

test('grouped practice always reaches the best possible count without splitting or reordering a set', () => {
  const items = sets('verbal', [4, 3, 2]);
  const params = new URLSearchParams('grouped=1&shuffle=1&limit=5');
  const expected = items.slice(4).map((question) => question.id);
  for (let i = 0; i < 20; i++) {
    const picked = questionQueue(items, new Map(), 'all', params);
    assert.deepEqual(picked, picked[0] === expected[0] ? expected : expected.slice(3).concat(expected.slice(0, 3)));
  }
  assert.equal(questionQueue(sets('quant', [6, 4, 2]), new Map(), 'all', params).length, 4);
  assert.equal(questionQueue(sets('quant', [6]), new Map(), 'all', params).length, 0);
});

test('timed presets enforce subject, exact item count and section duration', () => {
  for (const [preset, subject, count, minutes] of [
    ['v1', 'verbal', 12, 18], ['v2', 'verbal', 15, 23], ['q1', 'quant', 12, 21], ['q2', 'quant', 15, 26],
  ]) {
    const result = plan(full, `kind=timed&preset=${preset}&shuffle=1`);
    assert.equal(result.kind, 'timed');
    assert.equal(result.sections.length, 1);
    const [section] = result.sections;
    assert.equal(section.subject, subject);
    assert.equal(section.ids.length, count);
    assert.ok(section.ids.every((id) => id.startsWith(subject)));
    assert.equal(section.seconds, minutes * 60);
  }
  assert.throws(() => plan(sets('quant', [7, 7]), 'kind=timed&preset=q1'), /无法凑齐 12 题/);
});

test('custom timing respects filters and rejects invalid amounts rather than silently shortening', () => {
  const query = 'kind=timed&preset=custom&count=2&minutes=7';
  const [section] = plan(sampleBank.questions, query, 'verbal').sections;
  assert.deepEqual(section, { subject: 'verbal', seconds: 420, ids: ['reading-1', 'verbal-3'] });
  assert.equal(plan(sampleBank.questions, query).sections[0].subject, 'mixed');
  const attempts = new Map([['reading-1', { tries: 1 }]]);
  assert.throws(() => plan(sampleBank.questions, query + '&untried=1', 'verbal', attempts), /最多可选 1 题/);
  for (const suffix of ['count=0&minutes=1', 'count=1&minutes=-1', 'count=1&minutes=1.5', 'count=foo', 'count=1']) {
    assert.throws(() => plan(full, 'kind=timed&preset=custom&' + suffix), /整数/);
  }
  assert.throws(() => plan(full, 'kind=timed&preset=other'), /节次/);
  assert.throws(() => plan(full, 'kind=mock&prompt=' + 'x'.repeat(1201)), /1200/);
});

test('full mock fits both sections jointly, keeping 54 unique items and original material order', () => {
  // A greedy first pick of 6 + 6 leaves no possible 15. Use 4 + 4 + 4 instead.
  const questions = ['verbal', 'quant'].flatMap((section) => sets(section, [6, 6, 9, 4, 4, 4]));
  for (const query of ['kind=mock', 'kind=mock&shuffle=1', 'kind=mock&short=1']) {
    const result = plan(questions, query);
    assert.equal(result.shortened, false);
    assert.deepEqual(result.sections.map((s) => [s.subject, s.ids.length, s.seconds / 60]), [
      ['issue', 0, 30], ['verbal', 12, 18], ['quant', 12, 21], ['verbal', 15, 23], ['quant', 15, 26],
    ]);
    const ids = result.sections.flatMap((s) => s.ids);
    assert.equal(new Set(ids).size, 54);
    for (const section of result.sections) {
      for (const id of section.ids) {
        const group = questions.find((item) => item.id === id).material_ids[0];
        const original = questions.filter((item) => item.material_ids[0] === group).map((item) => item.id);
        const start = section.ids.indexOf(original[0]);
        assert.deepEqual(section.ids.slice(start, start + original.length), original);
      }
    }
  }
});

test('short mock requires explicit opt-in, keeps five sections and never divides a shared passage', () => {
  assert.throws(() => plan(sampleBank.questions, 'kind=mock'), /缩短版/);
  const result = plan(sampleBank.questions, 'kind=mock&short=1');
  assert.equal(result.shortened, true);
  assert.deepEqual(result.sections.map((section) => section.seconds), [300, 120, 120, 120, 120]);
  assert.equal(new Set(result.sections.flatMap((section) => section.ids)).size, 4);
  assert.throws(() => plan([...sets('verbal', [2]), ...sets('quant', [1, 1])], 'kind=mock&short=1'), /两道/);
});
