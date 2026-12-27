import { attemptReview, nextUnanswered, paceTarget, practiceReport, reviewNeighbors } from './report.ts';
import { questionQueue } from './queue.ts';
import { buildExamPlan } from './plan.ts';
import { beginExam, sectionName } from './exam.ts';
import { runExam } from './exam-page.ts';
import { mountQuestionTools } from './tools.ts';
import { showBreakdown } from './breakdown.ts';
import '../../../styles/gre-exam.css';
import { randomGreId } from '../crypto.ts';
import { bankCategory, gradeQuestion, QUESTION_TYPES } from '../../../../shared/gre-bank.ts';
import { formatDuration } from '../format.ts';
import { normalizeSession } from '../storage.ts';
import { pushGreProgress } from '../sync.ts';

import { appendContent, bindShortcuts, questionPanel } from './question.ts';
import type { GreBank } from '../../../../shared/gre-bank.ts';
import { errorMessage } from '../../../../shared/validation.ts';
import { element } from '../../dom.ts';
import type { GreMode, GreScreenContext, GreSession } from '../types.ts';

export async function mountPractice(view: HTMLElement, { store, bank, signal, mode, params = new URLSearchParams(), navigate, accountId, onGreAttempt, getCheckinInfo }: GreScreenContext & { bank: GreBank; mode: GreMode; params?: URLSearchParams }) {
  const questions = new Map(bank.questions.map((question) => [question.id, question]));
  const materials = new Map(bank.materials.map((material) => [material.id, material]));
  const singleReview = mode === 'review';
  const archived = mode === 'resume' && params.has('report');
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
    const source = archived ? existing.archive?.find(item => item.id === params.get('report') && item.completed) : existing;
    if (!source) return navigate(`gre/bank/${bank.bank_id}`);
    session = normalizeSession(source);
  } else {
    const attempts = new Map(dayAttempts.map((item) => [item.questionId, item]));
    const exam = params.has('kind') ? beginExam(buildExamPlan(bank.questions, attempts, mode, params), params.get('prompt'), Date.now()) : undefined;
    const queue = exam ? exam.sections.flatMap(section => section.ids) : questionQueue(bank.questions, attempts, mode, params);
    if (!queue.length) return navigate(`gre/bank/${bank.bank_id}`);
    const round = newRound(queue, exam ? 0 : paceTarget(Number(params.get('pace'))));
    if (exam) round.exam = exam;
    session = await store.newSession(bank.bank_id, round, existing);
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

  let panelController = new AbortController();
  function clearPanel() {
    panelController.abort();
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
    clearPanel();
  }, { once: true });

  function syncProgressRemote() {
    void pushGreProgress(accountId, store, bank.bank_id).catch(() => {});
  }

  async function jumpTo(index: number, resume = false) {
    if (session.completed && !resume) {
      if (!session.exam && !archived && !session.answers?.[session.queue[index]]) return;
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
    clearPanel();
    if (signal.aborted) return;
    session = normalizeSession(session);
    const answers = session.answers ?? {};
    const locked = archived || !!session.exam;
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
        <h1 tabindex="-1">${archived ? '历史 · ' : ''}${session.exam?.kind === 'mock' ? (session.exam.shortened ? '缩短模考报告' : '完整模考报告') : session.exam ? '限时训练报告' : '自由练习报告'}</h1>
        <p>已答 ${answered} / ${session.queue.length} 题 · 答对 ${correct} 题 · 未答 ${session.queue.length - answered} 题 · 已答正确率 ${answered ? Math.round(correct * 100 / answered) + '%' : '—'} · 总用时 ${formatDuration(sessionElapsedMs)}</p>
        <div class="gre-breakdown"></div>
        <p class="gre-field-error" role="alert"></p>
        <table class="gre-report">
          <caption>分题型表现${pace ? ` · 每题目标 ${pace} 秒` : ''}</caption>
          <thead><tr><th>题型</th><th>已答 / 总题</th><th>正确率</th><th>平均用时</th>${pace ? '<th>超时</th>' : ''}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div class="gre-actions">
          <a class="primary-button" href="#gre/bank/${bank.bank_id}">返回题库</a>
          ${!archived && firstMissing >= 0 ? `<button class="outline-button" id="gre-resume-unanswered">${locked ? '另练未答题' : '补答未做题'}（${session.queue.length - answered} 题）</button>` : ''}
          ${checkinButton}
          ${!archived && wrong.length ? `<button class="outline-button" id="gre-retry-wrong">重练本轮错题（${wrong.length} 题）</button>` : ''}
          ${!archived && slow.length ? `<button class="outline-button" id="gre-retry-slow">重练超时题（${slow.length} 题）</button>` : ''}
          ${answered || locked ? '<button class="outline-button" id="gre-review-first" type="button">回看题目</button>' : ''}
        </div>
        <p class="gre-field-error" id="gre-checkin-status" role="alert"></p>
        <div class="checkin-history-row" id="gre-report-history" hidden></div>
        <div class="gre-completion-grid" aria-label="本轮题目回顾"></div>
      </section>`;
      showBreakdown(element(view, '.gre-breakdown'), session);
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
          if (archived) return;
          if (!locked && firstMissing >= 0 && !window.confirm('本轮报告将归档，未答题将无法继续补答。继续吗？')) return;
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
        if (session.exam) {
          const exam = session.exam;
          const n = exam.sections.findIndex(s => s.ids[0] === qid);
          if (exam.kind === 'mock' && n >= 0) {
            const heading = document.createElement('h3');
            heading.textContent = sectionName(exam, n);
            grid.append(heading);
          }
          btn.textContent = String(idx + 1) + (exam.marked.includes(qid) ? ' ⚑' : '');
        }
        btn.title = `${locked || record ? '回看' : '补答'}第 ${session.exam ? idx + 1 : item?.number ?? idx + 1} 题${over ? '，超时' : ''}`;
        if (!record) btn.textContent += locked ? ' 未答' : ' 补答';
        btn.setAttribute('aria-label', `${btn.title}，${record ? (record.correct ? '正确' : '错误') : '未答'}`);
        btn.addEventListener('click', () => void revisit(idx, !locked && !record));
        grid.append(btn);
      });
      view.querySelector('#gre-resume-unanswered')?.addEventListener('click', () => void (locked
        ? revisit(session.queue.filter(id => !answers[id])) : revisit(firstMissing, true)));
      view.querySelector('#gre-review-first')?.addEventListener('click', () => void revisit(locked ? 0 : reviewNeighbors(session, -1).next));
      window.scrollTo(0, 0);
      element(view, 'h1').focus({ preventScroll: true });
      return;
    }

    const skipped = locked && !answers[question.id];
    const feedback = answers[question.id] ?? (skipped
      ? { questionId: question.id, submitted: session.selections?.[question.id] ?? [], correct: false, durationMs: session.pendingTimes?.[question.id] } : null);

    const answeredCount = Object.keys(answers).length;
    const unanswered = nextUnanswered(session);
    const review = reviewIndex === null ? null : locked ? { previous: index - 1, next: index + 1 < session.queue.length ? index + 1 : -1 } : reviewNeighbors(session, index);
    const nextLabel = singleReview ? '返回题库' : review ? (review.next >= 0 ? '下一题' : '返回报告')
      : unanswered < 0 ? '完成本轮' : unanswered < index ? '补答未做题' : '下一题';
    const skipToReport = unanswered <= index;
    const isStarred = starredIds.has(question.id);
    const activeSelection = feedback?.submitted ?? session.selections?.[question.id] ?? session.selection;

    panelController = new AbortController();
    const panel = await questionPanel({ store, bank, signal: panelController.signal }, materials, question, urls, activeSelection, feedback);
    if (signal.aborted) return;
    view.innerHTML = `<section class="gre-practice" aria-labelledby="gre-question-title">
      <header class="gre-practice-meta">
        <div class="gre-practice-heading">
          <h1 id="gre-question-title"></h1>
          <span class="gre-type-badge">${QUESTION_TYPES[question.type]}</span>
          <span class="gre-group-badge" id="gre-question-group"></span>
          <div id="gre-tools"></div>
          <button type="button" class="outline-button gre-star-button" id="gre-star" aria-pressed="${isStarred}">${isStarred ? '★ 已收藏' : '☆ 收藏'}</button>
        </div>
        <div class="gre-practice-tools">
          <span class="gre-timer" title="本题用时 / 本轮总用时"></span>
          <button type="button" class="outline-button" id="gre-sheet-open" ${singleReview ? 'hidden' : ''}>答题卡 (${answeredCount}/${session.queue.length})</button>
          <div class="gre-practice-progress" ${singleReview ? 'hidden' : ''}><span>${index + 1} / ${session.queue.length}</span><progress max="${session.queue.length}" value="${index + 1}"></progress></div>
        </div>
      </header>
      ${panel.html(`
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
      `)}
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
    title.textContent = session.exam ? `第 ${index + 1} 题 · ${question.number}${session.exam.marked.includes(question.id) ? ' ⚑' : ''}` : `第 ${question.number} 题`;
    element(view, '#gre-question-group').textContent = question.group;
    updateTimerDisplay();

    const { form, selected, error } = panel.bind(view);
    if (!session.completed) mountQuestionTools(element(view, '#gre-tools'), {
      quant: bankCategory(bank.category) === 'gre' && question.section === 'quant', note: session.notes?.[question.id] ?? '',
      onNote(value) {
        void store.saveNote(bank.bank_id, session, question.id, value).catch(cause => { error.textContent = errorMessage(cause); });
      },
    });
    else if (session.notes?.[question.id]) {
      const notes = document.createElement('details');
      notes.innerHTML = '<summary>本题草稿</summary><p class="gre-original-text"></p>';
      element(notes, 'p').textContent = session.notes[question.id];
      element(view, '.gre-answer-scroll').append(notes);
    }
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
        const number = session.exam ? idx + 1 : item?.number ?? idx + 1;
        btn.textContent = `${number}${starredIds.has(qid) ? ' ★' : ''}${session.exam?.marked.includes(qid) ? ' ⚑' : ''}`;
        btn.setAttribute('aria-label', `第 ${number} 题，${record ? (record.correct ? '正确' : '错误') : '未答'}`);
        btn.disabled = !!review && !locked && !record;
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
      status.textContent = skipped ? '未答 · 未计入作答' : feedback.correct ? '回答正确' : '回答有误';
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

  bindShortcuts(view, signal);
  if (session.exam && !session.completed) {
    return runExam(view, session, { store, bank, signal, navigate, accountId, onGreAttempt }, async completed => {
      session = normalizeSession(completed);
      sessionElapsedMs = session.elapsedMs ?? 0;
      await render();
    });
  }

  await render();
}
