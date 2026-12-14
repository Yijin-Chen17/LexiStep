// Some macOS voices in the English list are effects or intentionally robotic.
const effectVoices = new Set([
  'albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos', 'deranged',
  'fred', 'good news', 'hysterical', 'jester', 'junior', 'kathy', 'organ', 'princess',
  'ralph', 'superstar', 'trinoids', 'whisper', 'wobble', 'zarvox',
]);

export function pronunciationVoices(voices: SpeechSynthesisVoice[]) {
  return voices.filter((voice) =>
    /^en([-_]|$)/i.test(voice.lang) && !effectVoices.has(voice.name.toLowerCase()));
}

export function selectPronunciationVoice(voices: SpeechSynthesisVoice[], voiceURI: string) {
  const us = voices.filter((voice) => /^en[-_]us$/i.test(voice.lang));
  const local = voices.filter((voice) => voice.localService);
  return voices.find((voice) => voice.voiceURI === voiceURI)
    ?? us.find((voice) => voice.localService && /premium|enhanced|natural/i.test(voice.name))
    ?? us.find((voice) => voice.localService && voice.default)
    ?? us.find((voice) => voice.name === 'Samantha' && voice.localService)
    ?? us.find((voice) => voice.localService)
    ?? local.find((voice) => voice.default)
    ?? local[0] ?? us[0] ?? voices[0];
}
