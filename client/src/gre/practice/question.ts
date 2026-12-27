import { COMPARISON_LABELS, QUESTION_TYPES } from '../../../../shared/gre-bank.ts';
import type { BankContent, BankMaterial, BankQuestion, GreBank, SourceLocation } from '../../../../shared/gre-bank.ts';
import { bindReader } from '../../ielts/reader.ts';
import { element } from '../../dom.ts';
import type { GreScreenContext, GreFeedback } from '../types.ts';

const comparisonLabels: Readonly<Partial<Record<string, string>>> = COMPARISON_LABELS;

export function appendContent(target: HTMLElement, data: BankContent, urls: ReadonlyMap<string, string>) {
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

export function bindShortcuts(view: HTMLElement, signal: AbortSignal) {
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        document.querySelector('dialog[open]') || (event.target instanceof Element && event.target.closest('textarea, select, [contenteditable]'))) return;
    const form = view.querySelector<HTMLFormElement>('.gre-answer-form');
    if (!form || !/^[1-9]$/.test(event.key)) return;
    const input = form.querySelectorAll<HTMLInputElement>('.gre-choices input')[Number(event.key) - 1];
    if (input && !input.disabled) { event.preventDefault(); input.click(); }
  }, { signal });
}

export async function questionPanel(
  { store, bank, signal }: Pick<GreScreenContext, 'store' | 'signal'> & { bank: GreBank },
  materials: ReadonlyMap<string, BankMaterial>, question: BankQuestion, urls: Map<string, string>,
  activeSelection: string[], feedback: GreFeedback | null,
) {
  const shared = question.material_ids.map((id) => {
    const material = materials.get(id);
    if (!material) throw new Error('题目引用的共享材料缺失。');
    return material;
  });
  const required = new Set([...question.prompt.asset_ids, ...shared.flatMap((material) => material.content.asset_ids),
    ...(feedback ? question.explanation?.asset_ids ?? [] : [])]);
  for (const id of required) {
    const blob = await store.asset(bank.bank_id, id);
    signal.throwIfAborted();
    if (!blob) throw new Error('题图缺失，请重新导入题包。');
    urls.set(id, URL.createObjectURL(blob));
  }

  const html = (actions: string) => `
      <div class="gre-practice-layout">
        <section class="gre-question-pane" aria-label="题目与材料">
          <div class="gre-question-scroll">
            <div class="gre-stimulus"></div>
            <section class="gre-prompt-block">${shared.length ? '<h2>题目</h2>' : ''}<div class="gre-prompt"></div></section>
            <details class="gre-origin"><summary>${feedback ? '原题与答案来源' : '原题来源'}</summary><p></p></details>
          </div>
        </section>
        <form class="gre-answer-form gre-answer-pane">
          <div class="gre-answer-scroll">
            <fieldset><legend class="gre-answer-legend">${QUESTION_TYPES[question.type]} · ${selectionHint(question)}</legend><div class="gre-choices"></div></fieldset>
            ${feedback ? '<section class="gre-feedback" aria-live="polite"><div class="gre-feedback-head"><strong></strong><span class="gre-feedback-time"></span></div><div class="gre-explanation"></div></section>' : ''}
          </div>
          <div class="gre-answer-bar">
            <p class="gre-field-error" role="alert"></p>
            ${actions}
          </div>
        </form>
      </div>
      <dialog class="gre-lightbox" aria-label="图片放大查看"><div class="gre-lightbox-head"><button type="button" class="outline-button gre-lightbox-close">关闭</button></div><img alt="原 PDF 题目或材料裁切图放大视图"></dialog>
    `;

  function bind(view: HTMLElement) {
    for (const material of shared) {
      const block = document.createElement('section');
      block.className = 'gre-material-block';
      const heading = document.createElement('h2');
      heading.textContent = material.title;
      block.append(heading);
      if (bank.category === 'ielts-listening' && material.content.text) {
        const play = document.createElement('button');
        play.type = 'button';
        play.className = 'outline-button';
        play.textContent = '播放听力';
        const hint = document.createElement('p');
        hint.className = 'gre-help';
        const fallback = document.createElement('p');
        fallback.className = 'gre-help';
        fallback.textContent = '未检测到本机英文语音，可安装英文语音或展开原文练习。';
        hint.setAttribute('role', 'status');
        const transcript = document.createElement('details');
        transcript.innerHTML = '<summary>查看听力原文</summary>';
        appendContent(transcript, { text: material.content.text, asset_ids: [] }, urls);
        block.append(play, fallback, hint, transcript);
        bindReader(play, hint, signal, () => material.content.text!);
        appendContent(block, { asset_ids: material.content.asset_ids }, urls);
      } else appendContent(block, material.content, urls);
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
    return { form, selected, error };
  }
  return { html, bind };
}
