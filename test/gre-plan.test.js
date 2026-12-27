import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExamPlan, issuePromptLimit, maxMinutes } from '../client/src/gre/practice/plan.ts';
import { questionQueue } from '../client/src/gre/practice/queue.ts';
import { sampleBank } from '../client/src/gre/sample.ts';
import { BANK_LIMITS } from '../shared/gre-bank.ts';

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

test('three modes agree with exhaustive packing for 216 ordered group-size combinations', () => {
  const sizes = [1, 5, 7, 12, 15, 16];
  const quant = sets('quant', [12, 15]);
  const free = new URLSearchParams('grouped=1&limit=10');
  const timed = 'kind=timed&preset=custom&count=10&minutes=1';
  for (const a of sizes) for (const b of sizes) for (const c of sizes) {
    const groups = [a, b, c];
    const questions = sets('verbal', groups);
    // Independently enumerate all 27 assignments: omit, section one or section two.
    let pairs = [[0, 0]];
    for (const n of groups) pairs = pairs.flatMap(([x, y]) => [[x, y], [x + n, y], [x, y + n]]);
    const count = Math.max(...pairs.map(([x]) => x).filter(x => x <= 10));
    const picked = questionQueue(questions, new Map(), 'all', free);
    assert.equal(picked.length, count, groups.join());
    if (count === 10) assert.deepEqual(plan(questions, timed).sections[0].ids, picked);
    else assert.throws(() => plan(questions, timed), new RegExp(`最多可选 ${count} 题`));

    const both = [...questions, ...quant];
    const options = pairs.filter(([x, y]) => x > 0 && x <= 12 && y > 0 && y <= 15);
    if (!options.length) {
      assert.throws(() => plan(both, 'kind=mock&short=1'), /不同节/);
      continue;
    }
    const total = Math.max(...options.map(([x, y]) => x + y));
    const bestRatio = Math.min(...options.filter(([x, y]) => x + y === total).map(([x, y]) => Math.abs(x * 15 - y * 12)));
    const mock = plan(both, 'kind=mock&short=1');
    const sections = mock.sections.filter(s => s.subject === 'verbal');
    const [x, y] = sections.map(s => s.ids.length);
    assert.deepEqual([x + y, Math.abs(x * 15 - y * 12), mock.shortened], [total, bestRatio, total !== 27], groups.join());
    assert.equal(new Set(sections.flatMap(s => s.ids)).size, total);
  }
});

test('whole cross-subject materials are eligible only in mixed rounds and only when every member matches', () => {
  const items = sampleBank.questions.map(q => ({ ...q, material_ids: ['shared'] }));
  const query = 'kind=timed&preset=custom&count=4&minutes=1';
  assert.deepEqual(plan(items, query).sections[0].ids, items.map(q => q.id));
  assert.throws(() => plan(items, query, 'quant'), /最多可选 0 题/);
  const attempts = new Map([[items[0].id, { tries: 1 }]]);
  assert.throws(() => plan(items, query + '&untried=1', 'all', attempts), /最多可选 0 题/);
  assert.throws(() => plan(items, 'kind=mock&short=1'), /不同节/);
});

test('custom count, duration and prompt accept their upper bounds and reject invalid route values', () => {
  const count = BANK_LIMITS.entries;
  const query = 'kind=timed&preset=custom&';
  const [section] = plan(sets('quant', [count]), query + `count=${count}&minutes=${maxMinutes}`).sections;
  assert.equal(section.ids.length, count);
  assert.equal(section.seconds, maxMinutes * 60);
  for (const suffix of [`count=${count + 1}&minutes=1`, `count=1&minutes=${maxMinutes + 1}`, 'count=1e1&minutes=1']) {
    assert.throws(() => plan(full, query + suffix), /整数/);
  }
  assert.equal(plan(full, 'kind=mock&prompt=' + '字'.repeat(issuePromptLimit)).shortened, false);
  assert.throws(() => plan(full, 'kind=other'), /请选择/);
});
