import '../../styles/speaking.css';
import { element, downloadBlob } from '../dom.ts';
import { answerOutcome, audioExtension, clock, parts, prompts, timing } from './speaking.ts';
import type { Prompt } from './speaking.ts';
import { loadAttempts, saveAttempt, deleteAttempt, updateNote, loadAudio } from './history.ts';
import type { Attempt } from './history.ts';
import { micUnavailable, microphoneError, startRecording } from './recorder.ts';

interface Context {
  owner: string;
  signal: AbortSignal;
  completed: () => number;
  record: (seconds: number) => void;
}

export async function mountSpeaking(view: HTMLElement, ctx: Context) {
  const { owner, signal } = ctx;
  let attempts: Attempt[] = [];
  let loadFailed = false;
  try { attempts = await loadAttempts(owner); }
  catch { loadFailed = true; }
  if (signal.aborted) return;
  view.innerHTML = `<div class="hub-page speaking">
    <header class="sp-head"><div><p>IELTS · SPEAKING</p><h1>雅思口语</h1></div>
      <a class="outline-button" href="#home" id="sp-progress"></a></header>
    <div class="sp-parts" role="group" aria-label="练习部分">
      ${parts.map((part, i) => `<button type="button"><b>Part ${i + 1}</b> ${part.name}</button>`).join('')}
    </div>
    <div class="sp-grid">
      <section class="sp-panel sp-prompt">
        <div class="sp-controls"><select id="sp-question" aria-label="选择题卡"></select>
          <button class="text-button" id="sp-listen" hidden>听题</button>
          <button class="text-button" id="sp-next">换一题 →</button></div>
        <h2 lang="en"></h2><ul lang="en"></ul>
        <textarea id="sp-custom" rows="4" maxlength="1200" aria-label="自定义题目" placeholder="在这里输入或粘贴你想练习的题目"></textarea>
        <p id="sp-tip"></p>
        <textarea id="sp-outline" rows="3" maxlength="600" aria-label="准备提纲" placeholder="写下提纲或关键词，换题后清空"></textarea>
      </section>
      <section class="sp-panel sp-timer" aria-label="练习计时">
        <span id="sp-phase" role="status"></span><strong role="timer" id="sp-clock"></strong>
        <progress id="sp-bar" aria-label="剩余时间"></progress>
        <label>作答时长 <select id="sp-limit" aria-label="作答时长"></select></label>
        <button class="outline-button" id="sp-prepare">准备 1 分钟</button>
        <button class="primary-button" id="sp-record"><svg aria-hidden="true"><use href="#i-mic"/></svg>开始录音</button>
        <button class="text-button" id="sp-timed">只计时，不录音</button>
        <button class="primary-button" id="sp-stop"></button>
        <p id="sp-message" role="status"></p>
      </section>
    </div>
    <p class="sp-policy">每次作答满 10 秒可回首页打卡。录音、题目和备注仅存当前浏览器，登录后仅同步每日达标次数。请先下载重要录音，再清理站点数据。</p>
    <section class="sp-panel sp-history">
      <div class="sp-controls"><h2>回听与复盘</h2><label><input type="checkbox" id="sp-filter"> 只看本题</label></div>
      <p id="sp-size"></p><p id="sp-warning" role="alert"></p>
      <div id="sp-list"></div><button id="sp-more" class="text-button">显示更多</button>
    </section>
  </div>`;
  const root = element(view, '.speaking');
  const button = (name: string) => element<HTMLButtonElement>(root, '#sp-' + name);
  const select = (name: string) => element<HTMLSelectElement>(root, '#sp-' + name);
  const question = select('question');
  const limit = select('limit');
  const custom = element<HTMLTextAreaElement>(root, '#sp-custom');
  const outline = element<HTMLTextAreaElement>(root, '#sp-outline');
  const partButtons = [...root.querySelectorAll<HTMLButtonElement>('.sp-parts button')];
  const prepare = button('prepare');
  const listen = button('listen');
  const record = button('record');
  const timed = button('timed');
  const stop = button('stop');
  const phase = element(root, '#sp-phase');
  const message = element(root, '#sp-message');
  const warning = element(root, '#sp-warning');
  const bar = element<HTMLProgressElement>(root, '#sp-bar');
  const filter = element<HTMLInputElement>(root, '#sp-filter');
  const list = element(root, '#sp-list');
  const temporary = new Map<string, Blob | undefined>();
  const noteDrafts = new Map<string, string>();
  const urls = new Map<string, string>();
  let current = prompts[0];
  let visible = 5;
  let timer: number | undefined;
  let started = 0;
  let duration = 0;
  let mode: 'ready' | 'preparing' | 'requesting' | 'answering' | 'finishing' = 'ready';
  let mic: AbortController | undefined;
  let stopRecording: (() => void) | undefined;
  let elapsed = 0;
  let utterance: SpeechSynthesisUtterance | undefined;

  function stopReading() {
    if (!utterance) return;
    utterance = undefined;
    window.speechSynthesis.cancel();
    listen.textContent = '听题';
  }
  if (window.speechSynthesis && window.SpeechSynthesisUtterance) {
    const synth = window.speechSynthesis;
    const localVoice = () => synth.getVoices().find(v => v.localService && /^en([-_]|$)/i.test(v.lang));
    const checkVoices = () => { listen.hidden = !localVoice(); };
    synth.addEventListener('voiceschanged', checkVoices, { signal });
    checkVoices();
    listen.onclick = () => {
      if (utterance) return stopReading();
      const voice = localVoice();
      if (!voice || !current.question) return;
      list.querySelectorAll('audio').forEach(audio => audio.pause());
      const reading = new SpeechSynthesisUtterance(current.question);
      reading.voice = voice;
      reading.lang = voice.lang;
      const finishReading = (event: Event) => {
        if (reading !== utterance) return;
        utterance = undefined;
        listen.textContent = '听题';
        if (event.type === 'error') message.textContent = '本地英文朗读不可用，请检查系统语音设置。仍可直接作答。';
      };
      reading.onend = reading.onerror = finishReading;
      utterance = reading;
      listen.textContent = '停止';
      synth.speak(reading);
    };
  }

  function daily() {
    const count = ctx.completed();
    element(root, '#sp-progress').textContent = count ? `今日达标 ${count} 次 · 去首页打卡` : '今日目标 · 作答 10 秒';
  }

  function drawTime(left: number, total: number) {
    element(root, '#sp-clock').textContent = clock(left);
    bar.max = total;
    bar.value = left;
  }

  function controls() {
    const busy = mode !== 'ready';
    root.classList.toggle('sp-active', busy);
    for (const control of [...partButtons, question, custom, limit, listen, button('next')]) control.disabled = busy;
    for (const control of list.querySelectorAll<HTMLButtonElement>('.sp-retry, .sp-play')) control.disabled = busy;
    list.querySelectorAll('audio').forEach(audio => {
      if (busy) audio.pause();
      audio.controls = !busy;
    });
    prepare.hidden = busy || current.part !== 2;
    record.hidden = timed.hidden = busy;
    record.disabled = !!micUnavailable();
    stop.hidden = !busy;
    stop.disabled = mode === 'finishing';
    stop.textContent = mode === 'preparing' ? '结束准备' : mode === 'requesting' ? '取消授权等待' : '结束作答';
    phase.textContent = { ready: '准备就绪', preparing: '准备中', requesting: '等待麦克风授权',
      answering: mic ? '● 正在录音' : '正在作答 · 仅计时', finishing: '正在保存' }[mode];
    phase.classList.toggle('is-recording', mode === 'answering' && !!mic);
    if (!busy) drawTime(+limit.value, +limit.value);
  }

  function showPrompt(prompt: Prompt) {
    stopReading();
    current = prompt;
    const index = prompts.indexOf(prompt);
    partButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(i + 1 === prompt.part)));
    question.replaceChildren();
    prompts.forEach((item, i) => {
      if (item.part === prompt.part) question.add(new Option(`${question.length + 1}. ${item.topic}`, String(i)));
    });
    question.add(new Option('自定义题目', '-1'));
    question.value = String(index);
    custom.hidden = index !== -1;
    custom.value = custom.hidden ? '' : prompt.question;
    element(root, '.sp-prompt h2').textContent = custom.hidden ? prompt.question : '';
    const cues = element(root, '.sp-prompt ul');
    cues.replaceChildren();
    for (const cue of prompt.cues ?? []) {
      const li = document.createElement('li');
      li.textContent = cue;
      cues.append(li);
    }
    outline.hidden = prompt.part !== 2;
    outline.value = '';
    element(root, '#sp-tip').textContent = parts[prompt.part - 1].tip;
    limit.replaceChildren(...[30, 45, 60, 90, 120, 180].map(n => new Option(clock(n), String(n))));
    limit.value = String(parts[prompt.part - 1].seconds);
    message.textContent = micUnavailable() || '到时自动结束，离开本页会丢弃未结束的作答。';
    controls();
    if (filter.checked) renderHistory();
  }

  partButtons.forEach((b, i) => b.onclick = () => {
    if (current.part === i + 1) return;
    showPrompt(prompts.find(p => p.part === i + 1 && p.topic === current.topic) ?? prompts.find(p => p.part === i + 1)!);
  });
  question.onchange = () => {
    showPrompt(prompts[+question.value] ?? { part: current.part, topic: '自定义', question: '' });
    if (!custom.hidden) custom.focus();
  };
  custom.oninput = () => {
    stopReading();
    current.question = custom.value.trim();
    if (filter.checked) renderHistory();
  };
  button('next').onclick = () => {
    const pool = prompts.filter(p => p.part === current.part);
    showPrompt(pool[(pool.indexOf(current) + 1) % pool.length]);
  };
  limit.onchange = controls;

  function tick() {
    if (mode !== 'answering' && mode !== 'preparing') return;
    const { left } = timing(started, duration, Date.now());
    drawTime(left, duration);
    if (!left) finish();
  }
  function startTimer(prep: boolean) {
    mode = prep ? 'preparing' : 'answering';
    duration = prep ? 60 : +limit.value;
    started = Date.now();
    message.textContent = prep ? '准备结束后，请手动选择录音或计时。' : '离开本页会丢弃未结束的作答。';
    controls();
    tick();
    if (root.clientWidth < 750) element(root, '.sp-grid').scrollIntoView({ block: 'start' });
    timer = window.setInterval(tick, 200);
  }
  function finish() {
    window.clearInterval(timer);
    if (mode === 'preparing' || mode === 'requesting') {
      mic?.abort();
      mic = undefined;
      mode = 'ready';
      controls();
      message.textContent = '可以开始作答。' + micUnavailable();
      return;
    }
    if (mode !== 'answering') return;
    elapsed = timing(started, duration, Date.now()).elapsed;
    mode = 'finishing';
    controls();
    if (stopRecording) stopRecording();
    else void complete();
  }

  async function complete(audio?: Blob, recorderInterrupted = false) {
    // A user-requested stop releases the microphone immediately. The browser
    // can deliver its final audio after navigation, so finish the local save.
    if (signal.aborted && mode !== 'finishing') return;
    const interrupted = recorderInterrupted || mode === 'answering';
    if (mode === 'answering') {
      elapsed = timing(started, duration, Date.now()).elapsed;
      window.clearInterval(timer);
      mode = 'finishing';
      controls();
    }
    const { missing, counted } = answerOutcome(elapsed, !!mic, interrupted, audio);
    mic = undefined;
    stopRecording = undefined;
    const item: Attempt = {
      owner, id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'), prompt: { ...current },
      at: Date.now(), seconds: elapsed, bytes: audio?.size ?? 0, note: '',
    };
    if (counted) ctx.record(elapsed);
    try { await saveAttempt(item, audio); }
    catch { temporary.set(item.id, audio); }
    if (signal.aborted) return;
    attempts.unshift(item);
    visible = 5;
    renderHistory();
    daily();
    mode = 'ready';
    controls();
    phase.textContent = '本次作答 ' + clock(elapsed);
    message.textContent = (interrupted ? '麦克风已中断。' : '') + (missing ? '未取得有效录音。' : '')
      + (counted ? '已达标。' : elapsed < 10 ? '不足 10 秒，未计入打卡。' : '未计入打卡。')
      + (temporary.has(item.id) ? (audio ? '仅本页保留，请及时下载。' : '本次记录仅在本页保留。')
        : audio ? '可在下方回听，或再录一次。' : '已记录练习时间。');
  }

  async function start(kind: 'prepare' | 'record' | 'timed') {
    if (mode !== 'ready') return;
    stopReading();
    if (!current.question) {
      message.textContent = '请先填写练习题目。';
      custom.focus();
      return;
    }
    if (kind === 'record') {
      const request = mic = new AbortController();
      mode = 'requesting';
      controls();
      try {
        const end = await startRecording(request.signal, (blob, interrupted) => {
          if (request !== mic) return;
          if (mode === 'requesting') {
            mic = undefined;
            mode = 'ready';
            controls();
            message.textContent = '麦克风启动中断，请重试或选择只计时。';
            return;
          }
          void complete(blob, interrupted);
        });
        if (request.signal.aborted || request !== mic) return;
        stopRecording = end;
      } catch (error) {
        if (request.signal.aborted) return;
        mic = undefined;
        mode = 'ready';
        controls();
        message.textContent = microphoneError(error) + '也可以只计时。';
        return;
      }
    }
    startTimer(kind === 'prepare');
  }
  prepare.onclick = () => void start('prepare');
  record.onclick = () => void start('record');
  timed.onclick = () => void start('timed');
  stop.onclick = finish;

  function clearPlayers() {
    list.querySelectorAll('audio').forEach(audio => audio.pause());
    urls.forEach(url => URL.revokeObjectURL(url));
    urls.clear();
  }

  function historyRow(item: Attempt) {
    const row = document.createElement('article');
    row.innerHTML = `<p></p><h3 lang="en"></h3><div class="sp-row-actions">
      <button class="outline-button sp-play">回听</button><button class="outline-button sp-retry">再练此题</button>
      <button class="text-button sp-download">下载录音</button><button class="text-button sp-delete">删除</button></div>
      <details><summary></summary><textarea rows="2" maxlength="600" aria-label="复盘备注" placeholder="记录卡顿、语法、发音或下一次想用的表达"></textarea>
      <button class="outline-button">保存备注</button></details>`;
    element(row, 'p').textContent = `Part ${item.prompt.part} · ${new Date(item.at).toLocaleString('zh-CN')} · ${clock(item.seconds)}`
      + (!item.bytes ? ' · 无录音' : '') + (temporary.has(item.id) ? ' · 仅本页' : '');
    element(row, 'h3').textContent = item.prompt.question;
    const retry = element<HTMLButtonElement>(row, '.sp-retry');
    retry.disabled = mode !== 'ready';
    retry.onclick = () => {
      const { part, question } = item.prompt;
      showPrompt(prompts.find(p => p.part === part && p.question === question) ?? { ...item.prompt });
      root.scrollIntoView({ block: 'start' });
    };
    const play = element<HTMLButtonElement>(row, '.sp-play');
    play.disabled = mode !== 'ready';
    const download = element<HTMLButtonElement>(row, '.sp-download');
    play.hidden = download.hidden = !item.bytes;
    async function access(exporting: boolean) {
      try {
        const blob = temporary.get(item.id) ?? await loadAudio(item);
        if (!blob) throw new Error();
        if (signal.aborted || !row.isConnected) return;
        if (exporting) return downloadBlob(blob, `speaking-part${item.prompt.part}-${item.at}.${audioExtension(blob.type)}`);
        if (mode !== 'ready' || urls.has(item.id)) return;
        const audio = document.createElement('audio');
        const url = URL.createObjectURL(blob);
        urls.set(item.id, url);
        audio.controls = true;
        audio.src = url;
        audio.onplay = () => {
          stopReading();
          if (mode !== 'ready') audio.pause();
          list.querySelectorAll('audio').forEach(other => { if (other !== audio) other.pause(); });
        };
        play.hidden = true;
        element(row, 'details').before(audio);
        void audio.play().catch(error => {
          if (error?.name !== 'AbortError' && audio.isConnected && mode === 'ready') {
            warning.textContent = '请用播放器开始回听，或下载后播放。';
          }
        });
      } catch { warning.textContent = '录音不可用，请刷新后重试。'; }
    }
    play.onclick = () => void access(false);
    download.onclick = () => void access(true);
    const note = element<HTMLTextAreaElement>(row, 'textarea');
    const summary = element(row, 'summary');
    note.value = noteDrafts.get(item.id) ?? item.note;
    const details = element<HTMLDetailsElement>(row, 'details');
    details.open = noteDrafts.has(item.id);
    note.oninput = () => {
      if (note.value === item.note) noteDrafts.delete(item.id);
      else noteDrafts.set(item.id, note.value);
    };
    summary.textContent = item.note ? '查看复盘备注' : '添加复盘备注';
    const save = element<HTMLButtonElement>(row, 'details button');
    save.onclick = async () => {
      const draft = note.value;
      const value = draft.trim();
      save.disabled = note.disabled = true;
      try {
        if (!temporary.has(item.id)) await updateNote(item, value);
        item.note = value;
        if (noteDrafts.get(item.id) === draft) noteDrafts.delete(item.id);
        note.value = value;
        summary.textContent = value ? '查看复盘备注' : '添加复盘备注';
        details.open = false;
      } catch { warning.textContent = '备注保存失败，记录可能已在其他窗口修改。请先复制文字，再刷新重试。'; }
      finally { save.disabled = note.disabled = false; }
    };
    element(row, '.sp-delete').onclick = async () => {
      if (!confirm('删除本次练习、备注和录音？已记录的打卡次数将保留。')) return;
      try {
        if (!temporary.has(item.id)) await deleteAttempt(item);
        temporary.delete(item.id);
        noteDrafts.delete(item.id);
        attempts = attempts.filter(a => a.id !== item.id);
        renderHistory();
      } catch { warning.textContent = '删除失败，请重试。'; }
    };
    return row;
  }

  function renderHistory() {
    clearPlayers();
    const rows = filter.checked ? attempts.filter(a => a.prompt.part === current.part && a.prompt.question === current.question) : attempts;
    const size = attempts.reduce((sum, a) => sum + a.bytes, 0);
    const storage = size < 1048576 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1048576).toFixed(1)} MB`;
    element(root, '#sp-size').textContent = `共 ${attempts.length} 次 · 录音合计 ${storage}`;
    warning.textContent = temporary.size
      ? '部分记录仅在本页可用。' + ([...temporary.values()].some(Boolean) ? '请在离开前下载录音。' : '')
      : loadFailed ? '无法读取浏览器历史，仍可练习。' : '';
    list.replaceChildren(...rows.slice(0, visible).map(historyRow));
    if (!rows.length) list.textContent = '暂无记录。完成一次作答后，可以在这里对比重练前后的表现。';
    button('more').hidden = rows.length <= visible;
  }

  filter.onchange = () => { visible = 5; renderHistory(); };
  button('more').onclick = () => { visible += 5; renderHistory(); };
  function cleanup() {
    stopReading();
    window.clearInterval(timer);
    if (mode !== 'finishing') mic?.abort();
    clearPlayers();
  }
  signal.addEventListener('abort', cleanup, { once: true });
  window.addEventListener('pagehide', () => {
    cleanup();
    if (mode === 'finishing') return;
    mode = 'ready';
    mic = undefined;
    stopRecording = undefined;
    controls();
    renderHistory();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    tick();
    if (!document.hidden) daily();
  }, { signal });
  daily();
  showPrompt(current);
  renderHistory();
}
