import { element } from '../dom.ts';
import { pronunciationVoices, selectPronunciationVoice } from './pronunciation-voices.ts';

const catalogUrl = new URL('./pronunciation-recordings.json', import.meta.url);

type Source = 'youdao' | 'recording' | 'system';
type Recording = [media: string, file: string, artist: string, license: string, licensePath: string, accent: string];

function readPreference(key: string) {
  try { return localStorage.getItem(`lexistep.${key}`); } catch { return null; }
}

function writePreference(key: string, value: string) {
  try { localStorage.setItem(`lexistep.${key}`, value); } catch { /* Keep the in-memory preference. */ }
}

let autoRead = readPreference('autoRead') !== 'off';
function preferredSource(value: string | null): Source {
  return value === 'recording' || value === 'system' ? value : 'youdao';
}

let source = preferredSource(readPreference('pronunciationSource'));
let voiceURI = readPreference('pronunciationVoice') ?? '';
const speeds = [0.85, 1, 1.1];
const savedRate = Number(readPreference('pronunciationRate'));
let rate = speeds.includes(savedRate) ? savedRate : 1;

let catalog: Record<string, Recording> | undefined;
let catalogReady: Promise<void> | undefined;

function loadCatalog() {
  return catalogReady ??= fetch(catalogUrl).then((response) => {
    if (!response.ok) throw new Error('Unable to load pronunciation catalog');
    return response.json();
  }).then((data) => { catalog = data; }).catch(() => { catalogReady = undefined; });
}

export function preloadPronunciation() {
  if (source !== 'system' && typeof Audio === 'function') void loadCatalog();
}

function findRecording(term: string) {
  const id = term.normalize('NFKC').toLowerCase();
  return catalog && Object.hasOwn(catalog, id) ? catalog[id] : undefined;
}

function canSpeak() {
  return !!window.speechSynthesis && !!window.SpeechSynthesisUtterance;
}

export function canPronounce() {
  return typeof Audio === 'function' || canSpeak();
}

function englishVoices() {
  return canSpeak() ? pronunciationVoices(window.speechSynthesis.getVoices()) : [];
}

let loadingVoices: Promise<SpeechSynthesisVoice[]> | undefined;

function waitForVoices() {
  const voices = englishVoices();
  if (voices.length || !canSpeak()) return voices;
  return loadingVoices ??= new Promise((resolve) => {
    const synth = window.speechSynthesis;
    function finish() {
      window.clearTimeout(timer);
      synth.removeEventListener('voiceschanged', onChange);
      loadingVoices = undefined;
      resolve(englishVoices());
    }
    function onChange() {
      if (englishVoices().length) finish();
    }
    const timer = window.setTimeout(finish, 600);
    synth.addEventListener('voiceschanged', onChange);
  });
}


let currentTerm = '';
let playbackId = 0;
let cancelPlayback: (() => void) | undefined;

function stopPlayback() {
  playbackId++;
  const cancel = cancelPlayback;
  cancelPlayback = undefined;
  cancel?.();
}

export function stopPronunciation() {
  currentTerm = '';
  stopPlayback();
}

function showSettings(panel: HTMLElement, term: string, preview: (source: Source, status: HTMLElement) => void) {
  const dialog = document.createElement('dialog');
  dialog.className = 'pronunciation-settings';
  dialog.setAttribute('aria-labelledby', 'pronunciation-title');
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="pronunciation-title">发音设置</h2>
    <button type="button" class="text-button" data-close>完成</button></div>
    <div class="pronunciation-fields">
      <label>发音来源<select name="source"><option value="youdao">优先有道词典</option>
        <option value="recording">优先 Wikimedia 录音</option><option value="system">仅用系统语音</option></select></label>
      <label>系统音色<select name="voice"></select></label>
      <label>语速<select name="rate"><option value="0.85">慢速</option>
        <option value="1">原速</option><option value="1.1">稍快</option></select></label>
    </div>
    <p class="pronunciation-help">有道发音需要联网，播放时浏览器会向有道查询当前英文词。音频不可用时依次尝试 Wikimedia 录音和系统语音。设置会保存在此浏览器。</p>
    <p class="pronunciation-credit"></p>
    <div class="gre-actions"><button type="button" class="primary-button" data-preview>试听当前词</button></div>
    <p class="pronunciation-preview-status" role="status"></p>`;
  const sourceSelect = element<HTMLSelectElement>(dialog, '[name="source"]');
  const voiceSelect = element<HTMLSelectElement>(dialog, '[name="voice"]');
  const speedSelect = element<HTMLSelectElement>(dialog, '[name="rate"]');
  const listen = element<HTMLButtonElement>(dialog, '[data-preview]');
  const credit = element(dialog, '.pronunciation-credit');
  const previewStatus = element(dialog, '.pronunciation-preview-status');
  function selectPreview(chosen: Source) {
    preview(chosen, previewStatus);
  }

  function refreshVoices() {
    const voices = englishVoices();
    const preferred = selectPronunciationVoice(voices, voiceURI);
    voiceSelect.replaceChildren(new Option(preferred ? `自动选择（${preferred.name}）` : '自动选择', ''));
    for (const voice of voices) voiceSelect.add(new Option(`${voice.name} · ${voice.lang}`, voice.voiceURI));
    voiceSelect.value = voices.some((voice) => voice.voiceURI === voiceURI) ? voiceURI : '';
    voiceSelect.disabled = !voices.length;
    if (!voices.length) voiceSelect.options[0].text = '暂未找到英语音色';
  }

  function refreshSource() {
    const recording = findRecording(term);
    credit.replaceChildren();
    credit.hidden = source === 'system' || (source === 'youdao' && !recording);
    if (credit.hidden) return;
    if (!recording) {
      credit.textContent = '当前词暂无真人录音。';
      return;
    }
    const [, file, artist, license, licensePath] = recording;
    credit.append(`${source === 'youdao' ? '备用录音作者' : '录音作者'} ${artist} · `);
    for (const [label, href] of [[license, `https://creativecommons.org${licensePath}`], ['查看原始录音', `https://commons.wikimedia.org${file}`]]) {
      const link = document.createElement('a');
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = label;
      credit.append(link, ' ');
    }
  }

  sourceSelect.value = source;
  speedSelect.value = String(rate);
  refreshVoices();
  refreshSource();
  void loadCatalog().then(() => { if (dialog.open) refreshSource(); });
  const synth = canSpeak() ? window.speechSynthesis : undefined;
  synth?.addEventListener('voiceschanged', refreshVoices);
  sourceSelect.onchange = () => {
    stopPlayback();
    previewStatus.textContent = '';
    source = preferredSource(sourceSelect.value);
    writePreference('pronunciationSource', source);
    refreshSource();
  };
  voiceSelect.onchange = () => {
    stopPlayback();
    voiceURI = voiceSelect.value;
    writePreference('pronunciationVoice', voiceURI);
    // Preview the selected system voice even when recordings take priority.
    selectPreview('system');
  };
  speedSelect.onchange = () => {
    stopPlayback();
    previewStatus.textContent = '';
    rate = Number(speedSelect.value);
    writePreference('pronunciationRate', speedSelect.value);
  };
  listen.onclick = () => selectPreview(source);
  element(dialog, '[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    stopPlayback();
    synth?.removeEventListener('voiceschanged', refreshVoices);
    dialog.remove();
  }, { once: true });
  panel.append(dialog);
  dialog.showModal();
}

export function attachPronunciation(title: HTMLElement, term: string, returnFocus?: HTMLElement) {
  const panel = document.createElement('div');
  panel.className = 'pronunciation';
  title.after(panel);
  if (!canPronounce()) {
    panel.textContent = '当前浏览器不支持音频播放或系统朗读';
    return;
  }
  panel.innerHTML = `<button type="button" class="text-button" data-play><svg aria-hidden="true"><use href="#i-volume"/></svg>播放发音</button>
    <label><input type="checkbox">自动朗读</label>
    <button type="button" class="text-button pronunciation-options" data-settings>发音设置</button>
    <span class="pronunciation-source" hidden></span><span role="status" class="pronunciation-status"></span>`;
  const play = element<HTMLButtonElement>(panel, '[data-play]');
  const toggle = element<HTMLInputElement>(panel, 'input');
  const status = element(panel, '.pronunciation-status');
  const sourceLabel = element(panel, '.pronunciation-source');
  toggle.checked = autoRead;
  preloadPronunciation();

  function updateLabel(label: string, title = '') {
    sourceLabel.textContent = label;
    sourceLabel.title = title;
    sourceLabel.hidden = !label;
  }

  async function speak(chosen: Source = source, message = status) {
    stopPlayback();
    currentTerm = term;
    const id = playbackId;
    const isCurrent = () => id === playbackId && panel.isConnected;
    message.textContent = '';
    updateLabel('');

    function clear() {
      play.classList.remove('is-playing');
      if (id === playbackId) cancelPlayback = undefined;
    }

    let audioFailed = false;
    let gestureNeeded = false;

    async function tryAudio(url: string, mime: string, label: string, detail: string, fallback: Source) {
      const audio = new Audio();
      if (!audio.canPlayType(mime)) {
        audioFailed = true;
        return false;
      }
      audio.src = url;
      audio.playbackRate = rate;
      audio.onended = () => { if (isCurrent()) clear(); };

      function stopAudio() {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        clear();
      }
      cancelPlayback = stopAudio;
      let timeout: number | undefined;
      try {
        await Promise.race([
          audio.play(),
          new Promise<never>((_, reject) => {
            timeout = window.setTimeout(() => reject(new Error('Audio loading timed out')), 2200);
          }),
        ]);
        if (!isCurrent()) return false;
        updateLabel(label, detail);
        if (message !== status) message.textContent = `试听来源 · ${label}`;
        if (!audio.ended) play.classList.add('is-playing');
        audio.onerror = () => { if (isCurrent()) void speak(fallback, message); };
        return true;
      } catch (error) {
        if (isCurrent()) {
          audioFailed = true;
          gestureNeeded ||= error instanceof DOMException && error.name === 'NotAllowedError';
          stopAudio();
        }
        return false;
      } finally {
        window.clearTimeout(timeout);
      }
    }

    if (chosen === 'youdao' && typeof Audio === 'function') {
      const query = new URLSearchParams({ type: '0', audio: term.normalize('NFKC').trim() });
      if (await tryAudio(`https://dict.youdao.com/dictvoice?${query}`, 'audio/mpeg', '有道词典', '有道词典单词发音', 'recording')) return;
    }

    if (isCurrent() && chosen !== 'system' && typeof Audio === 'function') {
      if (!catalog) await loadCatalog();
      if (!isCurrent()) return;
      const recording = findRecording(term);
      if (recording) {
        const [path, , artist, license, , accent] = recording;
        const mime = /\.(oga|ogg)$/i.test(path) ? 'audio/ogg' : /\.wav$/i.test(path) ? 'audio/wav' : 'audio/mpeg';
        const accentName: Record<string, string> = { us: '美式', uk: '英式', au: '澳式', ca: '加式' };
        const label = accentName[accent] ? `真人录音 · ${accentName[accent]}` : '真人录音';
        if (await tryAudio(`https://upload.wikimedia.org${path}`, mime, label, `${artist} · ${license} · Wikimedia Commons`, 'system')) return;
      }
    }

    if (!isCurrent()) return;
    const voiceList = waitForVoices();
    const voices = Array.isArray(voiceList) ? voiceList : await voiceList;
    if (!isCurrent()) return;
    const voice = selectPronunciationVoice(voices, voiceURI);
    if (!voice) {
      message.textContent = gestureNeeded ? '请点「播放发音」启用音频。'
        : audioFailed ? '在线音频暂不可用，也没有找到英语音色。'
        : '没有可用的发音。可在设备设置中添加英语语音。';
      return;
    }
    const synth = window.speechSynthesis;
    try {
      const utterance = new SpeechSynthesisUtterance(term);
      utterance.voice = voice;
      utterance.lang = voice.lang.replace(/_/g, '-');
      utterance.rate = rate;
      utterance.onstart = () => {
        if (!isCurrent()) return;
        updateLabel(audioFailed ? '系统语音 · 在线音频暂不可用' : '系统语音', `${voice.name} · ${voice.lang}`);
        if (message !== status) message.textContent = `试听音色 · ${voice.name}`;
        play.classList.add('is-playing');
      };
      utterance.onend = () => { if (isCurrent()) clear(); };
      utterance.onerror = (event) => {
        if (!isCurrent()) return;
        clear();
        if (event.error === 'canceled' || event.error === 'interrupted') return;
        message.textContent = event.error === 'not-allowed' ? '请点「播放发音」启用音频。' : '系统语音播放失败，请在发音设置中切换音色。';
      };
      cancelPlayback = () => {
        synth.cancel();
        clear();
      };
      synth.speak(utterance);
    } catch {
      clear();
      message.textContent = '系统语音暂不可用。';
    }
  }

  play.onclick = () => {
    void speak();
    const target = returnFocus ?? document.querySelector<HTMLInputElement>('#answer');
    if (!target?.hidden) target?.focus({ preventScroll: true });
  };
  toggle.onchange = () => {
    autoRead = toggle.checked;
    writePreference('autoRead', autoRead ? 'on' : 'off');
    if (autoRead) void speak();
    else {
      stopPlayback();
      status.textContent = '';
    }
  };
  element(panel, '[data-settings]').onclick = () => {
    showSettings(panel, term, (chosen, previewStatus) => void speak(chosen, previewStatus));
  };
  if (term !== currentTerm) {
    if (autoRead && !document.hidden) void speak();
    else {
      stopPronunciation();
      currentTerm = term;
    }
  }
}

window.addEventListener('pagehide', stopPronunciation);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPronunciation();
});
