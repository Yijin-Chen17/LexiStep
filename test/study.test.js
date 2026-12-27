import { indexWords, searchWords } from '../client/src/vocabulary/list.ts';
import { normalizeSpelling, spellingFeedback, spellingRound } from '../client/src/vocabulary/spelling.ts';
import { practiceGroups } from '../client/src/vocabulary/practice-groups.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { isCorrect, makeChoices, normalizeAnswer, readVocabulary } from '../client/src/vocabulary/vocabulary.ts';
import { BUILTIN_ID, createSnapshot, parseSnapshot, validatePlan } from '../shared/study-snapshot.ts';
import {
  createProgress, dailyAllowance, dailyProgress, restoreProgress, settleDailyQuestion, settleQuestion, startRound,
} from '../client/src/vocabulary/study.ts';
import { certificateCode, evaluateCheckin, recordGreDaily } from '../client/src/app/checkin.ts';

function makeDeck(words) {
  return { words, eligible: words.filter((word) => word.keys.size) };
}

const gre = makeDeck(readVocabulary(readFileSync(new URL('../client/public/gre-words1300.csv', import.meta.url), 'utf8')));
const wordById = new Map(gre.words.map((word) => [word.id, word]));

function submit(round, automatic, manual = null, source = 'text') {
  round.feedback = { source, automatic, manual, selected: null };
}

function restore(saved) {
  const snapshot = createSnapshot();
  snapshot.decks[BUILTIN_ID] = saved;
  const raw = JSON.stringify(snapshot);
  return restoreProgress(parseSnapshot(raw).decks[BUILTIN_ID], gre);
}

test('reads the complete GRE CSV and preserves multiline records and missing definitions', () => {
  assert.equal(gre.words.length, 1278);
  assert.equal(gre.eligible.length, 1275);
  assert.deepEqual(gre.words.filter((word) => !word.keys.size).map((word) => word.id), ['saturnalia', 'scotch', 'stoic']);
  assert.deepEqual(wordById.get('additive').lines, ['n. 添加剂，添加物', 'adj. 附加的； 加法的']);
  assert.equal(wordById.get('acclivity').lines.length, 1);
});

test('matches whole recorded senses with format normalization only', () => {
  const acclivity = wordById.get('acclivity');
  for (const answer of ['向上的斜坡', ' 上斜！ ', '　上　斜　']) assert.equal(isCorrect(answer, acclivity), true, answer);
  for (const answer of ['上坡', '斜坡', '下坡', '上斜；向上的斜坡', '', '！　。', '上斜＋']) assert.equal(isCorrect(answer, acclivity), false, answer);
  assert.equal(isCorrect('好奇的', wordById.get('inquisitive')), true);
  assert.equal(isCorrect('好奇', wordById.get('inquisitive')), false);
  assert.equal(isCorrect('峭壁的边缘', wordById.get('brink')), true);
  assert.equal(isCorrect('边缘', wordById.get('brink')), false);
  const [formula] = readVocabulary('term,definition\nformula,字符Ａ');
  assert.equal(isCorrect('字符A', formula), true);
});

test('imports quoted CSV with a BOM and a header, and rejects broken input', () => {
  const words = readVocabulary('\ufeff英文单词,中文释义\r\nSage,"n. 智者，贤人\r\nadj. 明智的"\r\nsage,"n. ""鼠尾草"""\r\n');
  assert.equal(words.length, 1);
  assert.deepEqual(words[0].lines, ['n. 智者，贤人', 'adj. 明智的', 'n. "鼠尾草"']);
  for (const csv of ['', 'word,definition', 'broken', 'broken,yes', 'broken,"未闭合', 'broken,"内容"错误', 'broken,释义,多余列']) {
    assert.throws(() => readVocabulary(csv), Error, csv);
  }
});

test('generates four unique options and one valid answer for every GRE word', () => {
  for (const word of gre.eligible) {
    const choices = makeChoices(word, gre.eligible, () => 0.5);
    assert.equal(choices.length, 4, word.term);
    assert.equal(choices.filter((choice) => choice.correct).length, 1, word.term);
    assert.equal(new Set(choices.map((choice) => normalizeAnswer(choice.label))).size, 4, word.term);
    for (const choice of choices) assert.equal(isCorrect(choice.label, word), choice.correct, word.term);
  }
});

test('falls back to available choices and excludes recorded alternative meanings', () => {
  const words = readVocabulary('first,n. 对；正确\nsecond,adj. 正确；合适\nthird,n. 是');
  const options = makeChoices(words[0], words, () => 0.5);
  assert.equal(options.length, 3);
  assert.ok(options.some((choice) => choice.label === '合适'));
  assert.ok(!options.some((choice) => choice.label === '正确'));
  assert.deepEqual(makeChoices(words[0], [words[0]]), []);
});

test('settles final human judgments once and advances the next 20-question round', () => {
  const progress = createProgress();
  const round = startRound(progress, 'normal', gre, 'round-1');
  assert.equal(round.queue.length, 20);
  submit(round, false, true);
  assert.equal(progress.offset, 0);
  assert.equal(settleQuestion(progress, 'normal', 'stale-round', 0), false);
  assert.equal(settleQuestion(progress, 'normal', 'round-1', 0), true);
  assert.equal(settleQuestion(progress, 'normal', 'round-1', 0), false);
  assert.deepEqual(progress.mistakes, []);
  submit(round, true, false);
  assert.equal(settleQuestion(progress, 'normal', 'round-1', 1, 12), true);
  assert.deepEqual(progress.mistakes, [{ id: 'declivity', count: 1, lastAt: 12 }]);
  for (let index = 2; index < 20; index += 1) {
    submit(round, true);
    assert.equal(settleQuestion(progress, 'normal', 'round-1', index), true);
  }
  assert.equal(round.results.filter(Boolean).length, 19);
  assert.equal(progress.offset, 20);
  assert.equal(startRound(progress, 'normal', gre, 'round-2').queue[0], gre.eligible[20].id);
});

test('restores drafts, stable choices, and pending manual grades before committing', () => {
  const progress = createProgress();
  const round = startRound(progress, 'normal', gre, 'restore-1');
  round.input = '上坡';
  round.choices = makeChoices(gre.eligible[0], gre.eligible, () => 0.5);
  assert.equal(restore(progress).normal.input, '上坡');
  assert.deepEqual(restore(progress).normal.choices, round.choices);
  submit(round, false, true);
  const restored = restore(progress);
  assert.deepEqual(restored.normal.feedback, round.feedback);
  assert.equal(settleQuestion(restored, 'normal', 'restore-1', 0), true);
  assert.deepEqual(restore(restored).normal.results, [true]);
  assert.equal(settleQuestion(restored, 'normal', 'restore-1', 0), false);
});

test('records viewed answers and keeps review and normal positions independent', () => {
  const progress = createProgress();
  const round = startRound(progress, 'normal', gre, 'normal');
  submit(round, false, null, 'shown');
  settleQuestion(progress, 'normal', 'normal', 0, 100);
  progress.memory = [{ id: 'acclivity', stability: 0.75, lastDay: 0, dueDay: 1 }];
  const review = startRound(progress, 'review', gre, 'review', false, 20, 1);
  assert.deepEqual(review.queue, ['acclivity']);
  submit(review, false, true);
  settleQuestion(progress, 'review', 'review', 0, 200);
  assert.equal(progress.offset, 1);
  assert.deepEqual(progress.normal.results, [false]);
  assert.deepEqual(progress.mistakes, []);
});

test('clamps restored data and rejects an unsupported snapshot version', () => {
  assert.throws(() => parseSnapshot('{"version":0}'));
  const progress = restoreProgress({ offset: 9000, normal: { id: 'bad', queue: ['stoic'], results: [] }, mistakes: [{ id: 'stoic', count: 3, lastAt: 0 }] }, gre);
  assert.equal(progress.normal, null);
  assert.equal(progress.offset, gre.eligible.length);
  assert.deepEqual(progress.mistakes, []);
});

test('covers the remaining GRE words and restarts only on request', () => {
  const progress = createProgress();
  progress.offset = 1260;
  const round = startRound(progress, 'normal', gre, 'last-round');
  assert.equal(round.queue.length, 15);
  for (let index = 0; index < 15; index += 1) {
    submit(round, true);
    assert.equal(settleQuestion(progress, 'normal', round.id, index), true);
  }
  assert.equal(progress.offset, 1275);
  assert.equal(startRound(progress, 'normal', gre, 'beyond-end'), null);
  assert.equal(startRound(progress, 'normal', gre, 'restart', true).queue[0], 'acclivity');
  assert.equal(progress.offset, 0);
});

test('restores different vocabulary decks without mixing results or drafts', () => {
  const id = `csv-${'1'.repeat(64)}`;
  const csv = 'word,definition\none,一\ntwo,二';
  const imported = makeDeck(readVocabulary(csv));
  const snapshot = createSnapshot();
  snapshot.activeDeck = id;
  snapshot.imports[id] = { name: 'Numbers', csv };
  snapshot.decks[id] = createProgress();
  snapshot.decks[BUILTIN_ID] = createProgress();
  startRound(snapshot.decks[id], 'normal', imported, 'imported-round').input = '一';
  startRound(snapshot.decks[BUILTIN_ID], 'normal', gre, 'gre-round').input = '上斜';
  const stored = parseSnapshot(JSON.stringify(snapshot));
  assert.equal(stored.activeDeck, id);
  assert.equal(restoreProgress(stored.decks[id], imported).normal.input, '一');
  assert.equal(restoreProgress(stored.decks[BUILTIN_ID], gre).normal.input, '上斜');
});

const shanghaiPlan = { newWords: 2, reviews: 1, mode: 'choice', timeZone: 'Asia/Shanghai' };
const beforeMidnight = Date.parse('2026-12-01T15:59:59Z');
const afterMidnight = Date.parse('2026-12-01T16:00:00Z');

test('validates setup, persists it, and keeps legacy study data when setup is missing', () => {
  const snapshot = createSnapshot();
  snapshot.decks.gre = { offset: 27, mistakes: [{ id: 'acclivity', count: 1, lastAt: beforeMidnight }] };
  delete snapshot.plan;
  delete snapshot.daily;
  const legacy = parseSnapshot(JSON.stringify(snapshot));
  assert.equal(legacy.plan, null);
  assert.equal(restoreProgress(legacy.decks.gre, gre).offset, 27);
  assert.deepEqual(validatePlan(shanghaiPlan), shanghaiPlan);
  assert.equal(validatePlan({ ...shanghaiPlan, newWords: 0 }), null);
  assert.equal(validatePlan({ ...shanghaiPlan, reviews: 0 }).reviews, 0);
  assert.equal(validatePlan({ ...shanghaiPlan, reviews: 1.5 }), null);
  assert.equal(validatePlan({ ...shanghaiPlan, unitSize: 4 }), null);
  assert.equal(validatePlan({ ...shanghaiPlan, unitSize: 50 }).unitSize, 50);
  assert.equal(validatePlan({ ...shanghaiPlan, timeZone: 'Neverland/Elsewhere' }), null);
  const configured = parseSnapshot(JSON.stringify({ ...snapshot, plan: shanghaiPlan }));
  assert.deepEqual(configured.plan, shanghaiPlan);
});

test('enforces one new-word quota across decks, counting once when the answer is finalized', () => {
  const snapshot = { ...createSnapshot(), plan: shanghaiPlan };
  const first = createProgress();
  const round = startRound(first, 'normal', gre, 'limited', false, dailyAllowance(snapshot, 'normal', beforeMidnight));
  assert.equal(round.queue.length, 2);
  submit(round, false, true);
  assert.equal(dailyProgress(snapshot, beforeMidnight).normal, 0);
  assert.equal(settleDailyQuestion(snapshot, first, 'normal', round.id, 0, beforeMidnight), true);
  assert.equal(settleDailyQuestion(snapshot, first, 'normal', round.id, 0, beforeMidnight), false);
  const second = createProgress();
  const other = startRound(second, 'normal', gre, 'other-deck', false, dailyAllowance(snapshot, 'normal', beforeMidnight));
  assert.equal(other.queue.length, 1);
  submit(other, false, null, 'shown');
  assert.equal(settleDailyQuestion(snapshot, second, 'normal', other.id, 0, beforeMidnight), true);
  submit(round, true);
  assert.equal(settleDailyQuestion(snapshot, first, 'normal', round.id, 1, beforeMidnight), false);
  assert.equal(first.offset, 1);
  assert.equal(dailyAllowance(snapshot, 'review', beforeMidnight), 1);
});

test('resets local daily quotas at midnight and resumes the saved round', () => {
  const snapshot = { ...createSnapshot(), plan: shanghaiPlan };
  const progress = createProgress();
  const round = startRound(progress, 'normal', gre, 'overnight');
  for (let index = 0; index < 2; index += 1) {
    submit(round, true);
    assert.equal(settleDailyQuestion(snapshot, progress, 'normal', round.id, index, beforeMidnight), true);
  }
  assert.equal(dailyAllowance(snapshot, 'normal', beforeMidnight), 0);
  assert.equal(dailyProgress(snapshot, beforeMidnight).date, '2026-12-01');
  assert.equal(dailyProgress(snapshot, afterMidnight).date, '2026-12-02');
  assert.equal(dailyAllowance(snapshot, 'normal', afterMidnight), 2);
  submit(round, true);
  assert.equal(settleDailyQuestion(snapshot, progress, 'normal', round.id, 2, afterMidnight), true);
  assert.equal(dailyProgress(snapshot, afterMidnight).normal, 1);
  assert.equal(progress.offset, 3);
});

test('applies goal changes without losing answers, wrong words, or already used quota', () => {
  const snapshot = { ...createSnapshot(), plan: shanghaiPlan };
  const progress = createProgress();
  progress.mistakes = [{ id: 'acclivity', count: 3, lastAt: beforeMidnight }];
  const today = Math.floor(beforeMidnight / 86_400_000);
  progress.memory = [{ id: 'acclivity', stability: 0.75, lastDay: today - 1, dueDay: today }];
  const review = startRound(progress, 'review', gre, 'review', false, 20, today);
  review.input = '上斜';
  submit(review, true);
  snapshot.plan = { ...shanghaiPlan, reviews: 0 };
  assert.equal(settleDailyQuestion(snapshot, progress, 'review', review.id, 0, beforeMidnight), false);
  assert.equal(review.input, '上斜');
  assert.equal(progress.mistakes.length, 1);
  snapshot.plan = shanghaiPlan;
  assert.equal(settleDailyQuestion(snapshot, progress, 'review', review.id, 0, beforeMidnight), true);
  assert.equal(progress.mistakes.length, 0);
  assert.equal(dailyAllowance(snapshot, 'review', beforeMidnight), 0);
  assert.equal(dailyAllowance(snapshot, 'normal', beforeMidnight), 2);
  assert.deepEqual(parseSnapshot(JSON.stringify(snapshot)).daily, snapshot.daily);
});

test('records and validates daily study history across days', () => {
  const snapshot = { ...createSnapshot(), plan: shanghaiPlan };
  const progress = createProgress();
  const round = startRound(progress, 'normal', gre, 'day1', false, 5, Math.floor(beforeMidnight / 86_400_000));
  round.input = '上斜';
  submit(round, true);
  assert.equal(settleDailyQuestion(snapshot, progress, 'normal', round.id, 0, beforeMidnight), true);
  assert.deepEqual(snapshot.history?.['2026-12-01'], { normal: 1, review: 0 });
  const parsed = parseSnapshot(JSON.stringify({
    ...snapshot,
    history: {
      ...snapshot.history,
      bad_key: { normal: 3, review: 1 },
      '2026-11-29': { normal: -1, review: 0 },
      '2026-11-30': { normal: 2, review: 3 },
    },
  }));
  assert.deepEqual(parsed.history, {
    '2026-11-30': { normal: 2, review: 3 },
    '2026-12-01': { normal: 1, review: 0 },
  });
});

test('evaluates daily check-in eligibility, streaks, and snapshot validation', () => {
  const snapshot = {
    ...createSnapshot(),
    plan: { ...shanghaiPlan, newWords: 1, reviews: 1 },
    greGoal: 2,
    checkins: {
      '2026-11-30': {
        date: '2026-11-30',
        checkedAt: '2026-11-30T15:00:00.000Z',
        streak: 1,
        modes: ['vocab'],
        badge: '词汇筑基者 · Lexicon Builder',
        vocab: { normal: 1, review: 0, quizTotal: 0, quizCorrect: 0, sampleTerms: [] },
        gre: { answered: 0, correct: 0, durationMs: 0, banks: [] },
      },
    },
  };

  // Before completing either goal, check-in is locked
  const initial = evaluateCheckin(snapshot, 0, [], beforeMidnight);
  assert.equal(initial.date, '2026-12-01');
  assert.equal(initial.eligible, false);
  assert.equal(initial.greDone, false);

  // Recording 2 GRE attempts unlocks GRE track for 2026-12-01
  recordGreDaily(snapshot, { bankTitle: 'TC Set 1', correct: true, durationMs: 12_000 }, beforeMidnight);
  recordGreDaily(snapshot, { bankTitle: 'SE Set 1', correct: false, durationMs: 18_000 }, beforeMidnight);
  assert.equal(snapshot.greDaily?.answered, 2);
  assert.equal(snapshot.greDaily?.correct, 1);

  const unlocked = evaluateCheckin(snapshot, 0, gre.words.slice(0, 2), beforeMidnight);
  assert.equal(unlocked.greDone, true);
  assert.equal(unlocked.eligible, true);

  const built = unlocked.buildCheckin();
  assert.equal(built.streak, 2);
  assert.deepEqual(built.modes, ['gre']);
  assert.equal(built.gre.answered, 2);
  assert.equal(built.gre.correct, 1);
  assert.equal(built.gre.durationMs, 30_000);
  assert.deepEqual(built.gre.banks, ['TC Set 1', 'SE Set 1']);
  assert.equal(built.vocab.sampleTerms.length, 2);
  assert.match(certificateCode(built), /^LS-20261201-[0-9A-F]{4}$/);

  // Also completing vocab goal enables dual-mode check-in refresh
  const progress = createProgress();
  const round = startRound(progress, 'normal', gre, 'day1', false, 5, Math.floor(beforeMidnight / 86_400_000));
  round.input = '上斜';
  submit(round, true);
  assert.equal(settleDailyQuestion(snapshot, progress, 'normal', round.id, 0, beforeMidnight), true);

  snapshot.checkins[built.date] = built;
  const refreshed = evaluateCheckin(snapshot, 0, gre.words.slice(0, 2), beforeMidnight);
  assert.equal(refreshed.vocabDone, true);
  assert.equal(refreshed.canRefresh, true);
  const dual = refreshed.buildCheckin();
  assert.deepEqual(dual.modes, ['vocab', 'gre']);
  snapshot.checkins[dual.date] = dual;

  // Snapshot round-trip keeps valid checkins/greDaily and strips invalid ones
  const parsed = parseSnapshot(JSON.stringify({
    ...snapshot,
    checkins: {
      ...snapshot.checkins,
      bad_date: { ...dual, date: 'bad_date' },
    },
  }));
  assert.equal(parsed.greGoal, 2);
  assert.equal(parsed.greDaily?.answered, 2);
  assert.ok(parsed.checkins?.['2026-12-01']);
  assert.equal(parsed.checkins?.['bad_date'], undefined);

  // Rolling over past midnight resets daily GRE counters for the new study day
  recordGreDaily(snapshot, { bankTitle: 'RC Set 1', correct: true, durationMs: 9_000 }, afterMidnight);
  assert.equal(snapshot.greDaily?.date, '2026-12-02');
  assert.equal(snapshot.greDaily?.answered, 1);
});

test('preserves earned check-in modes and recorded results when daily goals change', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const date = '2026-12-01';
  const snapshot = createSnapshot();
  snapshot.plan = validatePlan({ newWords: 1, reviews: 0, mode: 'text', timeZone: 'UTC' });
  snapshot.daily = { date, normal: 1, review: 0 };
  snapshot.quiz = { date, round: { results: [true] } };
  snapshot.greGoal = 1;
  const attempt = { bankTitle: 'GRE', correct: true, durationMs: 1200 };
  recordGreDaily(snapshot, attempt, now);
  const initial = evaluateCheckin(snapshot, 0, gre.words, now).buildCheckin();
  snapshot.checkins = { [date]: initial };
  assert.deepEqual(initial.modes, ['vocab', 'gre']);

  snapshot.plan.newWords = 2;
  snapshot.greGoal = 5;
  snapshot.quiz = null;
  assert.equal(evaluateCheckin(snapshot, 0, [], now).canRefresh, false);
  recordGreDaily(snapshot, { ...attempt, correct: false }, now);
  const state = evaluateCheckin(snapshot, 0, [], now);
  assert.equal(state.eligible, false);
  assert.equal(state.canRefresh, true);
  const updated = state.buildCheckin();
  assert.deepEqual(updated.modes, ['vocab', 'gre']);
  assert.deepEqual(updated.vocab, initial.vocab);
  assert.equal(updated.gre.answered, 2);
  assert.equal(updated.gre.correct, 1);
  assert.equal(updated.streak, initial.streak);

  snapshot.checkins[date] = updated;
  snapshot.greDaily = null;
  snapshot.daily = { ...snapshot.daily, normal: 2 };
  const later = evaluateCheckin(snapshot, 0, [], now).buildCheckin();
  assert.deepEqual(later.modes, ['vocab', 'gre']);
  assert.deepEqual(later.gre, updated.gre);
});

test('rejects impossible check-in dates and correct counts beyond the total', () => {
  const now = Date.parse('2028-02-29T12:00:00Z');
  const snapshot = createSnapshot();
  snapshot.plan = validatePlan({ newWords: 1, reviews: 0, mode: 'text', timeZone: 'UTC' });
  snapshot.greGoal = 1;
  recordGreDaily(snapshot, { bankTitle: 'GRE', correct: true, durationMs: 1200 }, now);
  const valid = evaluateCheckin(snapshot, 0, [], now).buildCheckin();
  snapshot.checkins = {
    [valid.date]: valid,
    '2028-02-30': { ...valid, date: '2028-02-30' },
    '2028-03-01': { ...valid, date: '2028-03-01', gre: { ...valid.gre, correct: 2 } },
    '2028-03-02': { ...valid, date: '2028-03-02', vocab: { ...valid.vocab, quizCorrect: 1 } },
  };
  snapshot.greDaily.date = '2028-02-30';
  const restored = parseSnapshot(JSON.stringify(snapshot));
  assert.deepEqual(restored.checkins, { [valid.date]: valid });
  assert.equal(restored.greDaily, undefined);
});

test('spelling rounds skip missing definitions, sample without replacement and accept equivalent typography', () => {
  const words = readVocabulary("alpha,甲\nbeta,乙\ndon't,不要\nempty,\ndelta,丁\necho,戊\nfoxtrot,己");
  const original = words.map((word) => word.id);
  const round = spellingRound(words, () => 0);
  assert.equal(round.length, 5);
  assert.equal(new Set(round.map((word) => word.id)).size, 5);
  assert.ok(round.every((word) => word.senses.length));
  assert.deepEqual(words.map((word) => word.id), original);
  assert.deepEqual(spellingRound([words[3]]), []);
  assert.deepEqual(spellingRound([words[2]]), [words[2]]);
  assert.equal(normalizeSpelling('  ＤＯＮ’Ｔ   Stop  '), "don't stop");
  assert.notEqual(normalizeSpelling('re-sign'), normalizeSpelling('resign'));
});

test('spelling feedback compares normalized characters, punctuation and word boundaries', () => {
  assert.equal(spellingFeedback('ＤＯＮ’Ｔ   STOP', "don't stop"), '');
  assert.equal(spellingFeedback('dont', "don't"), "第 4 位应为「'」");
  assert.equal(spellingFeedback('icecream', 'ice cream'), '第 4 位应为空格');
  assert.equal(spellingFeedback('lis', 'listen'), '末尾少写了 3 个字符');
  assert.equal(spellingFeedback('reads', 'read'), '末尾多写了 1 个字符');
});

test('flashcard and spelling groups draw without replacement and retain unresolved misses across retries', () => {
  const words = readVocabulary('alpha,甲\nbeta,乙\ngamma,丙\ndelta,丁\nempty,\necho,戊');
  const session = practiceGroups(words, 2, () => 0);
  assert.equal(session.total, 5);
  const first = session.nextGroup();
  assert.equal(session.groupNumber, 1);
  session.record(first[0], false);
  session.record(first[1], false);
  session.record(first[0], false);
  session.record(first[1], true);
  assert.deepEqual([...session.missed], [first[0]]);
  assert.equal(session.remaining, 3);
  const second = session.nextGroup();
  session.record(second[0], true);
  session.record(second[1], false);
  const third = session.nextGroup();
  assert.equal(session.groupNumber, 3);
  assert.equal(session.remaining, 0);
  assert.equal(third.length, 1);
  assert.deepEqual(new Set([...first, ...second, ...third]), new Set(words.filter((word) => word.senses.length)));
  assert.deepEqual(session.nextGroup(), []);
  assert.deepEqual([...session.missed], [first[0], second[1]]);
  const retry = practiceGroups([...session.missed], 2);
  assert.deepEqual(new Set(retry.nextGroup()), session.missed);
  assert.throws(() => practiceGroups(words, 0), RangeError);
});

test('indexed search includes personal meanings, full-width text and updates after edits', () => {
  const words = readVocabulary('alpha,甲\nbeta,乙');
  const progress = createProgress();
  progress.meanings.alpha = ['第一位'];
  const index = indexWords(words, progress);
  assert.deepEqual(searchWords(index, ' ＡＬＰＨＡ ').map((word) => word.id), ['alpha']);
  assert.deepEqual(searchWords(index, '第一位')[0].lines, ['甲', '第一位']);
  delete progress.meanings.alpha;
  assert.deepEqual(searchWords(indexWords(words, progress), '第一位'), []);
  assert.deepEqual(searchWords(index, '乙'), [words[1]]);
});

test('search accepts the same apostrophe and spacing variants as spelling without dropping punctuation', () => {
  const words = readVocabulary("don't panic,别慌\nre-sign,重新签署\nresign,辞职");
  const index = indexWords(words, createProgress());
  assert.deepEqual(searchWords(index, 'ＤＯＮ’Ｔ    Panic'), [words[0]]);
  assert.deepEqual(searchWords(index, 'resign'), [words[2]]);
});

test('sampling a small round avoids shuffling the whole deck even with repeated random values', () => {
  let calls = 0;
  const random = () => { calls += 1; return 0; };
  const words = gre.eligible.filter((word) => word.senses[0].kind === 'n');
  assert.equal(new Set(spellingRound(words, random)).size, 5);
  assert.equal(calls, 5);
  const choices = makeChoices(words[0], words, random);
  assert.equal(choices.length, 4);
  assert.ok(calls < 20);
});
