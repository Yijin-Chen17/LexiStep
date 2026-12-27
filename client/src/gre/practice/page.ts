import { attemptReview, nextUnanswered, paceTarget, practiceReport, reviewNeighbors } from './report.ts';
import { questionQueue } from './queue.ts';
import { randomGreId } from '../crypto.ts';
import { COMPARISON_LABELS, gradeQuestion, QUESTION_TYPES } from '../../../../shared/gre-bank.ts';
import { formatDuration } from '../format.ts';
import { normalizeSession } from '../storage.ts';
import { pushGreProgress } from '../sync.ts';

import type { BankContent, GreBank, SourceLocation } from '../../../../shared/gre-bank.ts';
import { errorMessage } from '../../../../shared/validation.ts';
import { element } from '../../dom.ts';
import type { GreMode, GreScreenContext, GreSession } from '../types.ts';

const comparisonLabels: Readonly<Partial<Record<string, string>>> = COMPARISON_LABELS;

function appendContent(target: HTMLElement, data: BankContent, urls: ReadonlyMap<string, string>) {
  if (data.text) {
    const text = document.createElement('p');
    text.className = 'gre-original-text';
    text.textContent = data.text;
    target.append(text);
  }
  for (const id of data.asset_ids) {
    const url = urls.get(id);
    if (!url) throw new Error('题图缺失，请重新导入题包。');
    const image = new Image();
    image.src = url;
    image.alt = '原 PDF 题目或材料裁切图';
    image.title = '点击放大查看';
    image.className = 'gre-crop';
    target.append(image);
  }
}

function selectionHint(question: GreBank['questions'][number]) {
  if (question.type === 'text_completion') return '每空选 1 项';
  const { min, max } = question.selection;
  return min === max ? `选 ${min} 项` : `选 ${min}–${max} 项`;
}

export async function mountPractice(view: HTMLElement, { store, bank, signal, mode, params = new URLSearchParams(), navigate, accountId, onGreAttempt, getCheckinInfo }: GreScreenContext & { bank: GreBank; mode: GreMode; params?: URLSearchParams }) {
  const questions = new Map(bank.questions.map((question) => [question.id, question]));
  const materials = new Map(bank.materials.map((material) => [material.id, material]));
  const singleReview = mode === 'review';
  const [dayAttempts, existing] = await Promise.all([
    store.attempts(bank.bank_id), singleReview ? undefined : store.session(bank.bank_id),
  ]);
  if (signal.aborted) return;
  const starredIds = new Set(dayAttempts.filter((item) => item.starred).map((item) => item.questionId));

  function newRound(queue: string[], paceSeconds: number): GreSession {
    return {
      id: randomGreId(), queue, index: 0, paceSeconds, selection: [], results: [],
      records: [], answers: {}, selections: {}, elapsedMs: 0, completed: false, feedback: null,
    };
  }

  let session: GreSession;
  if (singleReview) {
    const id = params.get('question');
    const previous = attemptReview(dayAttempts.find((item) => item.questionId === id));
    if (!id || !questions.has(id) || !previous) return navigate(`gre/bank/${bank.bank_id}`);
    session = previous;
  } else if (mode === 'resume') {
    if (!existing) return navigate(`gre/bank/${bank.bank_id}`);
    session = normalizeSession(existing);
  } else {
    const attempts = new Map(dayAttempts.map((item) => [item.questionId, item]));
    const queue = questionQueue(bank.questions, attempts, mode, params);
    if (!queue.length) return navigate(`gre/bank/${bank.bank_id}`);
    const pace = paceTarget(Number(params.get('pace')));
    session = await store.newSession(bank.bank_id, newRound(queue, pace), existing);
    if (signal.aborted) return;
    void pushGreProgress(accountId, store, bank.bank_id).catch(() => {});
    history.replaceState({ route: `gre/practice/${bank.bank_id}/resume` }, '', location.pathname + location.search);
  }

  let urls = new Map<string, string>();
  let busy = false;
  let sessionElapsedMs = session.elapsedMs ?? 0;
  let hidden = document.hidden;
  let lastTick = Date.now();
  let timerPaused = true;
  let reviewIndex: number | null = singleReview ? 0 : null;

  function currentQuestionId() {
    return session.queue[reviewIndex ?? session.index] ?? '';
  }

  function tickClock() {
    const now = Date.now();
    const delta = Math.max(0, Math.min(5000, now - lastTick));
    lastTick = now;
    if (hidden || timerPaused || session.completed || view.querySelector('.gre-sheet-dialog[open]')) return;
    const qid = currentQuestionId();
    if (!qid || session.answers?.[qid]) return;
    sessionElapsedMs += delta;
    const times = session.pendingTimes ??= {};
    times[qid] = (times[qid] ?? 0) + delta;
  }

  function updateTimerDisplay() {
    const timer = view.querySelector<HTMLElement>('.gre-timer');
    if (!timer) return;
    const qid = currentQuestionId();
    const qElapsed = session.answers?.[qid]?.durationMs ?? session.pendingTimes?.[qid] ?? 0;
    const target = paceTarget(session.paceSeconds) * 1000;
    const over = target > 0 && qElapsed > target;
    const pace = !target ? '' : over ? ' · 已超时' : ` · 目标 ${formatDuration(target)}`;
    timer.classList.toggle('is-over', over);
    timer.textContent = singleReview ? '上次作答 · 仅回看'
      : `本题 ${formatDuration(qElapsed)}${pace} · 总 ${formatDuration(sessionElapsedMs)}`;
  }

  const timerId = window.setInterval(() => {
    tickClock();
    updateTimerDisplay();
  }, 1000);

  function clearImages() {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls = new Map();
  }
  function saveClock() {
    tickClock();
    if (session.completed || timerPaused || !session.pendingTimes) return;
    void store.saveTiming(bank.bank_id, session, sessionElapsedMs).then(syncProgressRemote).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveClock();
    hidden = document.hidden;
    lastTick = Date.now();
  }, { signal });
  window.addEventListener('pagehide', saveClock, { signal });
  signal.addEventListener('abort', () => {
    saveClock();
    window.clearInterval(timerId);
    clearImages();
  }, { once: true });

  function syncProgressRemote() {
    void pushGreProgress(accountId, store, bank.bank_id).catch(() => {});
  }

  async function jumpTo(index: number, resume = false) {
    if (session.completed && !resume) {
      if (!session.answers?.[session.queue[index]]) return;
      reviewIndex = index;
    } else {
      tickClock();
      session = await store.jumpTo(bank.bank_id, session, index, sessionElapsedMs);
      reviewIndex = null;
      syncProgressRemote();
    }
    await render();
  }

  async function render(submitted = false) {
    const passageScroll = submitted ? view.querySelector('.gre-question-scroll')?.scrollTop ?? 0 : 0;
    timerPaused = true;
    clearImages();
    if (signal.aborted) return;
    session = normalizeSession(session);
    const answers = session.answers ?? {};
    const index = reviewIndex ?? session.index;
    const firstMissing = session.queue.findIndex((id) => !Object.hasOwn(answers, id));
    const question = session.completed && reviewIndex === null ? undefined : questions.get(session.queue[index]);

    if (!question) {
      const { answered, correct, wrong, slow, byType } = practiceReport(session, questions);
      const pace = paceTarget(session.paceSeconds);
      const rows = [...byType].map(([type, stats]) => `<tr>
        <th scope="row">${QUESTION_TYPES[type]}</th><td>${stats.answered} / ${stats.total}</td>
        <td>${stats.answered ? Math.round(stats.correct * 100 / stats.answered) + '%' : '—'}</td>
        <td>${stats.timed ? formatDuration(Math.round(stats.durationMs / stats.timed)) : '—'}</td>
        ${pace ? `<td>${stats.timed ? stats.over : '—'}</td>` : ''}</tr>`).join('');
      const checkin = getCheckinInfo?.();
      const checkinButton = checkin && (checkin.eligible || checkin.checkedIn)
        ? `<button class="outline-button gre-checkin-btn" id="gre-completion-checkin" type="button">${checkin.checkedIn && !checkin.canRefresh ? '✓ 查看今日证明' : checkin.canRefresh ? '更新今日证明' : '★ 立即打卡 · 领取证明'}</button>`
        : '';
      view.innerHTML = `<section class="gre-practice gre-completion">
        <h1 tabindex="-1">${firstMissing >= 0 ? '本轮练习报告' : '本轮练习完成'}</h1>
        <p>已答 ${answered} / ${session.queue.length} 题 · 答对 ${correct} 题 · 正确率 ${answered ? Math.round(correct * 100 / answered) + '%' : '—'} · 总用时 ${formatDuration(sessionElapsedMs)}</p>
        <p class="gre-field-error" role="alert"></p>
        <table class="gre-report">
          <caption>分题型表现${pace ? ` · 每题目标 ${pace} 秒` : ''}</caption>
          <thead><tr><th>题型</th><th>已答 / 总题</th><th>正确率</th><th>平均用时</th>${pace ? '<th>超时</th>' : ''}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="gre-actions">
          <a class="primary-button" href="#gre/bank/${bank.bank_id}">返回题库</a>
          ${firstMissing >= 0 ? `<button class="outline-button" id="gre-resume-unanswered">补答未做题（${session.queue.length - answered} 题）</button>` : ''}
          ${checkinButton}
          ${wrong.length ? `<button class="outline-button" id="gre-retry-wrong">重练本轮错题（${wrong.length} 题）</button>` : ''}
          ${slow.length ? `<button class="outline-button" id="gre-retry-slow">重练超时题（${slow.length} 题）</button>` : ''}
          ${answered ? '<button class="outline-button" id="gre-review-first" type="button">回看题目</button>' : ''}
        </div>
        <p class="gre-field-error" id="gre-checkin-status" role="alert"></p>
        <div class="checkin-history-row" id="gre-report-history" hidden></div>
        <div class="gre-completion-grid" aria-label="本轮题目回顾"></div>
      </section>`;
      const history = element(view, '#gre-report-history');
      checkin?.renderHistory(history);
      const checkinAction = view.querySelector<HTMLButtonElement>('#gre-completion-checkin');
      checkinAction?.addEventListener('click', async () => {
        checkinAction.disabled = true;
        const status = element(view, '#gre-checkin-status');
        status.textContent = '';
        try {
          await checkin?.onCheckin();
          if (signal.aborted || !checkinAction.isConnected) return;
          const next = getCheckinInfo?.();
          if (next?.checkedIn) checkinAction.textContent = next.canRefresh ? '更新今日证明' : '✓ 查看今日证明';
          next?.renderHistory(history);
        } catch (cause) {
          if (!signal.aborted) status.textContent = errorMessage(cause);
        } finally { checkinAction.disabled = false; }
      });
      async function revisit(target: number | string[], resume = false) {
        if (busy || signal.aborted) return;
        busy = true;
        try {
          if (typeof target === 'number') return await jumpTo(target, resume);
          if (firstMissing >= 0 && !window.confirm('开始新一轮会替换本轮报告，未答题将无法继续补答。继续吗？')) return;
          session = await store.newSession(bank.bank_id, newRound(target, pace), session);
          sessionElapsedMs = 0;
          syncProgressRemote();
          await render();
        } catch (cause) {
          if (!signal.aborted) element(view, '.gre-field-error').textContent = errorMessage(cause);
        } finally {
          busy = false;
        }
      }
      view.querySelector('#gre-retry-wrong')?.addEventListener('click', () => void revisit(wrong));
      view.querySelector('#gre-retry-slow')?.addEventListener('click', () => void revisit(slow));
      const grid = element(view, '.gre-completion-grid');
      session.queue.forEach((qid, idx) => {
        const item = questions.get(qid);
        const record = answers[qid];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `gre-sheet-cell ${record ? (record.correct ? 'is-correct' : 'is-wrong') : ''}`;
        btn.textContent = item ? `${item.number}${starredIds.has(qid) ? ' ★' : ''}` : String(idx + 1);
        const over = !!pace && (record?.durationMs ?? 0) > pace * 1000;
        if (over) btn.textContent += ' ⏱';
        btn.title = `${record ? '回看' : '补答'}第 ${item?.number ?? idx + 1} 题${over ? '，超时' : ''}`;
        if (!record) btn.textContent += ' 补答';
        btn.setAttribute('aria-label', `${btn.title}，${record ? (record.correct ? '正确' : '错误') : '未答'}`);
        btn.addEventListener('click', () => void revisit(idx, !record));
        grid.append(btn);
      });
      view.querySelector('#gre-resume-unanswered')?.addEventListener('click', () => void revisit(firstMissing, true));
      view.querySelector('#gre-review-first')?.addEventListener('click', () => void revisit(reviewNeighbors(session, -1).next));
      window.scrollTo(0, 0);
      element(view, 'h1').focus({ preventScroll: true });
      return;
    }

    const feedback = answers[question.id] ?? null;

    const shared = question.material_ids.map((id) => {
      const material = materials.get(id);
      if (!material) throw new Error('题目引用的共享材料缺失。');
      return material;
    });
    const required = new Set([...question.prompt.asset_ids, ...shared.flatMap((material) => material.content.asset_ids),
      ...(feedback ? question.explanation?.asset_ids ?? [] : [])]);
    for (const id of required) {
      const blob = await store.asset(bank.bank_id, id);
      if (signal.aborted) return;
      if (!blob) throw new Error('题图缺失，请重新导入题包。');
      urls.set(id, URL.createObjectURL(blob));
    }

    const answeredCount = Object.keys(answers).length;
    const unanswered = nextUnanswered(session);
    const review = reviewIndex === null ? null : reviewNeighbors(session, index);
    const nextLabel = singleReview ? '返回题库' : review ? (review.next >= 0 ? '下一题' : '返回报告')
      : unanswered < 0 ? '完成本轮' : unanswered < index ? '补答未做题' : '下一题';
    const skipToReport = unanswered <= index;
    const isStarred = starredIds.has(question.id);
    const activeSelection = feedback?.submitted ?? session.selections?.[question.id] ?? session.selection;

    view.innerHTML = `<section class="gre-practice" aria-labelledby="gre-question-title">
      <header class="gre-practice-meta">
        <div class="gre-practice-heading">
          <h1 id="gre-question-title"></h1>
          <span class="gre-type-badge">${QUESTION_TYPES[question.type]}</span>
          <span class="gre-group-badge" id="gre-question-group"></span>
          <button type="button" class="outline-button gre-star-button" id="gre-star" aria-pressed="${isStarred}">${isStarred ? '★ 已收藏' : '☆ 收藏'}</button>
        </div>
        <div class="gre-practice-tools">
          <span class="gre-timer" title="本题用时 / 本轮总用时"></span>
          <button type="button" class="outline-button" id="gre-sheet-open" ${singleReview ? 'hidden' : ''}>答题卡 (${answeredCount}/${session.queue.length})</button>
          <div class="gre-practice-progress" ${singleReview ? 'hidden' : ''}><span>${index + 1} / ${session.queue.length}</span><progress max="${session.queue.length}" value="${index + 1}"></progress></div>
        </div>
      </header>
      <div class="gre-practice-layout">
        <section class="gre-question-pane" aria-label="题目与材料">
          <div class="gre-question-scroll">
            <div class="gre-stimulus"></div>
            <section class="gre-prompt-block">${shared.length ? '<h2>题目</h2>' : ''}<div class="gre-prompt"></div></section>
            <details class="gre-origin"><summary>原题与答案来源</summary><p></p></details>
          </div>
        </section>
        <form class="gre-answer-form gre-answer-pane">
          <div class="gre-answer-scroll">
            <fieldset><legend class="gre-answer-legend">${QUESTION_TYPES[question.type]} · ${selectionHint(question)}</legend><div class="gre-choices"></div></fieldset>
            ${feedback ? '<section class="gre-feedback" aria-live="polite"><div class="gre-feedback-head"><strong></strong><span class="gre-feedback-time"></span></div><div class="gre-explanation"></div></section>' : ''}
          </div>
          <div class="gre-answer-bar">
            <p class="gre-field-error" role="alert"></p>
            <div class="gre-actions">
              <div class="gre-actions">
                ${(review ? review.previous >= 0 : index > 0) ? '<button type="button" class="outline-button" id="gre-previous">上一题</button>' : ''}
                ${!feedback ? '<span class="gre-shortcut-hint">按 1–9 快选</span>' : ''}
              </div>
              <div class="gre-actions">
                ${!feedback ? `<button type="button" class="text-button" id="gre-skip">${skipToReport ? '跳过并看报告' : '跳过'}</button>` : ''}
                ${feedback ? `<button type="button" class="primary-button" id="gre-next">${nextLabel}</button>` : '<button type="submit" class="primary-button">提交答案</button>'}
              </div>
            </div>
          </div>
        </form>
      </div>
      <dialog class="gre-lightbox" aria-label="图片放大查看"><div class="gre-lightbox-head"><button type="button" class="outline-button gre-lightbox-close">关闭</button></div><img alt="原 PDF 题目或材料裁切图放大视图"></dialog>
      <dialog class="gre-sheet-dialog" aria-labelledby="gre-sheet-title">
        <div class="dialog-heading"><h2 id="gre-sheet-title">答题卡</h2><button type="button" class="outline-button" id="gre-sheet-close">关闭</button></div>
        <p class="gre-sheet-summary" id="gre-sheet-summary"></p>
        <div class="gre-sheet-grid" id="gre-sheet-grid"></div>
        <div class="dialog-actions gre-sheet-actions">
          ${!review ? '<button type="button" class="outline-button" id="gre-save-exit">保存并退出</button>' : ''}
          <button type="button" class="outline-button" id="gre-finish-session">${review ? '返回报告' : '结束本轮并查看报告'}</button>
        </div>
      </dialog>
    </section>`;

    const title = element(view, '#gre-question-title');
    title.textContent = `第 ${question.number} 题`;
    element(view, '#gre-question-group').textContent = question.group;
    updateTimerDisplay();

    for (const material of shared) {
      const block = document.createElement('section');
      block.className = 'gre-material-block';
      const heading = document.createElement('h2');
      heading.textContent = material.title;
      block.append(heading);
      appendContent(block, material.content, urls);
      element(view, '.gre-stimulus').append(block);
    }
    appendContent(element(view, '.gre-prompt'), question.prompt, urls);

    const form = element<HTMLFormElement>(view, '.gre-answer-form');
    const choices = element(form, '.gre-choices');
    const blankFields = new Map<string, { field: HTMLFieldSetElement; name: string }>();
    if (question.type === 'text_completion') question.blanks.forEach((group, idx) => {
      const field = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = `第 ${idx + 1} 空`;
      field.append(legend);
      choices.append(field);
      for (const id of group) blankFields.set(id, { field, name: `blank-${idx}` });
    });

    for (const option of question.options) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      const blank = blankFields.get(option.id);
      const checked = activeSelection.includes(option.id);
      input.type = blank || question.selection.max === 1 ? 'radio' : 'checkbox';
      input.name = blank?.name ?? 'answer';
      input.value = option.id;
      input.checked = checked;
      input.disabled = !!feedback;
      const text = option.text ?? (question.type === 'quantitative_comparison' ? comparisonLabels[option.id] : '');
      const span = document.createElement('span');
      span.className = 'gre-choice-text';
      span.textContent = text ? `${option.label}. ${text}` : option.label;
      label.append(input, span);
      if (feedback) {
        if (question.answer.includes(option.id)) {
          label.classList.add('is-correct');
          const mark = document.createElement('span');
          mark.className = 'gre-correct';
          mark.textContent = '正确选项';
          label.append(mark);
        } else if (checked) {
          label.classList.add('is-wrong');
          const mark = document.createElement('span');
          mark.className = 'gre-wrong-mark';
          mark.textContent = '你的选择';
          label.append(mark);
        }
      }
      (blank?.field ?? choices).append(label);
    }

    const lightbox = element<HTMLDialogElement>(view, '.gre-lightbox');
    const lightboxImage = element<HTMLImageElement>(lightbox, 'img');
    element(lightbox, '.gre-lightbox-close').addEventListener('click', () => lightbox.close());
    lightbox.addEventListener('click', (event) => { if (event.target === lightbox) lightbox.close(); });
    element(view, '.gre-practice-layout').addEventListener('click', (event) => {
      const img = event.target instanceof HTMLImageElement && event.target.classList.contains('gre-crop') ? event.target : null;
      if (!img) return;
      lightboxImage.src = img.src;
      lightbox.showModal();
    });

    const original = element(view, '.gre-origin p');
    const docs = new Map(bank.documents.map((doc) => [doc.id, doc.filename]));
    const sources = (items: SourceLocation[]) => items.map((item) => `${docs.get(item.document_id)} 第 ${item.page} 页`).join('、');
    original.textContent = `${question.group} · ${sources(question.source) || '原创题'}${feedback && question.answer_evidence.source.length ? ` · 答案 ${sources(question.answer_evidence.source)}` : ''}`;
    if (feedback && question.answer_evidence.note) original.textContent += ` · ${question.answer_evidence.note}`;

    const selected = () => [...form.querySelectorAll<HTMLInputElement>('.gre-choices input:checked')].map((input) => input.value);
    const error = element(form, '.gre-field-error');
    async function act(operation: () => Promise<void>) {
      if (busy || signal.aborted) return;
      busy = true;
      try { await operation(); }
      catch (cause) {
        if (!signal.aborted) (view.querySelector<HTMLElement>('.gre-field-error') ?? error).textContent = errorMessage(cause);
      } finally { busy = false; }
    }

    // Star toggle
    const starBtn = element<HTMLButtonElement>(view, '#gre-star');
    starBtn.addEventListener('click', () => void act(async () => {
      const updated = await store.toggleStar(bank.bank_id, question.id);
      if (updated.starred) starredIds.add(question.id);
      else starredIds.delete(question.id);
      starBtn.setAttribute('aria-pressed', String(!!updated.starred));
      starBtn.textContent = updated.starred ? '★ 已收藏' : '☆ 收藏';
      syncProgressRemote();
    }));

    // Answer sheet modal
    const sheetDialog = element<HTMLDialogElement>(view, '.gre-sheet-dialog');
    element(view, '#gre-sheet-open').addEventListener('click', () => {
      if (busy || singleReview) return;
      tickClock();
      const correctCount = Object.values(answers).filter((item) => item.correct).length;
      const unansweredCount = session.queue.length - answeredCount;
      element(sheetDialog, '#gre-sheet-summary').textContent = `已答 ${answeredCount} / ${session.queue.length} 题 · 答对 ${correctCount} 题 · 未答 ${unansweredCount} 题`;
      const grid = element(sheetDialog, '#gre-sheet-grid');
      grid.replaceChildren();
      session.queue.forEach((qid, idx) => {
        const item = questions.get(qid);
        const record = answers[qid];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `gre-sheet-cell${idx === index ? ' is-current' : ''}${record ? (record.correct ? ' is-correct' : ' is-wrong') : ''}`;
        btn.textContent = item ? `${item.number}${starredIds.has(qid) ? ' ★' : ''}` : String(idx + 1);
        btn.setAttribute('aria-label', `第 ${item?.number ?? idx + 1} 题，${record ? (record.correct ? '正确' : '错误') : '未答'}`);
        btn.disabled = !!review && !record;
        if (idx === index) btn.setAttribute('aria-current', 'step');
        btn.addEventListener('click', () => {
          sheetDialog.close();
          void act(() => jumpTo(idx));
        });
        grid.append(btn);
      });
      sheetDialog.showModal();
    });
    sheetDialog.addEventListener('close', () => { lastTick = Date.now(); });
    element(sheetDialog, '#gre-sheet-close').addEventListener('click', () => sheetDialog.close());
    sheetDialog.addEventListener('click', (event) => { if (event.target === sheetDialog) sheetDialog.close(); });
    sheetDialog.querySelector('#gre-save-exit')?.addEventListener('click', () => {
      void act(async () => {
        try {
          if (!feedback) {
            await store.saveSelection(bank.bank_id, session, selected());
            await store.saveTiming(bank.bank_id, session, sessionElapsedMs);
            syncProgressRemote();
          }
          timerPaused = true;
          if (!signal.aborted) navigate(`gre/bank/${bank.bank_id}`);
        } finally { sheetDialog.close(); }
      });
    });
    element(sheetDialog, '#gre-finish-session').addEventListener('click', () => {
      sheetDialog.close();
      void act(async () => {
        if (review) reviewIndex = null;
        else {
          tickClock();
          session = await store.finishSession(bank.bank_id, session, sessionElapsedMs);
          syncProgressRemote();
        }
        await render();
      });
    });

    view.querySelector('#gre-previous')?.addEventListener('click', () =>
      void act(() => jumpTo(review?.previous ?? index - 1)));

    view.querySelector('#gre-skip')?.addEventListener('click', () => void act(async () => {
      tickClock();
      session = skipToReport ? await store.finishSession(bank.bank_id, session, sessionElapsedMs)
        : await store.jumpTo(bank.bank_id, session, unanswered, sessionElapsedMs);
      syncProgressRemote();
      await render();
    }));

    if (feedback) {
      const status = element(view, '.gre-feedback strong');
      status.textContent = feedback.correct ? '回答正确' : '回答有误';
      status.className = feedback.correct ? 'gre-correct' : 'gre-field-error';
      if (feedback.durationMs !== undefined) {
        element(view, '.gre-feedback-time').textContent = `用时 ${formatDuration(feedback.durationMs)}`;
      }
      if (question.explanation) appendContent(element(view, '.gre-explanation'), question.explanation, urls);
      const next = element(view, '#gre-next');
      next.addEventListener('click', () => void act(async () => {
        if (singleReview) return navigate(`gre/bank/${bank.bank_id}`);
        if (review) {
          reviewIndex = review.next >= 0 ? review.next : null;
          return render();
        }
        tickClock();
        if (unanswered >= 0) session = await store.jumpTo(bank.bank_id, session, unanswered, sessionElapsedMs);
        else session = await store.finishSession(bank.bank_id, session, sessionElapsedMs);
        syncProgressRemote();
        await render();
      }));
      next.focus({ preventScroll: true });
    } else {
      form.addEventListener('change', () => {
        error.textContent = '';
        const selection = selected();
        void store.saveSelection(bank.bank_id, session, selection).catch((cause) => { error.textContent = errorMessage(cause); });
      });
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void act(async () => {
          tickClock();
          const submitted = selected();
          const correct = gradeQuestion(question, submitted);
          const durationMs = Math.round(session.pendingTimes?.[question.id] ?? 0);
          const result = await store.submit(bank.bank_id, session, { questionId: question.id, submitted, correct, durationMs }, sessionElapsedMs);
          session = result.session;
          if (result.recorded) onGreAttempt?.({ bankTitle: bank.title, correct, durationMs });
          syncProgressRemote();
          await render(true);
        });
      });
    }
    if (submitted) {
      element(view, '.gre-question-scroll').scrollTop = passageScroll;
      element(view, '.gre-feedback-head').scrollIntoView({ block: 'nearest' });
    } else {
      window.scrollTo(0, 0);
    }
    timerPaused = !!feedback;
    lastTick = Date.now();
  }

  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        document.querySelector('dialog[open]') || (event.target instanceof Element && event.target.closest('textarea, select, [contenteditable]'))) return;
    const form = view.querySelector<HTMLFormElement>('.gre-answer-form');
    if (!form || !/^[1-9]$/.test(event.key)) return;
    const input = form.querySelectorAll<HTMLInputElement>('.gre-choices input')[Number(event.key) - 1];
    if (input && !input.disabled) { event.preventDefault(); input.click(); }
  }, { signal });

  await render();
}
