import test from 'node:test';
import assert from 'node:assert/strict';
import { createSnapshot, parseSnapshot } from '../shared/study-snapshot.ts';
import { activitySummary } from '../client/src/app/activity.ts';
import { evaluateCheckin, recordSpeaking } from '../client/src/app/checkin.ts';
import { guestImport } from '../client/src/app/account-progress.ts';
import { answerOutcome, audioExtension, clock, parts, prompts, timing } from '../client/src/ielts/speaking.ts';
import { bindReader } from '../client/src/ielts/reader.ts';
import { startRecording } from '../client/src/ielts/recorder.ts';

test('IELTS reader waits for a local English voice and cancels speech on navigation', t => {
  const voices = [{ lang: 'en-US', localService: false }, { lang: 'zh-CN', localService: true }];
  let playing;
  const synth = Object.assign(new EventTarget(), {
    getVoices: () => voices, speak: utterance => { playing = utterance; }, cancel: () => { playing = undefined; },
  });
  globalThis.window = {
    speechSynthesis: synth,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
  };
  t.after(() => { delete globalThis.window; });
  const controller = new AbortController();
  const button = { textContent: '播放听力' };
  bindReader(button, {}, controller.signal, () => 'A short announcement.');
  assert.equal(button.hidden, true);
  voices.push({ lang: 'en-GB', localService: true });
  synth.dispatchEvent(new Event('voiceschanged'));
  assert.equal(button.hidden, false);
  button.onclick();
  assert.equal(playing.lang, 'en-GB');
  assert.equal(playing.text, 'A short announcement.');
  controller.abort();
  assert.equal(playing, undefined);
  assert.equal(button.textContent, '播放听力');
});

test('each topic supports all three parts and has a cue card', () => {
  const topics = new Set(prompts.map(p => p.topic));
  assert.equal(topics.size, 5);
  for (const topic of topics) {
    const set = prompts.filter(p => p.topic === topic);
    assert.deepEqual(set.map(p => p.part), [1, 1, 2, 3, 3]);
    assert.equal(set[2].cues.length, 4);
  }
  assert.equal(new Set(prompts.map(p => p.question)).size, prompts.length);
  assert.equal(parts[1].seconds, 120);
});

test('timer uses absolute elapsed seconds even after a delayed tick', () => {
  assert.deepEqual(timing(500, 60, 499), { elapsed: 0, left: 60 });
  assert.deepEqual(timing(500, 60, 60499), { elapsed: 59, left: 1 });
  assert.deepEqual(timing(500, 60, 60500), { elapsed: 60, left: 0 });
  assert.deepEqual(timing(500, 60, 600000), { elapsed: 60, left: 0 });
  assert.equal(clock(120), '02:00');
  assert.equal(clock(9), '00:09');
  assert.equal(audioExtension('audio/mp4;codecs=mp4a.40.2'), 'm4a');
  assert.equal(audioExtension('audio/webm;codecs=opus'), 'webm');
});

test('timed and recorded answers cross the threshold at 10 seconds and exclude interrupted or missing audio', () => {
  const start = 60_000;
  const elapsed = delta => timing(start, 30, start + delta).elapsed;
  const audio = new Blob(['recording']);
  for (const recording of [true, false]) {
    const blob = recording ? audio : undefined;
    assert.equal(answerOutcome(elapsed(9_999), recording, false, blob).counted, false);
    assert.equal(answerOutcome(elapsed(10_000), recording, false, blob).counted, true);
    assert.equal(answerOutcome(elapsed(45_000), recording, false, blob).counted, true);
  }
  assert.deepEqual(answerOutcome(30, true, true, audio), { counted: false, missing: false });
  assert.deepEqual(answerOutcome(30, true, false), { counted: false, missing: true });
  assert.deepEqual(answerOutcome(30, true, false, new Blob()), { counted: false, missing: true });
});

test('cancelled permission releases any stream granted later without starting a recording', async () => {
  const controller = new AbortController();
  let stopped = 0;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
    getUserMedia: async () => ({ getTracks: () => [{ stop() { stopped++; } }] }),
  } });
  try {
    const pending = startRecording(controller.signal, () => assert.fail());
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(stopped, 1);
  } finally { delete navigator.mediaDevices; }
});

test('speaking check-ins require an answer and respect the plan timezone, history and subsequent updates', () => {
  const snapshot = createSnapshot();
  snapshot.plan = { timeZone: 'Asia/Shanghai', newWords: 5, reviews: 3, mode: 'text' };
  const now = Date.parse('2028-02-29T15:59:59Z');
  const state = () => evaluateCheckin(snapshot, 0, [], now);
  for (const n of [0, 9, -1, NaN, Infinity]) assert.equal(recordSpeaking(snapshot, n, now), false);
  assert.equal(state().eligible, false);
  assert.equal(recordSpeaking(snapshot, 10, now), true);
  assert.equal(state().eligible, true);
  const proof = state().buildCheckin();
  assert.deepEqual(proof.modes, ['speaking']);
  snapshot.checkins = { [proof.date]: proof };
  assert.equal(state().canRefresh, false);
  recordSpeaking(snapshot, 30, now);
  assert.equal(state().canRefresh, true);
  assert.equal(evaluateCheckin(snapshot, 0, [], now + 1000).eligible, false);
  const saved = parseSnapshot(JSON.stringify(snapshot));
  assert.deepEqual(saved.checkins[proof.date], proof);
  assert.deepEqual(saved.speakingHistory, { '2028-02-29': 2 });
  const activity = activitySummary(saved, '2028-03-01');
  assert.equal(activity.studyDays, 1);
  assert.equal(activity.getDay('2028-02-29').speaking, 2);
});

test('only positive numeric counts on valid dates survive account import', () => {
  const snapshot = createSnapshot();
  snapshot.speakingHistory = { '2028-02-30': 2, '2028-02-28': 3, nope: 4, '2028-02-27': { note: 'private' }, '2028-02-26': 0 };
  const saved = parseSnapshot(JSON.stringify(snapshot));
  assert.deepEqual(saved.speakingHistory, { '2028-02-28': 3 });
  assert.ok(guestImport(createSnapshot(), saved));
  assert.equal(guestImport(saved, saved), null);
});
