import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pronunciationVoices, selectPronunciationVoice } from '../client/src/app/pronunciation-voices.ts';

function voice(name, lang = 'en-US', localService = true, isDefault = false) {
  return { name, lang, localService, default: isDefault, voiceURI: name };
}

test('default pronunciation skips English effect voices and uses a normal local voice', () => {
  const voices = pronunciationVoices([
    voice('Albert', 'en-US', true, true), voice('Bells'), voice('Boing'),
    voice('Tingting', 'zh-CN', true, true), voice('Daniel', 'en-GB'), voice('Samantha'),
  ]);
  assert.deepEqual(voices.map(({ name }) => name), ['Daniel', 'Samantha']);
  assert.equal(selectPronunciationVoice(voices, '').name, 'Samantha');
  assert.equal(selectPronunciationVoice(voices, 'Daniel').name, 'Daniel');
  assert.equal(selectPronunciationVoice(voices, 'Albert').name, 'Samantha');
  assert.equal(selectPronunciationVoice(pronunciationVoices([voice('Bells')]), ''), undefined);
});

test('default pronunciation prefers a higher quality local American voice when available', () => {
  const voices = pronunciationVoices([
    voice('Samantha'), voice('Alex (Enhanced)'), voice('New voice (Natural)', 'en-US', false),
  ]);
  assert.equal(selectPronunciationVoice(voices, '').name, 'Alex (Enhanced)');
});
