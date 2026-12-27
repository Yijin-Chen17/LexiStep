import { downloadBlob, element } from '../dom.ts';
import { essayWords } from '../gre/practice/exam.ts';
import { examNavigation } from '../gre/routes.ts';
import { clock } from './speaking.ts';
import '../../styles/speaking.css';

const tasks = [
  { id: 'essay', label: 'Task 2 · 议论文', minutes: 40, words: 250,
    prompt: 'Some people believe that public libraries should lend useful objects such as tools and musical instruments. Others think libraries should focus on books. Discuss both views and give your own opinion.' },
  { id: 'academic', label: 'Task 1 · 学术类', minutes: 20, words: 150,
    prompt: 'The figures below show how residents travelled to work in Eastford in 2010 and 2025. Summarise the main features and make relevant comparisons.\n\nTransport (2010 → 2025)\nCar: 60% → 42%\nBus: 25% → 28%\nBicycle: 10% → 20%\nWalking: 5% → 10%' },
  { id: 'letter', label: 'Task 1 · 培训类', minutes: 20, words: 150,
    prompt: 'You recently borrowed an item from a community centre and discovered a problem with it. Write a letter to the manager. Explain why you borrowed the item, describe the problem and suggest how the centre could help.' },
];

export function mountWriting(view: HTMLElement, signal: AbortSignal, accountId?: string) {
  view.innerHTML = `<section class="hub-page speaking">
    <header class="sp-head"><div><p>IELTS · WRITING</p><h1>雅思写作</h1></div>
      <button type="button" class="outline-button" id="essay-download">下载作文</button></header>
    ${examNavigation('writing')}
    <section class="sp-panel">
      <div class="sp-controls"><select aria-label="选择写作题目">${tasks.map(task => `<option>${task.label}</option>`).join('')}</select>
        <button type="button" class="outline-button" id="essay-timer"></button></div>
      <p lang="en" class="gre-original-text" id="essay-prompt"></p>
      <textarea lang="en" aria-label="英文作文" rows="12" maxlength="20000" placeholder="Write your answer here…"></textarea>
      <div class="sp-controls"><output></output><span role="status"></span></div>
    </section>
    <p class="sp-policy">原创题目，每题单独保存一份本机草稿。离开页面后计时结束，作文可继续编辑。写作练习不自动评分或计入刷题数。</p>
  </section>`;
  const select = element<HTMLSelectElement>(view, 'select');
  const editor = element<HTMLTextAreaElement>(view, 'textarea');
  const status = element(view, '[role=status]');
  const timer = element<HTMLButtonElement>(view, '#essay-timer');
  const prompt = element(view, '#essay-prompt');
  const task = () => tasks[select.selectedIndex];
  const key = () => 'lexistep.ielts.writing.' + JSON.stringify([accountId, task().id]);
  let interval: number | undefined;

  function count() {
    const words = essayWords(editor.value);
    element(view, 'output').textContent = `${words} / ${task().words} 词`;
    element<HTMLButtonElement>(view, '#essay-download').disabled = !words;
  }
  function resetTimer() {
    window.clearInterval(interval);
    interval = undefined;
    timer.textContent = `开始计时 · ${task().minutes} 分钟`;
  }
  function load() {
    resetTimer();
    prompt.textContent = task().prompt;
    status.textContent = '';
    editor.value = '';
    try { editor.value = localStorage.getItem(key()) ?? ''; }
    catch { status.textContent = '无法读取本机草稿。'; }
    count();
  }
  editor.oninput = () => {
    count();
    try {
      localStorage.setItem(key(), editor.value);
      status.textContent = '草稿已保存至本机';
    } catch { status.textContent = '保存失败，请下载作文。'; }
  };
  timer.onclick = () => {
    if (interval !== undefined) return resetTimer();
    const deadline = Date.now() + task().minutes * 60000;
    const tick = () => {
      const left = Math.ceil((deadline - Date.now()) / 1000);
      if (left > 0) timer.textContent = `停止计时 · ${clock(left)}`;
      else { resetTimer(); timer.textContent = '时间到 · 重新计时'; }
    };
    interval = window.setInterval(tick, 500);
    tick();
    editor.focus();
  };
  element(view, '#essay-download').onclick = () => downloadBlob(
    new Blob([task().prompt, '\n\n', editor.value], { type: 'text/plain;charset=utf-8' }), 'IELTS-' + task().id + '.txt');
  select.onchange = load;
  signal.addEventListener('abort', resetTimer, { once: true });
  load();
}
