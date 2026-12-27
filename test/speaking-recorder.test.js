import assert from 'node:assert/strict';
import test from 'node:test';
import { microphoneError, startRecording } from '../client/src/ielts/recorder.ts';

function recorderFixture(t) {
  const fixture = { requests: 0, stoppedTracks: 0, stops: 0, results: [] };
  const tracks = [{ stop() { fixture.stoppedTracks++; } }];
  const devices = {
    async getUserMedia() {
      fixture.requests++;
      return { getTracks: () => tracks };
    },
  };
  class Recorder {
    constructor() { fixture.recorder = this; }
    mimeType = 'audio/webm';
    state = 'inactive';
    start() { this.state = 'recording'; }
    stop() { fixture.stops++; this.state = 'inactive'; }
    data(text) { this.ondataavailable({ data: new Blob([text]) }); }
  }
  for (const [target, key, value] of [[navigator, 'mediaDevices', devices], [globalThis, 'MediaRecorder', Recorder]]) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(target, key, descriptor) : delete target[key]);
  }
  fixture.controller = new AbortController();
  fixture.start = () => startRecording(fixture.controller.signal, (...args) => fixture.results.push(args));
  return fixture;
}

test('normal stop releases the mic immediately, then saves all chunks exactly once', async t => {
  const f = recorderFixture(t);
  const stop = await f.start();
  f.recorder.data('');
  f.recorder.data('first');
  stop();
  stop();
  assert.equal(f.stops, 1);
  assert.equal(f.stoppedTracks, 1);
  assert.equal(f.results.length, 0);
  f.recorder.data('-last');
  f.recorder.onstop();
  f.recorder.onstop();
  f.controller.abort();
  assert.equal(f.stoppedTracks, 1);
  assert.equal(f.results.length, 1);
  const [[audio, interrupted]] = f.results;
  assert.equal(interrupted, false);
  assert.equal(audio.type, 'audio/webm');
  assert.equal(await audio.text(), 'first-last');
});

test('an interrupted stream retains playable partial audio but cannot qualify via a late timer stop', async t => {
  const f = recorderFixture(t);
  const stop = await f.start();
  f.recorder.state = 'inactive';
  stop();
  f.recorder.data('partial');
  f.recorder.onstop();
  assert.equal(f.stops, 0);
  assert.equal(f.stoppedTracks, 1);
  assert.equal(f.results[0][1], true);
  assert.equal(await f.results[0][0].text(), 'partial');
});

test('recorder stop failures and later error/stop events release the track and report a single failed attempt', async t => {
  const f = recorderFixture(t);
  const stop = await f.start();
  f.recorder.stop = () => { throw new DOMException('device unavailable', 'InvalidStateError'); };
  stop();
  assert.equal(f.stoppedTracks, 1);
  assert.deepEqual(f.results, [[undefined, true]]);
  f.recorder.onerror();
  f.recorder.onstop();
  assert.deepEqual(f.results, [[undefined, true]]);
});

test('the recorder error path does not depend on a follow-up stop event', async t => {
  const f = recorderFixture(t);
  await f.start();
  f.recorder.onerror();
  assert.equal(f.stoppedTracks, 1);
  assert.deepEqual(f.results, [[undefined, true]]);
});

test('aborting an active recording discards late data and an aborted page never requests the mic again', async t => {
  const f = recorderFixture(t);
  await f.start();
  f.controller.abort();
  f.recorder.data('discard');
  f.recorder.onstop();
  assert.deepEqual(f.results, []);
  assert.equal(f.stoppedTracks, 1);
  await assert.rejects(f.start(), { name: 'AbortError' });
  assert.equal(f.requests, 1);
});

test('permissions, missing hardware and startup failures give separate feedback and release acquired streams', async t => {
  const f = recorderFixture(t);
  MediaRecorder.prototype.start = () => { throw new DOMException('busy', 'NotReadableError'); };
  await assert.rejects(f.start(), { name: 'NotReadableError' });
  assert.equal(f.stoppedTracks, 1);
  assert.match(microphoneError(new DOMException('', 'NotAllowedError')), /权限/);
  assert.match(microphoneError(new DOMException('', 'NotFoundError')), /没有找到/);
  assert.match(microphoneError(new DOMException('', 'NotReadableError')), /设备/);
});
