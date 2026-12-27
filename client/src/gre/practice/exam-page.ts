import { element } from '../../dom.ts';
import { formatDuration } from '../format.ts';
import { pushGreProgress } from '../sync.ts';
import { errorMessage } from '../../../../shared/validation.ts';
import { bankCategory, QUESTION_TYPES } from '../../../../shared/gre-bank.ts';
import type { GreBank } from '../../../../shared/gre-bank.ts';
import type { GreScreenContext, GreSession } from '../types.ts';
import { advanceExam, essayWords, examFeedback, responseState, sectionName, selectQuestion } from './exam.ts';
import { questionPanel } from './question.ts';
import { mountQuestionTools } from './tools.ts';

export async function runExam(view: HTMLElement, session: GreSession, context: GreScreenContext & { bank: GreBank },
  report: (completed: GreSession) => Promise<void>) {
  const { bank, store, signal, accountId, navigate, onGreAttempt } = context;
  const exam = session.exam!;
  const questions = new Map(bank.questions.map(q => [q.id, q]));
  const materials = new Map(bank.materials.map(m => [m.id, m]));
  const urls = new Map<string, string>();
  const id = bank.bank_id;
  const selected = session.selections!;
  const notes: Record<string, string> = session.notes = Object.assign(Object.create(null), session.notes);
  const controller = new AbortController();
  let busy = false;
  let finished = false;
  let pending = Promise.resolve();
  let remoteTimer: number | undefined;
  let textTimer: number | undefined;
  const textKey = 'lexistep.gre.pending-text.' + JSON.stringify([accountId, id]);
  let pendingText: string | undefined;
  const current = () => exam.sections[exam.section];
  const state = (qid: string) => responseState(questions.get(qid)!, selected[qid] ?? []);
  const isLast = () => exam.section === exam.sections.length - 1;
  const submitLabel = () => isLast() ? '交卷' : '提交本节';
  const remote = () => {
    window.clearTimeout(remoteTimer);
    void pushGreProgress(accountId, store, id).catch(() => {});
  };

  let panelController = new AbortController();
  function clearPanel() {
    panelController.abort();
    urls.forEach(url => URL.revokeObjectURL(url));
    urls.clear();
  }
  function status(text: string, failed = false) {
    if (signal.aborted) return;
    const field = view.querySelector<HTMLElement>('#gre-exam-status');
    if (field) {
      field.textContent = text;
      field.classList.toggle('gre-field-error', failed);
    }
  }

  // A reload can cancel an IndexedDB transaction. Bridge the debounce interval
  // with just the active text in this tab, never with an entire exam or history.
  function restoreText() {
    try {
      const raw = sessionStorage.getItem(textKey);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.id !== session.id || saved.section !== exam.section || saved.deadline !== exam.deadline ||
        saved.at >= exam.deadline || saved.revision !== session.updatedAt || typeof saved.text !== 'string') {
        sessionStorage.removeItem(textKey);
        return;
      }
      if (current().subject === 'issue') exam.essay = saved.text.slice(0, 24000);
      else if (current().ids.includes(saved.qid)) notes[saved.qid] = saved.text.slice(0, 2000);
      else return;
      pendingText = raw;
      void save();
    } catch { /* IndexedDB remains the primary store. */ }
  }
  function saveText(text: string, qid?: string) {
    try {
      pendingText = JSON.stringify({
        id: session.id, section: exam.section, deadline: exam.deadline, revision: session.updatedAt, at: Date.now(), text, qid,
      });
      sessionStorage.setItem(textKey, pendingText);
    } catch {
      void save();
      return;
    }
    if (textTimer !== undefined) return;
    status('正在保存…');
    textTimer = window.setTimeout(flushText, 300);
  }
  function clearText(saved: string | undefined) {
    if (!pendingText) return;
    try {
      if (sessionStorage.getItem(textKey) !== pendingText) return;
      if (saved === pendingText) {
        sessionStorage.removeItem(textKey);
        pendingText = undefined;
      } else {
        // A newer keystroke arrived while the previous write was in flight.
        pendingText = JSON.stringify({ ...JSON.parse(pendingText), revision: session.updatedAt });
        sessionStorage.setItem(textKey, pendingText);
      }
    } catch { /* Browser storage disabled. */ }
  }
  function flushText() {
    if (textTimer !== undefined && !finished) void save();
  }
  function cancelTimer() {
    window.clearTimeout(textTimer);
    textTimer = undefined;
  }

  // Snapshot edits before queuing. Only the revision advances when an earlier write finishes.
  function save() {
    cancelTimer();
    const version = pendingText;
    const draft = structuredClone({ ...session, archive: undefined });
    const task = pending.then(async () => {
      const saved = await store.saveExam(id, { ...draft, updatedAt: session.updatedAt });
      session.updatedAt = saved.updatedAt;
      clearText(version);
      window.clearTimeout(remoteTimer);
      if (signal.aborted) remote();
      else remoteTimer = window.setTimeout(remote, 1200);
      if (textTimer === undefined) status('已保存到本机');
    });
    pending = task.catch(cause => status(errorMessage(cause), true));
    return task;
  }

  function canEdit() {
    return !busy && !finished && !signal.aborted && Date.now() < exam.deadline;
  }
  function clock() {
    if (signal.aborted || finished) return;
    const ms = exam.deadline - Date.now();
    for (const el of view.querySelectorAll('.exam-clock')) {
      el.textContent = '本节剩余 ' + formatDuration(Math.ceil(ms / 1000) * 1000);
      el.classList.toggle('is-over', ms <= 60000);
    }
    if (ms <= 0 && !busy) void advance();
  }

  function lock() {
    busy = true;
    for (const dialog of view.querySelectorAll<HTMLDialogElement>('dialog[open]')) dialog.close();
    const stage = view.querySelector<HTMLElement>('.gre-exam');
    if (stage) stage.inert = true;
  }

  function blocked(cause: unknown, retry: () => Promise<void>) {
    if (signal.aborted) return;
    view.innerHTML = `<section class="gre-page"><h1>练习暂未保存</h1><p class="gre-field-error" role="alert"></p>
      <div class="gre-actions"><button class="primary-button">重试</button><a class="outline-button" href="#gre/bank/${id}">返回题库</a></div></section>`;
    element(view, 'p').textContent = errorMessage(cause);
    const button = element<HTMLButtonElement>(view, 'button');
    button.onclick = () => {
      button.disabled = true;
      void retry().catch(error => blocked(error, retry));
    };
  }

  async function advance() {
    if (busy || finished || signal.aborted) return;
    lock();
    cancelTimer();
    const action = advanceExam(session, Date.now());
    async function commit() {
      if (action === 'continue') {
        await save();
        remote();
        return render();
      }
      await pending;
      const records = examFeedback(session, questions);
      const done = await store.submitExam(id, session, records);
      clearText(pendingText);
      finished = true;
      controller.abort();
      clearPanel();
      remote();
      if (records.length) onGreAttempt?.(records.map(item => ({
        bankTitle: bank.title, correct: item.correct, durationMs: item.durationMs ?? 0,
      })));
      if (!signal.aborted) await report(done);
    }
    try { await commit(); }
    catch (cause) {
      if (!finished) blocked(cause, commit);
      else if (!signal.aborted) navigate('gre/bank/' + id);
    }
  }

  async function jump(qid: string) {
    if (!canEdit() || !selectQuestion(session, qid, Date.now())) return clock();
    lock();
    async function move() {
      await save();
      await render();
    }
    try { await move(); }
    catch (cause) { blocked(cause, move); }
  }

  async function exit() {
    if (!canEdit()) return clock();
    lock();
    async function leave() {
      await save();
      remote();
      if (!signal.aborted) navigate('gre/bank/' + id);
    }
    try { await leave(); }
    catch (cause) { blocked(cause, leave); }
  }

  function openSheet(confirming = false) {
    if (!canEdit()) return clock();
    const section = current();
    const dialog = element<HTMLDialogElement>(view, '.gre-sheet-dialog');
    const issue = section.subject === 'issue';
    const complete = section.ids.filter(qid => state(qid) === '已答').length;
    const marked = section.ids.filter(qid => exam.marked.includes(qid)).length;
    dialog.innerHTML = `<div class="dialog-heading"><h2 id="gre-sheet-title">${confirming ? '确认' + submitLabel() : '本节答题卡'}</h2>
        <button type="button" class="outline-button" id="gre-sheet-close">继续作答</button></div>
      <p class="exam-clock"></p>
      <p class="gre-sheet-summary">${issue ? `作文 ${essayWords(exam.essay)} 词` :
        `已答 ${complete} / ${section.ids.length} 题 · 空白或未完成 ${section.ids.length - complete} 题 · 标记 ${marked} 题`}</p>
      <div class="gre-sheet-grid"></div>
      <p class="gre-help">${confirming ? (isLast() ? '交卷后不可修改。' : '提交后立即开始下一节，不能返回本节。') +
        (issue ? '' : '未完成的选择按未答处理。') : '可点击题号检查并改答。退出后计时仍会继续。'}</p>
      <div class="dialog-actions">
        ${!confirming ? '<button type="button" class="outline-button" id="gre-save-exit">保存并退出</button>' : ''}
        <button type="button" class="primary-button" id="gre-finish-session">${confirming ? '确认' : ''}${submitLabel()}</button>
      </div>`;
    const grid = element(dialog, '.gre-sheet-grid');
    section.ids.forEach((qid, i) => {
      const cell = document.createElement('button');
      const label = state(qid);
      const marked = exam.marked.includes(qid);
      cell.className = 'gre-sheet-cell' + (label === '已答' ? ' is-filled' : '') + (qid === session.queue[session.index] ? ' is-current' : '');
      cell.textContent = `${i + 1}${marked ? ' ⚑' : ''}${label === '未完成' ? ' …' : ''}`;
      cell.setAttribute('aria-label', `第 ${i + 1} 题，${label}${marked ? '，已标记' : ''}`);
      cell.onclick = () => void jump(qid);
      grid.append(cell);
    });
    element(dialog, '#gre-sheet-close').onclick = () => dialog.close();
    dialog.querySelector('#gre-save-exit')?.addEventListener('click', () => void exit());
    element(dialog, '#gre-finish-session').onclick = () => confirming ? void advance() : openSheet(true);
    if (!dialog.open) dialog.showModal();
    clock();
  }

  function bindHeader() {
    element(view, '#gre-sheet-open').onclick = () => openSheet();
    element(view, '#gre-end-section').onclick = () => openSheet(true);
    element(view, '#gre-exam-exit').onclick = () => void exit();
  }

  async function render() {
    if (signal.aborted) return;
    if (Date.now() >= exam.deadline) {
      busy = false;
      return advance();
    }
    clearPanel();
    const section = current();
    const isIssue = section.subject === 'issue';
    const qid = session.queue[session.index];
    const question = questions.get(qid)!;
    const idx = section.ids.indexOf(qid);
    panelController = new AbortController();
    const panel = isIssue ? null : await questionPanel({ ...context, signal: panelController.signal }, materials, question, urls, selected[qid] ?? [], null);
    if (signal.aborted) return;
    const title = exam.kind === 'timed' ? '限时训练' : exam.shortened ? '缩短模考' : '完整模考';
    const last = idx === section.ids.length - 1;
    view.innerHTML = `<section class="gre-practice gre-exam">
      <header class="gre-exam-head">
        <div><strong>${title}</strong> · ${exam.section + 1}/${exam.sections.length}　${sectionName(exam, exam.section)}</div>
        <span class="exam-clock" role="timer"></span>
        <div class="gre-actions">
          <button class="text-button" id="gre-exam-exit">保存退出</button>
          <button class="outline-button" id="gre-sheet-open" ${isIssue ? 'hidden' : ''}>答题卡</button>
          <button class="outline-button" id="gre-end-section">${submitLabel()}</button>
        </div>
      </header>
      <div class="gre-practice-meta">
        <div class="gre-practice-heading">
          <h1>${isIssue ? 'Analyze an Issue' : `第 ${idx + 1} / ${section.ids.length} 题`}</h1>
          ${isIssue ? '' : `<span class="gre-type-badge">${QUESTION_TYPES[question.type]}</span>
            <button class="outline-button" id="gre-mark"></button><div id="gre-tools"></div>`}
        </div>
        <span role="status" id="gre-exam-status">退出后继续计时 · 到时自动提交</span>
      </div>
      ${isIssue ? `<div class="gre-practice-layout gre-issue">
        <section class="gre-question-pane"><div class="gre-question-scroll">
          <h2>写作题目</h2><p class="gre-original-text" lang="en"></p>
          <p lang="en">Explain how far you agree or disagree with this statement. Develop your position with reasons and examples, and address a possible objection.</p>
          <p class="gre-help">作文会随本场练习保存。交卷后可查看原文与字数，写作不自动评分。</p>
        </div></section>
        <section class="gre-answer-pane"><textarea maxlength="24000" spellcheck="false" lang="en" autocorrect="off" aria-label="Issue 作文" placeholder="Write your response here…"></textarea>
          <div class="gre-answer-bar"><span id="gre-words"></span><button class="primary-button" id="gre-issue-next">提交写作并继续</button></div></section>
        </div>` : panel!.html(`<div class="gre-actions">
            <button type="button" class="outline-button" id="gre-previous" ${idx ? '' : 'disabled'}>上一题</button>
            <button type="button" class="text-button" id="gre-clear">清空选择</button>
            <button type="submit" class="primary-button" id="gre-next">${last ? '检查本节' : '下一题'}</button>
          </div>`)}
      <dialog class="gre-sheet-dialog" aria-labelledby="gre-sheet-title"></dialog>
    </section>`;
    bindHeader();
    if (isIssue) {
      element(view, '.gre-original-text').textContent = exam.prompt;
      const area = element<HTMLTextAreaElement>(view, 'textarea');
      const count = () => { element(view, '#gre-words').textContent = `${essayWords(exam.essay)} 词`; };
      area.value = exam.essay;
      area.oninput = () => {
        if (!canEdit()) { area.value = exam.essay; return clock(); }
        exam.essay = area.value;
        count();
        saveText(exam.essay);
      };
      count();
      element(view, '#gre-issue-next').onclick = () => openSheet(true);
    } else {
      const { form, selected: read } = panel!.bind(view);
      const mark = element(view, '#gre-mark');
      const update = () => {
        const marked = exam.marked.includes(qid);
        mark.textContent = marked ? '⚑ 已标记' : '⚐ 标记';
        mark.setAttribute('aria-pressed', String(marked));
        const answered = section.ids.filter(item => state(item) === '已答').length;
        element(view, '#gre-sheet-open').textContent = `答题卡 ${answered}/${section.ids.length}`;
        element(view, '#gre-next').textContent = last ? '检查本节' : !read().length ? '跳过' : '下一题';
        element(view, '.gre-field-error').textContent = state(qid) === '未完成' ? '本题选项尚未填全或超出要求，交卷时将按未答处理。' : '';
      };
      mark.onclick = () => {
        if (!canEdit()) return clock();
        exam.marked = exam.marked.includes(qid) ? exam.marked.filter(item => item !== qid) : [...exam.marked, qid];
        update();
        void save();
      };
      mountQuestionTools(element(view, '#gre-tools'), {
        quant: bankCategory(bank.category) === 'gre' && question.section === 'quant', note: notes[qid] ?? '',
        onNote(value) {
          if (!canEdit()) return;
          notes[qid] = value;
          saveText(value, qid);
        },
      });
      function change() {
        if (!canEdit()) return clock();
        session.selection = selected[qid] = read();
        update();
        void save();
      }
      form.onchange = change;
      element(view, '#gre-clear').onclick = () => {
        form.querySelectorAll<HTMLInputElement>('input:checked').forEach(input => { input.checked = false; });
        change();
      };
      element(view, '#gre-previous').onclick = () => void jump(section.ids[idx - 1]);
      form.onsubmit = event => {
        event.preventDefault();
        if (last) openSheet();
        else void jump(section.ids[idx + 1]);
      };
      update();
    }
    window.scrollTo(0, 0);
    busy = false;
    clock();
  }

  const timer = window.setInterval(clock, 250);
  controller.signal.addEventListener('abort', () => window.clearInterval(timer), { once: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flushText();
    clock();
  }, { signal: controller.signal });
  window.addEventListener('pageshow', clock, { signal: controller.signal });
  window.addEventListener('pagehide', () => { flushText(); remote(); }, { signal: controller.signal });
  signal.addEventListener('abort', () => {
    controller.abort();
    clearPanel();
    if (!finished) { flushText(); remote(); }
  }, { once: true });
  restoreText();
  await render();
}
