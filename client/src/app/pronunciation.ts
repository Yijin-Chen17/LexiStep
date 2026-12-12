import { element } from '../dom.ts';

const preference = 'lexistep.autoRead';
let autoRead = true;
try { autoRead = localStorage.getItem(preference) !== 'off'; } catch { /* Use the in-memory preference. */ }

let active: SpeechSynthesisUtterance | undefined;
let playingButton: HTMLButtonElement | undefined;
let currentTerm = '';

function clearPlayback() {
  active = undefined;
  playingButton?.classList.remove('is-playing');
  playingButton = undefined;
}

export function stopPronunciation() {
  currentTerm = '';
  if (!active) return;
  clearPlayback();
  window.speechSynthesis.cancel();
}

export function canPronounce() {
  return !!window.speechSynthesis && !!window.SpeechSynthesisUtterance;
}

export function attachPronunciation(title: HTMLElement, term: string, returnFocus?: HTMLElement) {
  const panel = document.createElement('div');
  panel.className = 'pronunciation';
  title.after(panel);
  if (!canPronounce()) {
    panel.textContent = '当前浏览器不支持语音朗读';
    return;
  }
  panel.innerHTML = `<button type="button" class="text-button"><svg aria-hidden="true"><use href="#i-volume"/></svg>播放发音</button>
    <label><input type="checkbox">自动朗读</label><span role="status"></span>`;
  const play = element<HTMLButtonElement>(panel, 'button');
  const toggle = element<HTMLInputElement>(panel, 'input');
  const status = element(panel, '[role="status"]');
  toggle.checked = autoRead;

  function speak() {
    stopPronunciation();
    currentTerm = term;
    status.textContent = '';
    const synth = window.speechSynthesis;
    try {
      const utterance = new SpeechSynthesisUtterance(term);
      const english = synth.getVoices().filter((voice) => /^en([-_]|$)/i.test(voice.lang));
      const voice = english.find((voice) => voice.localService && /^en[-_]US$/i.test(voice.lang))
        ?? english.find((voice) => voice.localService) ?? english[0];
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang ?? 'en-US';
      utterance.rate = 0.9;
      active = utterance;
      playingButton = play;
      utterance.onstart = () => {
        if (active === utterance) play.classList.add('is-playing');
      };
      utterance.onend = () => {
        if (active !== utterance) return;
        clearPlayback();
      };
      utterance.onerror = (event) => {
        if (active !== utterance) return;
        clearPlayback();
        status.textContent = event.error === 'not-allowed' ? '请点击播放发音以启用朗读。' : '发音失败，请检查设备上的英语语音包后重试。';
      };
      synth.speak(utterance);
    } catch {
      clearPlayback();
      status.textContent = '发音暂时不可用，请重试。';
    }
  }

  play.onclick = () => {
    speak();
    const target = returnFocus ?? document.querySelector<HTMLInputElement>('#answer');
    if (!target?.hidden) target?.focus({ preventScroll: true });
  };
  toggle.onchange = () => {
    autoRead = toggle.checked;
    try { localStorage.setItem(preference, autoRead ? 'on' : 'off'); } catch { /* Keep using this page's preference. */ }
    if (autoRead) speak();
    else {
      stopPronunciation();
      status.textContent = '';
    }
  };
  if (term !== currentTerm) {
    if (autoRead && !document.hidden) speak();
    else {
      stopPronunciation();
      currentTerm = term;
    }
  }
}

window.addEventListener('pagehide', stopPronunciation);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && active) stopPronunciation();
});
