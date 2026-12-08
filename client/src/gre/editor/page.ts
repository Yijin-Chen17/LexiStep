import { QUESTION_TYPES } from '../../../../shared/gre-bank.ts';
import { writeBundle } from '../bundle.ts';
import { randomGreId } from '../crypto.ts';
import { pushGreBank } from '../sync.ts';
import { parseAnswerTable, splitAnswerKey, suggestQuestionBoxes, textRows } from '../importer/extract.ts';
import { scanMixedPdf } from '../importer/mixed.ts';
import { cropPage, openPdf, pageText, paintCrop, paintPage } from '../importer/pdf.ts';
import { draftQuestionIssues, makeQuestion, mergeMixedPdfDraft, publishDraft } from './draft.ts';

import type { PDFPageProxy } from 'pdfjs-dist';
import type { Box, SourceLocation, SourceRegion, Subject } from '../../../../shared/gre-bank.ts';
import { errorMessage, isFiniteNumber } from '../../../../shared/validation.ts';
import { element } from '../../dom.ts';
import type { DraftDocument, DraftMaterial, DraftQuestion, DraftQuestionType, GreDraft, GreScreenContext } from '../types.ts';

type DraftItem = DraftQuestion | DraftMaterial;
interface VisibleRegion {
  item: DraftItem;
  region: SourceRegion;
  index: number;
}

type Drawing = {
  start: [number, number];
  element: HTMLElement;
  resize: boolean;
  pointerId: number;
} & ({ region?: undefined } | (VisibleRegion & { original: Box }));

type AnswerSources = Map<string, { labels: string; page: SourceLocation } | null>;
type EditorField = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function isDraftQuestionType(value: string): value is DraftQuestionType {
  return value === 'unsupported' || Object.hasOwn(QUESTION_TYPES, value);
}

const parseLabels = (value: string) => value.toUpperCase().split(/[,，、\s]+/).filter(Boolean);

export function downloadZip(blob: Blob, id: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${id}.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

function encodeBlobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('题包编码失败。'));
    reader.readAsDataURL(blob);
  });
}

export async function mountEditor(view: HTMLElement, { store, draft, navigate, signal, accountId }: GreScreenContext & { draft: GreDraft }) {
  const isShared = draft.target === 'shared';
  view.innerHTML = `<section class="gre-page gre-editor">
    <div class="page-intro"><div><h1>校对 PDF 题目</h1><p class="page-subtitle" id="gre-draft-title"></p></div><a class="outline-button" href="#${isShared ? 'admin-books' : 'gre'}">${isShared ? '返回公共资料管理' : '返回题库'}</a></div>
    <div class="gre-editor-layout">
      <section class="gre-pdf-pane" aria-label="PDF 原页">
        <div class="gre-pager">
          <button type="button" class="outline-button" id="gre-prev">上一页</button>
          <input type="number" id="gre-page-number" aria-label="页码" min="1" value="1" step="1">
          <span id="gre-doc-count"></span><button type="button" class="outline-button" id="gre-forward">下一页</button>
          <button type="button" class="outline-button gre-touch-draw" id="gre-touch-draw" aria-pressed="false">框选</button>
          <button type="button" class="outline-button" id="gre-cancel" hidden>取消处理</button>
        </div>
        <details class="gre-pdf-tools">
          <summary>PDF 工具</summary>
          <div class="gre-pdf-tool-fields">
            <div class="gre-toolbar"><label>源 PDF <select id="gre-doc"></select></label>
              <label>缩放 <select id="gre-zoom"><option value="100">适合宽度</option><option value="150">150%</option><option value="200">200%</option></select></label></div>
            <div class="gre-toolbar"><label>框选操作 <select id="gre-draw-mode">
              <option value="question">新建题框</option><option value="append">补充到选中题或材料</option><option value="material">新建共享材料</option>
            </select></label><label>栏数 <select id="gre-columns"><option value="1">单栏</option><option value="2">双栏</option></select></label>
            <button type="button" class="outline-button" id="gre-suggest">建议本页题框</button></div>
            <div class="gre-toolbar"><label>新题章节 <input type="text" id="gre-default-group" maxlength="120" value="Set 1"></label>
              <label>科目 <select id="gre-default-subject"><option value="verbal">Verbal</option><option value="quant">Quant</option></select></label></div>
            <div class="gre-toolbar"><label>起始页 <input type="number" id="gre-range-start" min="1" step="1" value="1"></label>
              <label>结束页 <input type="number" id="gre-range-end" min="1" step="1" value="1"></label>
              <button type="button" class="primary-button" id="gre-scan-mixed">识别题目和答案</button>
              <button type="button" class="outline-button" id="gre-suggest-range">仅建议范围内题框</button></div>
            <p class="gre-help">识别混排 PDF 时，页码范围需包含题目和答案。可在原页画框，拖动边框或右下角可调整区域。</p>
          </div>
        </details>
        <p class="gre-help" id="gre-mixed-status" role="status"></p>
        <p class="gre-help" id="gre-pdf-status" role="status">正在打开 PDF…</p>
        <div class="gre-canvas-scroll" role="region" aria-label="PDF 页面" tabindex="0"><div id="gre-canvas-stage" class="gre-canvas-stage" hidden>
          <canvas id="gre-pdf-canvas" aria-label="PDF 原页"></canvas><div id="gre-overlay"></div></div></div>
      </section>
      <section class="gre-edit-pane" aria-label="题目核对">
        <div class="gre-edit-scroll" role="region" aria-label="校对字段和发布工具" tabindex="0">
        <section class="gre-editor-block"><h2>题目与共享材料</h2>
          <select id="gre-current-item" aria-label="当前编辑"></select><p id="gre-item-summary" class="gre-help"></p>
          <div id="gre-item-editor"></div>
        </section>
        <section class="gre-editor-block"><h2>答案表</h2>
          <p class="gre-help">每行一题，例如 1:B 或 Set 2 | 1:A,C。章节省略时使用「PDF 工具」中的新题章节。</p>
          <textarea id="gre-answer-table" aria-label="粘贴答案表" rows="5" placeholder="1:B&#10;2:A,C"></textarea>
          <div class="gre-actions"><button class="outline-button" id="gre-read-answers" type="button">读取本页文字</button>
          <button class="outline-button" id="gre-read-answer-range" type="button">读取左侧页码范围</button>
          <button class="outline-button" id="gre-apply-answers" type="button">配对答案</button></div>
          <p class="gre-help" id="gre-answers-status" role="status"></p></section>
        <section class="gre-editor-block"><h2>发布题库</h2>
          <label class="gre-check"><input id="gre-ready-only" type="checkbox">仅发布已核对的题</label>
          <div class="gre-actions"><button class="outline-button" id="gre-export" type="button">导出 ZIP</button>
          <button class="${isShared ? 'outline-button' : 'primary-button'}" id="gre-publish" type="button">${isShared ? '加入私人题库' : '加入或更新题库'}</button>
          ${isShared ? '<button class="primary-button" id="gre-publish-shared" type="button">发布到公共资料库</button>' : ''}</div>
          <p id="gre-editor-status" class="gre-help" role="status"></p><ul id="gre-release-issues" class="gre-help" hidden></ul></section>
        </div>
        <div class="gre-review-bar" id="gre-review-bar" hidden>
          <p class="gre-help" id="gre-review-status" role="status" tabindex="-1"></p>
          <button type="button" class="primary-button" id="gre-review-next" aria-describedby="gre-review-status">确认并下一题</button>
        </div>
      </section>
    </div>
  </section>`;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => element<T>(view, selector);
  const stage = $<HTMLElement>('#gre-canvas-stage');
  const canvas = $<HTMLCanvasElement>('#gre-pdf-canvas');
  const overlay = $('#gre-overlay');
  const status = $('#gre-editor-status');
  const pane = $('#gre-item-editor');
  const editScroll = $('.gre-edit-scroll');
  const pdfScroll = $('.gre-canvas-scroll');
  const reviewBar = $('#gre-review-bar');
  const reviewStatus = $('#gre-review-status');
  const reviewNext = $<HTMLButtonElement>('#gre-review-next');
  const touchDraw = $('#gre-touch-draw');
  const select = $<HTMLSelectElement>('#gre-current-item');
  const docSelect = $<HTMLSelectElement>('#gre-doc');
  const pageNumber = $<HTMLInputElement>('#gre-page-number');
  const rangeStart = $<HTMLInputElement>('#gre-range-start');
  const rangeEnd = $<HTMLInputElement>('#gre-range-end');
  const pdfStatus = $('#gre-pdf-status');
  const mixedStatus = $('#gre-mixed-status');
  const answerTable = $<HTMLTextAreaElement>('#gre-answer-table');
  const answerStatus = $('#gre-answers-status');
  const pdfs = new Map<string, ReturnType<typeof openPdf>>();
  let candidateEvidence: AnswerSources = new Map();
  let selected = (draft.questions.find((item) => !item.verified) ?? draft.questions[0] ?? draft.materials[0])?.id ?? '';
  let renderedSelection: string | undefined;
  let activeRegion = 0;
  let painting: AbortController | undefined;
  let previewFrame: AbortController | undefined;
  let drawing: Drawing | undefined;
  let page: PDFPageProxy | undefined;
  let displayedDocument: string | undefined;
  let activeOperation: AbortController | undefined;
  let saveQueue = Promise.resolve();
  let latestSaveError: unknown;
  $('#gre-draft-title').textContent = draft.title;
  const current = () => draft.questions.find((item) => item.id === selected) ?? draft.materials.find((item) => item.id === selected);
  const currentDocument = () => {
    const document = draft.documents.find((doc) => doc.id === docSelect.value);
    if (!document) throw new Error('找不到原 PDF，请重新建立草稿。');
    return document;
  };
  const group = () => $<HTMLInputElement>('#gre-default-group').value.trim() || 'Set 1';
  const subject = (): Subject => $<HTMLSelectElement>('#gre-default-subject').value === 'quant' ? 'quant' : 'verbal';
  const show = (message: string, error = false, node = status) => {
    if (signal.aborted) return;
    node.textContent = message;
    node.classList.toggle('gre-field-error', error);
  };
  for (const doc of draft.documents) docSelect.add(new Option(`${doc.role === 'answers' ? '答案 · ' : ''}${doc.filename}`, doc.id));
  rangeEnd.value = String(currentDocument().page_count);

  function save() {
    const value = structuredClone(draft);
    saveQueue = saveQueue.then(async () => {
      try { await store.saveDraft(value); latestSaveError = undefined; }
      catch (error) { latestSaveError = error; show(`草稿保存失败：${errorMessage(error)}`, true); }
    });
  }

  function changed(item: DraftItem) {
    if ('verified' in item) item.verified = false;
    else for (const question of draft.questions) if (question.materialIds.includes(item.id)) question.verified = false;
  }

  async function docInstance(id: string) {
    let pdf = pdfs.get(id);
    if (!pdf) {
      pdf = store.sourcePdf(draft.id, id).then((file) => {
        if (!file) throw new Error('找不到原 PDF，请重新建立草稿。');
        return openPdf(file, { signal });
      }).catch((error) => { pdfs.delete(id); throw error; });
      pdfs.set(id, pdf);
    }
    return (await pdf).document;
  }

  function focusBox(box?: Box) {
    if (!box) return;
    const scroll = pdfScroll;
    const [x, y, width, height] = box;
    const top = stage.offsetHeight * y;
    const bottom = top + stage.offsetHeight * height;
    const left = stage.offsetWidth * x;
    const right = left + stage.offsetWidth * width;
    if (top < scroll.scrollTop || bottom > scroll.scrollTop + scroll.clientHeight) {
      scroll.scrollTop = Math.min(top - 8, (top + bottom - scroll.clientHeight) / 2);
    }
    if (left < scroll.scrollLeft || right > scroll.scrollLeft + scroll.clientWidth) {
      scroll.scrollLeft = Math.min(left - 8, (left + right - scroll.clientWidth) / 2);
    }
  }

  async function showPage(box?: Box) {
    painting?.abort();
    const frame = new AbortController();
    painting = frame;
    const combined = AbortSignal.any([signal, frame.signal]);
    page = undefined;
    stage.hidden = true;
    const doc = currentDocument();
    const oldPage = pageNumber.valueAsNumber || 1;
    const number = Math.max(1, Math.min(doc.page_count, oldPage));
    pageNumber.max = String(doc.page_count);
    rangeStart.max = rangeEnd.max = String(doc.page_count);
    pageNumber.value = String(number);
    $<HTMLElement>('#gre-doc-count').textContent = `/ ${doc.page_count}`;
    $<HTMLButtonElement>('#gre-prev').disabled = number <= 1;
    $<HTMLButtonElement>('#gre-forward').disabled = number >= doc.page_count;
    show('正在渲染页面…', false, pdfStatus);
    try {
      const pdf = await docInstance(doc.id);
      const next = await pdf.getPage(number);
      if (combined.aborted) return;
      const nextCanvas = document.createElement('canvas');
      await paintPage(next, nextCanvas, Math.min(1400, 850 * (devicePixelRatio || 1)), combined);
      if (combined.aborted) return;
      canvas.width = nextCanvas.width;
      canvas.height = nextCanvas.height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('无法打开 PDF 画布。');
      context.drawImage(nextCanvas, 0, 0);
      nextCanvas.width = nextCanvas.height = 0;
      page = next;
      displayedDocument = doc.id;
      stage.hidden = false;
      show('', false, pdfStatus);
      renderRegions();
      if (box) focusBox(box);
      else pdfScroll.scrollTo(0, 0);
    } catch (error) {
      if (!combined.aborted) show(errorMessage(error), true, pdfStatus);
    }
  }

  function visibleRegions(): VisibleRegion[] {
    return [...draft.materials, ...draft.questions].flatMap((item) => item.source.flatMap((region, index) =>
      region.document_id === docSelect.value && region.page === pageNumber.valueAsNumber ? [{ item, region, index }] : []));
  }

  function position(element: HTMLElement, [x, y, width, height]: Box) {
    Object.assign(element.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` });
  }

  function renderRegions() {
    overlay.replaceChildren();
    for (const { item, region, index } of visibleRegions()) {
      const element = document.createElement('div');
      element.className = `gre-region${item.id === selected && activeRegion === index ? ' selected' : ''}${'verified' in item ? '' : ' material'}`;
      element.dataset.item = item.id;
      element.dataset.region = String(index);
      const label = document.createElement('span');
      label.textContent = 'number' in item ? item.number : item.title;
      const resize = document.createElement('span');
      resize.className = 'gre-region-grip';
      element.append(label, resize);
      position(element, region.box);
      overlay.append(element);
    }
    const item = current();
    const evidence = item && 'verified' in item ? item.answerPage : null;
    if (evidence?.box && evidence.document_id === docSelect.value && evidence.page === pageNumber.valueAsNumber) {
      const mark = document.createElement('div');
      mark.className = 'gre-answer-highlight';
      position(mark, evidence.box);
      overlay.append(mark);
    }
  }

  function moveTo(region: SourceLocation, index: number) {
    activeRegion = index;
    const changeDocument = docSelect.value !== region.document_id;
    docSelect.value = region.document_id;
    if (changeDocument) {
      rangeStart.value = '1';
      rangeEnd.value = String(currentDocument().page_count);
    }
    pageNumber.value = String(region.page);
    renderItem();
    if (displayedDocument === region.document_id && page?.pageNumber === region.page) focusBox(region.box);
    else return showPage(region.box);
  }

  function renderItems() {
    select.replaceChildren(new Option('选择题目或材料', ''));
    for (const item of draft.questions) select.add(new Option(`${item.verified ? '✓ ' : ''}${item.group} · 第 ${item.number} 题`, item.id));
    for (const item of draft.materials) select.add(new Option(`材料 · ${item.title}`, item.id));
    select.value = selected;
    const ready = draft.questions.filter((question) => question.verified && !draftQuestionIssues(draft, question).length).length;
    $('#gre-item-summary').textContent = `${draft.questions.length} 题 · ${ready} 题已核对 · ${draft.materials.length} 个共享材料`;
  }

  function renderItem() {
    previewFrame?.abort();
    renderRegions();
    if (renderedSelection !== selected) {
      editScroll.scrollTop = 0;
      renderedSelection = selected;
    }
    const item = current();
    const question = !!item && 'verified' in item;
    reviewBar.hidden = !question;
    if (!question) renderItems();
    if (!item) { pane.innerHTML = '<p class="gre-help">在 PDF 上画一个题框，或生成本页候选。</p>'; return; }
    pane.innerHTML = `<div class="gre-item-fields">${question ? `
      <label>正确选项 <input name="answers" placeholder="B 或 A,C" maxlength="60"></label>
      ${item.answerPage?.box ? '<figure class="gre-answer-proof"><figcaption>原页答案</figcaption><canvas aria-label="答案表原文"></canvas></figure>' : ''}
      <p id="gre-question-issues" class="gre-help" hidden></p>
      <label>原选项标签 <input name="labels" placeholder="A,B,C,D,E" maxlength="60"></label>
      ${item.type === 'text_completion' ? '<label>每空选项（用 | 分隔）<input name="blanks" placeholder="A,B,C | D,E,F"></label>' : ''}
      <div class="gre-toolbar"><label>原题号 <input name="number" maxlength="80"></label><label>章节 <input name="group" maxlength="120"></label></div>
      <div class="gre-toolbar"><label>科目 <select name="section"><option value="verbal">Verbal</option><option value="quant">Quant</option></select></label>
      <label>题型 <select name="type">${Object.entries(QUESTION_TYPES).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}<option value="unsupported">暂不支持</option></select></label></div>
      ${item.type === 'multiple_choice' ? '<div class="gre-toolbar"><label>最少选择 <input name="min" type="number" min="1" max="12"></label><label>最多选择 <input name="max" type="number" min="1" max="12"></label></div>' : ''}
      <label>答案依据 <textarea name="evidence" maxlength="1500" rows="2" placeholder="记录书册或答案核对依据"></textarea></label>
      <div class="gre-actions"><button type="button" class="outline-button" id="gre-mark-answer">把当前页标为答案来源</button>
      <button type="button" class="text-button" id="gre-open-answer"${item.answerPage ? '' : ' hidden'}>查看答案来源</button><button type="button" class="text-button" id="gre-clear-answer">清除答案页</button></div>
      <p id="gre-evidence-label" class="gre-help"></p><label>解析（可选）<textarea name="explanation" rows="2" maxlength="20000"></textarea></label>
      <div id="gre-material-links"></div>
      <label class="gre-check"><input type="checkbox" name="verified">已核对题面、选项和答案</label>
      ` : '<label>材料名称 <input name="title" maxlength="200"></label>'}
      <div id="gre-region-list" class="gre-actions"></div>
      <div class="gre-actions"><button type="button" class="text-button" id="gre-region-earlier">区域前移</button><button type="button" class="text-button" id="gre-region-later">区域后移</button></div>
      <div class="gre-actions"><button type="button" class="text-button" id="gre-delete-region">删除选中区域</button>
      <button type="button" class="text-button" id="gre-delete-item">${question ? '删除此题' : '删除此材料'}</button></div>
    </div>`;
    const bindField = <T extends EditorField = HTMLInputElement>(name: string, value: string, assign: (field: T) => void) => {
      const field = element<T>(pane, `[name="${name}"]`);
      field.value = value;
      field.addEventListener('input', () => {
        assign(field);
        changed(item);
        if (question) {
          element<HTMLInputElement>(pane, '[name="verified"]').checked = false;
          updateIssues(item);
        }
        save();
      });
      return field;
    };

    if (question) {
      bindField('number', item.number, (field) => { item.number = field.value.trim(); });
      bindField('group', item.group, (field) => { item.group = field.value.trim(); });
      bindField<HTMLSelectElement>('section', item.section, (field) => { item.section = field.value === 'quant' ? 'quant' : 'verbal'; });
      const type = bindField<HTMLSelectElement>('type', item.type, (field) => {
        if (isDraftQuestionType(field.value)) item.type = field.value;
      });
      type.addEventListener('change', () => {
        if (item.type === 'quantitative_comparison') { item.section = 'quant'; item.labels = ['A', 'B', 'C', 'D']; }
        if (item.type === 'sentence_equivalence' || item.type === 'text_completion') item.section = 'verbal';
        save();
        renderItem();
      });
      if (item.type === 'multiple_choice') {
        for (const key of ['min', 'max'] as const) {
          bindField(key, item[key]?.toString() ?? '', (field) => {
            item[key] = isFiniteNumber(field.valueAsNumber) ? field.valueAsNumber : null;
          });
        }
      }
      if (item.type === 'text_completion') {
        bindField('blanks', (item.blanks ?? []).map((group) => group.join(',')).join(' | '),
          (field) => { item.blanks = field.value.split(/[|｜]/).map(parseLabels); });
      }
      bindField('labels', item.labels.join(','), (field) => { item.labels = parseLabels(field.value); });
      bindField('answers', item.answers.join(','), (field) => { item.answers = parseLabels(field.value); });
      bindField<HTMLTextAreaElement>('evidence', item.evidence, (field) => { item.evidence = field.value.trim(); });
      bindField<HTMLTextAreaElement>('explanation', item.explanation, (field) => { item.explanation = field.value.trim(); });
      const verified = element<HTMLInputElement>(pane, '[name="verified"]');
      verified.checked = item.verified;
      verified.addEventListener('change', () => {
        item.verified = verified.checked && !draftQuestionIssues(draft, item).length;
        verified.checked = item.verified;
        updateIssues(item);
        save();
      });
    } else {
      bindField('title', item.title, (field) => { item.title = field.value.trim(); });
    }
    item.source.forEach((region, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'outline-button';
      button.textContent = `区域 ${index + 1} · 第 ${region.page} 页`;
      button.setAttribute('aria-pressed', String(index === activeRegion));
      button.addEventListener('click', () => moveTo(region, index));
      element(pane, '#gre-region-list').append(button);
    });
    for (const [buttonId, offset] of [['#gre-region-earlier', -1], ['#gre-region-later', 1]] as const) {
      const button = element<HTMLButtonElement>(pane, buttonId);
      const destination = activeRegion + offset;
      button.disabled = !item.source[activeRegion] || !item.source[destination];
      button.addEventListener('click', () => {
        [item.source[activeRegion], item.source[destination]] = [item.source[destination], item.source[activeRegion]];
        activeRegion = destination;
        changed(item);
        save();
        renderItem();
      });
    }
    element<HTMLButtonElement>(pane, '#gre-delete-region').disabled = !item.source[activeRegion];
    element<HTMLButtonElement>(pane, '#gre-delete-region').addEventListener('click', () => {
      item.source.splice(activeRegion, 1);
      activeRegion = Math.max(0, activeRegion - 1);
      changed(item);
      save();
      renderItem();
    });
    element(pane, '#gre-delete-item').addEventListener('click', () => {
      if (!window.confirm(question ? '删除这道草稿题？' : '删除共享材料并解除引用？')) return;
      if (question) draft.questions = draft.questions.filter((candidate) => candidate.id !== item.id);
      else {
        changed(item);
        draft.materials = draft.materials.filter((candidate) => candidate.id !== item.id);
        for (const candidate of draft.questions) candidate.materialIds = candidate.materialIds.filter((id) => id !== item.id);
      }
      selected = '';
      activeRegion = 0;
      save();
      renderItem();
    });
    if (question) {
      const canvas = pane.querySelector<HTMLCanvasElement>('.gre-answer-proof canvas');
      const source = item.answerPage;
      const box = source?.box;
      if (canvas && source && box) {
        previewFrame = new AbortController();
        const previewSignal = AbortSignal.any([signal, previewFrame.signal]);
        void docInstance(source.document_id).then((pdf) => pdf.getPage(source.page)).then((page) =>
          paintCrop(page, box, canvas, previewSignal, 840)).catch(() => {
          if (!previewSignal.aborted) canvas.replaceWith('预览失败，可打开答案来源核对。');
        });
      }
      for (const material of draft.materials) {
        const label = document.createElement('label');
        label.className = 'gre-check';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = item.materialIds.includes(material.id);
        box.addEventListener('change', () => {
          item.materialIds = box.checked ? [...item.materialIds, material.id] : item.materialIds.filter((id) => id !== material.id);
          changed(item);
          element<HTMLInputElement>(pane, '[name="verified"]').checked = false;
          updateIssues(item);
          save();
        });
        label.append(box, `引用材料：${material.title}`);
        element(pane, '#gre-material-links').append(label);
      }
      element(pane, '#gre-mark-answer').addEventListener('click', () => {
        item.answerPage = { document_id: docSelect.value, page: pageNumber.valueAsNumber };
        changed(item);
        updateIssues(item);
        save();
        renderItem();
      });
      element(pane, '#gre-clear-answer').addEventListener('click', () => {
        item.answerPage = null;
        changed(item);
        updateIssues(item);
        save();
        renderItem();
      });
      element(pane, '#gre-open-answer').addEventListener('click', () => {
        if (item.answerPage) void moveTo(item.answerPage, activeRegion);
      });
      element(pane, '#gre-evidence-label').textContent = item.answerPage
        ? `${draft.documents.find((doc) => doc.id === item.answerPage?.document_id)?.filename ?? item.answerPage.document_id} · 第 ${item.answerPage.page} 页` : '尚未标记答案页';
      updateIssues(item);
    }
  }

  function updateIssues(item: DraftQuestion) {
    const issues = draftQuestionIssues(draft, item);
    const issueDetails = element(pane, '#gre-question-issues');
    issueDetails.hidden = !issues.length;
    issueDetails.textContent = issues.join(' · ');
    const hasNext = draft.questions.some((question) => question !== item && !question.verified);
    reviewNext.disabled = issues.length > 0 || (item.verified && !hasNext);
    reviewNext.textContent = hasNext ? (item.verified ? '下一道待核对题' : '确认并下一题') : (item.verified ? '全部已核对' : '确认核对');
    show(issues.length ? `第 ${item.number} 题有 ${issues.length} 项待修正` : `第 ${item.number} 题${item.verified ? ' · 已核对' : ''} · ${item.group}`, issues.length > 0, reviewStatus);
    renderItems();
  }

  reviewNext.addEventListener('click', () => {
    const item = current();
    if (!item || !('verified' in item) || reviewNext.disabled) return;
    if (!item.verified) {
      item.verified = true;
      save();
    }
    const index = draft.questions.indexOf(item);
    const next = [...draft.questions.slice(index + 1), ...draft.questions.slice(0, index)].find((question) => !question.verified);
    if (next) {
      selected = next.id;
      activeRegion = 0;
      if (next.source.length) void moveTo(next.source[0], 0);
      else renderItem();
    } else {
      element<HTMLInputElement>(pane, '[name="verified"]').checked = true;
      updateIssues(item);
      show('所有题目已核对，可以发布。', false, reviewStatus);
    }
    if (reviewNext.disabled) reviewStatus.focus({ preventScroll: true });
  });

  function point(event: PointerEvent): [number, number] {
    const rect = stage.getBoundingClientRect();
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
  }

  function sketch(event: PointerEvent, drawing: Drawing): Box {
    const [x, y] = point(event);
    const [a, b] = drawing.start;
    if (!drawing.region) return [Math.min(a, x), Math.min(b, y), Math.abs(x - a), Math.abs(y - b)];
    const [lx, ly, width, height] = drawing.original;
    if (drawing.resize) return [lx, ly, Math.max(0.01, Math.min(1 - lx, width + x - a)), Math.max(0.01, Math.min(1 - ly, height + y - b))];
    return [Math.max(0, Math.min(1 - width, lx + x - a)), Math.max(0, Math.min(1 - height, ly + y - b)), width, height];
  }

  overlay.addEventListener('pointerdown', (event) => {
    if (!page || activeOperation || event.button !== 0 || drawing) return;
    if (event.pointerType === 'touch' && touchDraw.getAttribute('aria-pressed') !== 'true') return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const existing = target.closest<HTMLElement>('[data-item]');
    const candidate = existing && visibleRegions().find(({ item, index }) => item.id === existing.dataset.item && index === Number(existing.dataset.region));
    const element = existing || document.createElement('div');
    if (!existing) { element.className = 'gre-region selected'; overlay.append(element); }
    const stroke = { start: point(event), element, resize: target.classList.contains('gre-region-grip'), pointerId: event.pointerId };
    drawing = candidate ? { ...stroke, ...candidate, original: candidate.region.box } : stroke;
    overlay.setPointerCapture(event.pointerId);
  });
  overlay.addEventListener('pointermove', (event) => {
    if (drawing?.pointerId === event.pointerId) position(drawing.element, sketch(event, drawing));
  });
  overlay.addEventListener('pointercancel', () => { drawing = undefined; renderRegions(); });
  overlay.addEventListener('pointerup', (event) => {
    if (drawing?.pointerId !== event.pointerId) return;
    const box = sketch(event, drawing);
    const prior = drawing;
    drawing = undefined;
    if (prior.region) {
      selected = prior.item.id;
      activeRegion = prior.index;
      if (box.some((value, index) => Math.abs(value - prior.original[index]) > 0.001)) {
        prior.region.box = box;
        changed(prior.item);
        save();
      }
    } else if (box[2] >= 0.015 && box[3] >= 0.015) {
      const region = { document_id: docSelect.value, page: pageNumber.valueAsNumber, box };
      const mode = $<HTMLSelectElement>('#gre-draw-mode').value;
      if (mode === 'append') {
        const item = current();
        if (!item) { show('请先选择要补充的题目或材料。', true); renderRegions(); return; }
        item.source.push(region);
        activeRegion = item.source.length - 1;
        changed(item);
      } else if (mode === 'material') {
        const material = { id: randomGreId(), title: `共享材料 ${draft.materials.length + 1}`, source: [region] };
        draft.materials.push(material);
        selected = material.id;
        activeRegion = 0;
      } else {
        let number = draft.questions.length + 1;
        while (draft.questions.some((item) => item.group === group() && item.number === String(number) && item.source[0]?.document_id === region.document_id)) number += 1;
        const item = makeQuestion({ number: String(number), group: group(), section: subject(), source: region });
        draft.questions.push(item);
        selected = item.id;
        activeRegion = 0;
      }
      save();
    }
    renderItem();
  });

  async function perform(operation: (signal: AbortSignal) => Promise<void>, errorTarget = status) {
    if (activeOperation || signal.aborted) return;
    activeOperation = new AbortController();
    const operationSignal = AbortSignal.any([signal, activeOperation.signal]);
    $<HTMLButtonElement>('#gre-cancel').hidden = false;
    try { await operation(operationSignal); }
    catch (error) { show(operationSignal.aborted ? '已取消处理。' : errorMessage(error), !operationSignal.aborted, errorTarget); }
    finally { activeOperation = undefined; $<HTMLButtonElement>('#gre-cancel').hidden = true; }
  }
  $<HTMLButtonElement>('#gre-cancel').addEventListener('click', () => activeOperation?.abort());
  touchDraw.addEventListener('click', () => {
    touchDraw.setAttribute('aria-pressed', String(touchDraw.getAttribute('aria-pressed') !== 'true'));
  });
  const zoom = $<HTMLSelectElement>('#gre-zoom');
  zoom.addEventListener('change', () => { stage.style.width = `${zoom.value}%`; });
  docSelect.addEventListener('change', () => {
    pageNumber.value = rangeStart.value = '1';
    rangeEnd.value = String(currentDocument().page_count);
    void showPage();
  });
  pageNumber.addEventListener('change', () => void showPage());
  for (const [button, delta] of [['#gre-prev', -1], ['#gre-forward', 1]] as const) $(button).addEventListener('click', () => {
    pageNumber.value = String(pageNumber.valueAsNumber + delta);
    void showPage();
  });
  select.addEventListener('change', () => {
    selected = select.value;
    const region = current()?.source[0];
    if (region) moveTo(region, 0);
    else renderItem();
  });
  function checkRange(doc: DraftDocument, start: number, end: number) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || start > end || end > doc.page_count) {
      throw new Error(`请输入 1 至 ${doc.page_count} 之间的有效起止页。`);
    }
  }

  $<HTMLButtonElement>('#gre-scan-mixed').addEventListener('click', () => void perform(async (operationSignal) => {
    const doc = currentDocument();
    const start = rangeStart.valueAsNumber;
    const end = rangeEnd.valueAsNumber;
    checkRange(doc, start, end);
    const pdf = await docInstance(doc.id);
    const groupName = group();
    const columns = Number($<HTMLSelectElement>('#gre-columns').value);
    const section = subject();
    async function* sourcePages() {
      for (let number = start; number <= end; number += 1) {
        operationSignal.throwIfAborted();
        show(`正在识别第 ${number} 页（结束页 ${end}）…`, false, mixedStatus);
        const source = await pdf.getPage(number);
        try { yield { page: number, items: await pageText(source) }; }
        finally { source.cleanup(); }
      }
    }
    const result = await scanMixedPdf(sourcePages(), { columns, defaultGroup: groupName });
    operationSignal.throwIfAborted();
    if (!result.textPages) throw new Error('这个范围没有可读的文字层，可以直接在扫描页上手工框题并录入答案。');
    if (!result.questions.length) throw new Error('未找到可识别的题组。普通练习卷请包含答案表，扫描件可在原页手工框题。');
    const { added, paired, updated } = mergeMixedPdfDraft(draft, doc.id, result, section);
    if (added.length || paired || updated) save();
    if (added.length) {
      selected = added[0].id;
      moveTo(added[0].source[0], 0);
    } else renderItem();
    const missing = result.questions.filter((item) => !item.answer).length;
    const issues = [missing && `${missing} 题未找到可配对答案`, result.skipped.length && `${result.skipped.length} 个题框需手工处理`,
      result.duplicateQuestions && `${result.duplicateQuestions} 组重复题号需核对`].filter(Boolean);
    show(`识别 ${result.questions.length} 题，${result.questions.length - missing} 题有答案依据。新增 ${added.length} 题，更新 ${updated} 题。${issues.length ? `${issues.join('，')}。` : ''}请核对后发布。`, !!issues.length, mixedStatus);
  }, mixedStatus));

  async function suggestRange(start: number, end: number, operationSignal: AbortSignal) {
    const doc = currentDocument();
    checkRange(doc, start, end);
    const section = subject();
    const chapter = group();
    const columns = Number($<HTMLSelectElement>('#gre-columns').value);
    const pdf = await docInstance(doc.id);
    const candidates = [];
    for (let number = start; number <= end; number += 1) {
      operationSignal.throwIfAborted();
      show(`正在读取第 ${number} 页（共 ${end - start + 1} 页）…`, false, pdfStatus);
      const sourcePage = await pdf.getPage(number);
      const boxes = suggestQuestionBoxes(await pageText(sourcePage), columns);
      for (const item of boxes) candidates.push(makeQuestion({ ...item, group: chapter, section,
        source: { document_id: doc.id, page: number, box: item.box } }));
    }
    operationSignal.throwIfAborted();
    const known = new Set(draft.questions.filter((item) => item.group === chapter && item.source[0]?.document_id === doc.id).map((item) => item.number));
    const added = [];
    for (const candidate of candidates) {
      if (known.has(candidate.number)) continue;
      known.add(candidate.number);
      added.push(candidate);
    }
    if (added.length) {
      draft.questions.push(...added);
      selected = added[0].id;
      activeRegion = 0;
      save();
      renderItem();
    }
    show(added.length ? `已添加 ${added.length} 个候选题框，请核对边界和答案。` : '此范围没有新候选。可尝试切换栏数或手工框题。', false, pdfStatus);
  }
  $('#gre-suggest').addEventListener('click', () => void perform((operationSignal) => {
    const number = pageNumber.valueAsNumber;
    return suggestRange(number, number, operationSignal);
  }, pdfStatus));
  $('#gre-suggest-range').addEventListener('click', () => void perform((operationSignal) =>
    suggestRange(rangeStart.valueAsNumber, rangeEnd.valueAsNumber, operationSignal), pdfStatus));
  async function readAnswerPages(start: number, end: number, operationSignal: AbortSignal) {
    const doc = currentDocument();
    checkRange(doc, start, end);
    const chapter = group();
    const pdf = await docInstance(doc.id);
    const lines = [];
    const evidence: AnswerSources = new Map();
    for (let number = start; number <= end; number += 1) {
      operationSignal.throwIfAborted();
      show(`正在读取第 ${number} 页的答案…`, false, answerStatus);
      const source = await pdf.getPage(number);
      for (const { text } of textRows(await pageText(source))) {
        for (const [key, labels] of parseAnswerTable(text, chapter).answers) {
          const [groupName, questionNumber] = splitAnswerKey(key);
          if (groupName.includes('|')) continue;
          lines.push(`${groupName} | ${questionNumber}:${labels.join(',')}`);
          if (evidence.has(key)) evidence.set(key, null);
          else evidence.set(key, { labels: labels.join(','), page: { document_id: doc.id, page: number } });
        }
      }
    }
    operationSignal.throwIfAborted();
    if (!lines.length) throw new Error('未识别到逐行答案，请对照原页粘贴或手工录入。');
    candidateEvidence = evidence;
    answerTable.value = lines.join('\n');
    show(`读到 ${lines.length} 行候选答案，核对后点击配对。`, false, answerStatus);
  }
  $('#gre-read-answers').addEventListener('click', () => void perform((operationSignal) => {
    const number = pageNumber.valueAsNumber;
    return readAnswerPages(number, number, operationSignal);
  }, answerStatus));
  $('#gre-read-answer-range').addEventListener('click', () => void perform((operationSignal) =>
    readAnswerPages(rangeStart.valueAsNumber, rangeEnd.valueAsNumber, operationSignal), answerStatus));
  $('#gre-apply-answers').addEventListener('click', () => {
    const { answers, issues } = parseAnswerTable(answerTable.value, group());
    let applied = 0;
    for (const [key, options] of answers) {
      const [chapter, number] = splitAnswerKey(key);
      const candidates = draft.questions.filter((item) => item.group === chapter && item.number === number);
      if (candidates.length !== 1) { issues.push(`${chapter} 第 ${number} 题无法唯一配对。`); continue; }
      const [item] = candidates;
      if (options.some((option) => !item.labels.includes(option))) { issues.push(`${chapter} 第 ${number} 题有不存在的选项。`); continue; }
      item.answers = options;
      const origin = candidateEvidence.get(key);
      if (origin && origin.labels === options.join(',')) item.answerPage = origin.page;
      changed(item);
      applied += 1;
    }
    save();
    renderItem();
    show(`配对 ${applied} 题。${issues.length ? issues.slice(0, 6).join(' ') + (issues.length > 6 ? ` 等 ${issues.length} 项。` : '') : '逐题标记答案依据并核对后发布。'}`, issues.length > 0, answerStatus);
  });
  const publishActions: [string, 'export' | 'private' | 'shared'][] = [['#gre-export', 'export'], ['#gre-publish', 'private']];
  if (isShared) publishActions.push(['#gre-publish-shared', 'shared']);
  for (const [button, mode] of publishActions) $(button).addEventListener('click', () => void perform(async (operationSignal) => {
    await saveQueue;
    if (latestSaveError) throw latestSaveError;
    const stable = structuredClone(draft);
    const list = $('#gre-release-issues');
    list.replaceChildren();
    for (const item of stable.questions) {
      const issues = draftQuestionIssues(stable, item);
      if (!item.verified) issues.push('待人工核对');
      if (!issues.length) continue;
      const row = document.createElement('li');
      row.textContent = `${item.group} 第 ${item.number} 题 · ${issues.join(' · ')}`;
      list.append(row);
    }
    list.hidden = !list.childElementCount;
    if (mode !== 'export' && list.childElementCount && $<HTMLInputElement>('#gre-ready-only').checked && !window.confirm(`将跳过 ${list.childElementCount} 道待核对的题。继续发布吗？`)) return;
    show('正在裁切已核对的题，请稍候…');
    const result = await publishDraft(stable, async (region) => {
      const pdf = await docInstance(region.document_id);
      const page = await pdf.getPage(region.page);
      return cropPage(page, region.box, operationSignal);
    }, { readyOnly: $<HTMLInputElement>('#gre-ready-only').checked, signal: operationSignal });
    operationSignal.throwIfAborted();
    if (mode === 'private') {
      const existing = await store.bank(result.bank.bank_id);
      operationSignal.throwIfAborted();
      const published = new Set(result.bank.questions.map((question) => question.id));
      const removed = existing?.questions.filter((question) => !published.has(question.id)).length ?? 0;
      if (removed && !window.confirm(`这次更新会从题库移除 ${removed} 道原有题目。继续更新吗？`)) return;
      $<HTMLButtonElement>('#gre-cancel').hidden = true;
      await store.importBank(result.bank, result.assets, existing);
      void pushGreBank(accountId, store, result.bank).catch(() => {});
      if (!signal.aborted) navigate(`gre/bank/${result.bank.bank_id}`);
    } else if (mode === 'shared') {
      show('正在打包并发布到公共资料库…');
      const zip = await writeBundle(result.bank, result.assets, result.report);
      operationSignal.throwIfAborted();
      if (zip.size > 64 * 1024 * 1024) throw new Error('生成的题包超过 64 MiB，请分拆章节后发布。');
      const content = await encodeBlobBase64(zip);
      operationSignal.throwIfAborted();
      const response = await fetch('/api/admin/books', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'questions', name: result.bank.title, content }),
        signal: operationSignal,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : '发布到公共资料库失败。');
      $<HTMLButtonElement>('#gre-cancel').hidden = true;
      if (!signal.aborted) navigate('admin-books');
    } else {
      const zip = await writeBundle(result.bank, result.assets, result.report);
      operationSignal.throwIfAborted();
      downloadZip(zip, result.bank.bank_id);
      show(`已导出 ${result.report.ready} 题。${result.report.excluded.length ? `报告列出 ${result.report.excluded.length} 道未发布的题。` : ''}`);
    }
  }));
  const firstRegion = current()?.source[0];
  if (firstRegion) await moveTo(firstRegion, 0);
  else { renderItem(); await showPage(); }
  if (draft.autoScan && !signal.aborted && !draft.questions.length) {
    delete draft.autoScan;
    save();
    $<HTMLButtonElement>('#gre-scan-mixed').click();
  }
}
