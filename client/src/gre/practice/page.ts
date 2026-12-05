import { COMPARISON_LABELS, gradeQuestion, QUESTION_TYPES } from '../../../../shared/gre-bank.ts';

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

export async function mountPractice(view: HTMLElement, { store, bank, signal, mode, navigate }: GreScreenContext & { bank: GreBank; mode: GreMode }) {
  const questions = new Map(bank.questions.map((question) => [question.id, question]));
  const materials = new Map(bank.materials.map((material) => [material.id, material]));
  const dayAttempts = await store.attempts(bank.bank_id);
  if (signal.aborted) return;
  const existing = await store.session(bank.bank_id);
  if (signal.aborted) return;
  let session: GreSession;
  if (mode === 'resume') {
    if (!existing) return navigate(`gre/bank/${bank.bank_id}`);
    session = existing;
  } else {
    const wrong = new Set(dayAttempts.filter((item) => !item.lastCorrect).map((item) => item.questionId));
    const queue = bank.questions.filter((question) => mode === 'all' || mode === question.section ||
      mode === question.type || (mode === 'wrong' && wrong.has(question.id))).map((question) => question.id);
    if (!queue.length) return navigate(`gre/bank/${bank.bank_id}`);
    const random = crypto.getRandomValues(new Uint8Array(16));
    const next: GreSession = { id: Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join(''), queue, index: 0, selection: [], results: [], records: [], feedback: null };
    await store.newSession(bank.bank_id, next, existing);
    if (signal.aborted) return;
    session = next;
    history.replaceState(null, '', `#gre/practice/${bank.bank_id}/resume`);
  }
  let urls = new Map<string, string>();
  let busy = false;
  let reviewIndex: number | null = null;
  function clearImages() {
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls = new Map();
  }
  signal.addEventListener('abort', clearImages, { once: true });

  async function render() {
    clearImages();
    if (signal.aborted) return;
    const index = reviewIndex ?? session.index;
    const question = questions.get(session.queue[index]);
    if (!question) {
      const correct = session.results.filter(Boolean).length;
      view.innerHTML = `<section class="gre-practice gre-completion"><h1>本轮练习完成</h1><p>答对 ${correct} / ${session.results.length} 题</p><div class="gre-actions"><a class="primary-button" href="#gre/bank/${bank.bank_id}">返回题库</a>${session.records?.length ? '<button class="outline-button" id="gre-previous" type="button">回看已答题</button>' : ''}</div></section>`;
      view.querySelector('#gre-previous')?.addEventListener('click', () => { reviewIndex = session.index - 1; void render(); });
      return;
    }
    const feedback = reviewIndex === null ? session.feedback : session.records?.[index];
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
    view.innerHTML = `<section class="gre-practice" aria-labelledby="gre-question-title">
      <header class="gre-practice-meta">
        <div class="gre-practice-heading"><h1 id="gre-question-title"></h1><span class="gre-type-badge">${QUESTION_TYPES[question.type]}</span></div>
        <div class="gre-practice-progress"><span>${index + 1} / ${session.queue.length}</span><progress max="${session.queue.length}" value="${index + 1}"></progress></div>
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
            ${feedback ? '<section class="gre-feedback" aria-live="polite"><strong></strong><div class="gre-explanation"></div></section>' : ''}
          </div>
          <div class="gre-answer-bar">
            <p class="gre-field-error" role="alert"></p>
            <div class="gre-actions">
              ${index > 0 && session.records?.[index - 1] ? '<button type="button" class="outline-button" id="gre-previous">上一题</button>' : (!feedback ? '<span class="gre-shortcut-hint">按 1–9 快选</span>' : '<span></span>')}
              ${feedback ? `<button type="button" class="primary-button" id="gre-next">${reviewIndex === null ? '下一题' : '返回当前题'}</button>` : '<button type="submit" class="primary-button">提交答案</button>'}
            </div>
          </div>
        </form>
      </div>
      <dialog class="gre-lightbox" aria-label="图片放大查看"><div class="gre-lightbox-head"><button type="button" class="outline-button gre-lightbox-close">关闭</button></div><img alt="原 PDF 题目或材料裁切图放大视图"></dialog>
    </section>`;
    const title = element(view, '#gre-question-title');
    title.textContent = `第 ${question.number} 题`;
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
    if (question.type === 'text_completion') question.blanks.forEach((group, index) => {
      const field = document.createElement('fieldset');
      const title = document.createElement('legend');
      title.textContent = `第 ${index + 1} 空`;
      field.append(title);
      choices.append(field);
      for (const id of group) blankFields.set(id, { field, name: `blank-${index}` });
    });
    for (const option of question.options) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      const blank = blankFields.get(option.id);
      const checked = (feedback?.submitted ?? session.selection).includes(option.id);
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
    view.querySelector('#gre-previous')?.addEventListener('click', () => void act(async () => { reviewIndex = index - 1; await render(); }));
    if (feedback) {
      const status = element(view, '.gre-feedback strong');
      status.textContent = feedback.correct ? '回答正确' : '回答有误';
      status.className = feedback.correct ? 'gre-correct' : 'gre-field-error';
      if (question.explanation) appendContent(element(view, '.gre-explanation'), question.explanation, urls);
      const next = element(view, '#gre-next');
      next.addEventListener('click', () => void act(async () => {
        if (reviewIndex !== null) reviewIndex = null;
        else session = await store.advance(bank.bank_id, session);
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
          const submitted = selected();
          const correct = gradeQuestion(question, submitted);
          session = await store.submit(bank.bank_id, session, { questionId: question.id, submitted, correct });
          await render();
        });
      });
    }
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
