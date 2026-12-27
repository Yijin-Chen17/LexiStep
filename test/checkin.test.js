import assert from 'node:assert/strict';
import test from 'node:test';
import { createSnapshot, parseSnapshot } from '../shared/study-snapshot.ts';
import { activitySummary, calendarMonth } from '../client/src/app/activity.ts';
import { checkinStreak, evaluateCheckin, recordGreDaily } from '../client/src/app/checkin.ts';
import { guestImport } from '../client/src/app/account-progress.ts';
import { createProgress, dailyAllowance, dailyProgress, settleDailyQuestion, startRound } from '../client/src/vocabulary/study.ts';
import { readVocabulary } from '../client/src/vocabulary/vocabulary.ts';

function plan() {
  return { ...createSnapshot(), plan: { timeZone: 'Asia/Shanghai', newWords: 5, reviews: 3, mode: 'text' }, greGoal: 2 };
}
const attempt = { bankTitle: '演示', correct: true, durationMs: 1280 };
const midnight = Date.parse('2028-02-29T16:00:00Z');
const restore = snapshot => parseSnapshot(JSON.stringify(snapshot));

test('calendar uses Monday as the first column and crosses leap days and January correctly', () => {
  const feb = calendarMonth('2028-02');
  assert.equal(feb.offset, 1);
  assert.equal(feb.dates.length, 29);
  assert.equal(feb.dates.at(-1), '2028-02-29');
  assert.equal(feb.next, '2028-03');
  assert.equal(calendarMonth('2027-02').dates.length, 28);
  assert.equal(calendarMonth('2027-02').offset, 0);
  assert.equal(calendarMonth('2027-12').next, '2028-01');
  assert.equal(calendarMonth('2028-01').previous, '2027-12');
});

test('a previous GRE day survives midnight and reload even without a check-in', () => {
  const snapshot = plan();
  recordGreDaily(snapshot, attempt, midnight - 1);
  const before = activitySummary(restore(snapshot), '2028-03-01');
  assert.equal(before.studyDays, 1);
  assert.equal(before.streak, 1);
  assert.equal(before.recentDays.at(-2).answered, 1);
  recordGreDaily(snapshot, { ...attempt, correct: false }, midnight);
  const saved = restore(snapshot);
  assert.deepEqual(saved.greHistory, { '2028-02-29': { answered: 1, correct: 1, durationMs: 1280 } });
  assert.equal(saved.greDaily.date, '2028-03-01');
  assert.equal(saved.greDaily.correct, 0);
  assert.equal(saved.checkins, undefined);
  const after = activitySummary(saved, '2028-03-01');
  assert.equal(after.studyDays, 2);
  assert.equal(after.streak, 2);
  assert.equal(activitySummary(saved, '2028-03-03').streak, 0);
  assert.equal(checkinStreak(saved.checkins, '2028-03-01'), 1);
  assert.equal(guestImport({ ...plan(), greHistory: saved.greHistory }, saved), null);
});

test('the first word after midnight preserves a legacy daily total in the activity calendar', () => {
  const snapshot = plan();
  snapshot.daily = { date: '2028-02-29', normal: 3, review: 1 };
  const progress = snapshot.decks.gre = createProgress();
  const round = startRound(progress, 'normal', { eligible: [{ id: 'alpha' }] }, 'midnight');
  round.feedback = { source: 'text', automatic: true, manual: null, selected: null };
  assert.ok(settleDailyQuestion(snapshot, progress, 'normal', round.id, 0, midnight));
  const saved = restore(snapshot);
  const calendar = activitySummary(saved, '2028-03-01');
  assert.equal(calendar.streak, 2);
  assert.equal(calendar.getDay('2028-02-29').total, 4);
  assert.equal(calendar.getDay('2028-03-01').total, 1);
  assert.deepEqual(saved.history['2028-02-29'], { normal: 3, review: 1 });
});

test('returning to a previous study date respects the totals recorded in history and certificates', () => {
  const snapshot = plan();
  const date = '2028-02-29';
  snapshot.daily = { date, normal: 5, review: 1 };
  const proof = evaluateCheckin(snapshot, 0, [], midnight - 1).buildCheckin();
  snapshot.checkins = { [date]: proof };
  snapshot.history = { [date]: { normal: 3, review: 2 } };
  snapshot.daily = { date: '2028-03-01', normal: 1, review: 0 };
  const saved = restore(snapshot);
  assert.deepEqual(dailyProgress(saved, midnight - 1), { date, normal: 5, review: 2 });
  assert.equal(dailyAllowance(saved, 'normal', midnight - 1), 0);
  assert.equal(dailyAllowance(saved, 'review', midnight - 1), 1);
  assert.equal(dailyAllowance(saved, 'normal', midnight), 4);
  saved.daily = { date, normal: 1, review: 0 };
  assert.equal(activitySummary(saved, date).getDay(date).total, 7);
});

test('history is bounded, excludes invalid dates and results, and strips unrelated fields', () => {
  const snapshot = plan();
  const value = { answered: 2, correct: 1, durationMs: 42, banks: ['not archived'] };
  snapshot.greHistory = Object.fromEntries(Array.from({ length: 370 }, (_, index) =>
    [new Date(Date.UTC(2028, 2, 1 - index)).toISOString().slice(0, 10), value]));
  Object.assign(snapshot.greHistory, {
    '2028-02-30': value, '2028-03-02': { ...value, correct: 3 },
    '2028-03-03': { ...value, durationMs: -1 }, '2028-03-04': { ...value, answered: 2.3 },
  });
  const saved = restore(snapshot);
  assert.equal(Object.keys(saved.greHistory).length, 366);
  assert.equal(Object.keys(saved.greHistory).at(-1), '2028-03-01');
  assert.deepEqual(saved.greHistory['2028-03-01'], { answered: 2, correct: 1, durationMs: 42 });
});

test('learning days merge the certificate, word history and latest GRE total without counting a day twice', () => {
  const snapshot = plan();
  snapshot.greGoal = 1;
  recordGreDaily(snapshot, attempt, midnight - 1);
  const record = evaluateCheckin(snapshot, 0, [], midnight - 1).buildCheckin();
  snapshot.checkins = { [record.date]: record };
  recordGreDaily(snapshot, attempt, midnight - 1);
  snapshot.history = { '2028-02-28': { normal: 1, review: 2 }, '2028-02-29': { normal: 5, review: 0 } };
  const summary = activitySummary(restore(snapshot), '2028-03-01');
  assert.equal(summary.streak, 2);
  assert.equal(summary.studyDays, 2);
  assert.equal(summary.recentDays.length, 7);
  const day = summary.recentDays.at(-2);
  assert.equal(day.answered, 2);
  assert.equal(day.total, 5);
  assert.equal(day.checkin.gre.answered, 1);
  assert.equal(checkinStreak(snapshot.checkins, '2028-03-01'), 2);
});

test('goals show only outstanding work and unlock once either plan is complete', () => {
  const snapshot = plan();
  snapshot.daily = { date: '2028-03-01', normal: 4, review: 2 };
  recordGreDaily(snapshot, attempt, midnight);
  const state = evaluateCheckin(snapshot, 10, [], midnight);
  assert.match(state.subtitle, /新学 1 词、复习 1 词.*再答 1 道 GRE/);
  assert.equal(state.eligible, false);
  snapshot.daily.normal++;
  assert.equal(evaluateCheckin(snapshot, 0, [], midnight).vocabDone, true);
  assert.equal(evaluateCheckin(snapshot, 10, [], midnight).eligible, false);
  snapshot.daily.review++;
  assert.equal(evaluateCheckin(snapshot, 10, [], midnight).eligible, true);
  const guest = { ...createSnapshot(), greGoal: 1 };
  assert.equal(evaluateCheckin(guest, 0, [], midnight).eligible, false);
  recordGreDaily(guest, attempt, midnight);
  const greOnly = evaluateCheckin(guest, 0, [], midnight);
  assert.equal(greOnly.eligible, true);
  assert.deepEqual(greOnly.buildCheckin().modes, ['gre']);
});

test('a long streak can outlive the retained certificates, but a gap still breaks it', () => {
  const checkins = Object.fromEntries(Array.from({ length: 366 }, (_, index) =>
    [new Date(Date.UTC(2028, 2, -index)).toISOString().slice(0, 10), { streak: 400 - index }]));
  assert.equal(checkinStreak(checkins, '2028-03-01'), 401);
  delete checkins['2028-02-28'];
  assert.equal(checkinStreak(checkins, '2028-03-01'), 2);
});

test('check-in excludes deleted quiz words before the next quiz visit and retains earned proof results', () => {
  const snapshot = plan();
  const date = '2028-03-01';
  snapshot.daily = { date, normal: 5, review: 0 };
  snapshot.decks.gre = { learnedToday: { date, ids: ['beta'] } };
  snapshot.quiz = { date, round: { queue: ['alpha', 'beta', 'gamma'], results: [true, false, true] } };
  const proof = evaluateCheckin(snapshot, 0, [], midnight).buildCheckin();
  assert.equal(proof.vocab.quizTotal, 1);
  assert.equal(proof.vocab.quizCorrect, 0);
  const withSamples = evaluateCheckin(snapshot, 0, readVocabulary('beta,乙'), midnight).buildCheckin();
  assert.equal(withSamples.vocab.quizTotal, proof.vocab.quizTotal);
  assert.equal(withSamples.vocab.quizCorrect, proof.vocab.quizCorrect);
  snapshot.decks = {};
  assert.equal(evaluateCheckin(snapshot, 0, [], midnight).buildCheckin().vocab.quizTotal, 0);
  snapshot.checkins = { [date]: proof };
  assert.deepEqual(evaluateCheckin(snapshot, 0, [], midnight).buildCheckin().vocab, proof.vocab);
});

test('a legacy certificate provides the starting total if the live GRE record was lost', () => {
  const snapshot = plan();
  snapshot.greGoal = 1;
  recordGreDaily(snapshot, attempt, midnight);
  const record = evaluateCheckin(snapshot, 0, [], midnight).buildCheckin();
  snapshot.checkins = { [record.date]: record };
  delete snapshot.greDaily;
  const next = recordGreDaily(snapshot, { ...attempt, correct: false }, midnight);
  assert.equal(next.answered, 2);
  assert.equal(next.correct, 1);
  assert.equal(record.gre.answered, 1);
  assert.equal(evaluateCheckin(snapshot, 0, [], midnight).canRefresh, true);
});
