// Use only voices installed on this device, including for imported passages.
export function bindReader(button: HTMLButtonElement, message: HTMLElement, signal: AbortSignal,
  text: () => string, beforePlay?: () => void) {
  const synth = window.speechSynthesis;
  const label = button.textContent;
  let utterance: SpeechSynthesisUtterance | undefined;
  function stop() {
    if (!utterance) return;
    utterance = undefined;
    synth.cancel();
    button.textContent = label;
  }
  if (synth && window.SpeechSynthesisUtterance) {
    const localVoice = () => synth.getVoices().find(v => v.localService && /^en([-_]|$)/i.test(v.lang));
    const checkVoices = () => { button.hidden = !localVoice(); };
    synth.addEventListener('voiceschanged', checkVoices, { signal });
    signal.addEventListener('abort', stop, { once: true });
    checkVoices();
    button.onclick = () => {
      if (utterance) return stop();
      const voice = localVoice();
      const passage = text();
      if (!voice || !passage) return;
      beforePlay?.();
      const reading = new window.SpeechSynthesisUtterance(passage);
      reading.voice = voice;
      reading.lang = voice.lang;
      const finish = (event: Event) => {
        if (reading !== utterance) return;
        utterance = undefined;
        button.textContent = label;
        if (event.type === 'error') message.textContent = '本地英文朗读不可用，请检查系统语音设置。仍可直接作答。';
      };
      reading.onend = reading.onerror = finish;
      utterance = reading;
      button.textContent = '停止';
      synth.speak(reading);
    };
  } else button.hidden = true;
  return stop;
}
