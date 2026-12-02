import { QUESTION_TYPES, validateBank } from '../../../shared/gre-bank.ts';
import { readBundle, writeBundle } from './bundle.ts';
import { randomGreId } from './crypto.ts';
import { downloadZip, mountEditor } from './editor/page.ts';
import { openPdf } from './importer/pdf.ts';
import { mountPractice } from './practice/page.ts';
import { sampleBank } from './sample.ts';
import { greStorage } from './storage.ts';

import type { GreBank } from '../../../shared/gre-bank.ts';
import { errorMessage } from '../../../shared/validation.ts';
import { element } from '../dom.ts';
import type { DraftDocument, GreMode, GreScreenContext } from './types.ts';
import type { GreStorage } from './storage.ts';

const idPattern = '[a-zA-Z0-9_-]{1,96}';
const bankRoute = new RegExp(`^gre/bank/(${idPattern})$`);
const draftRoute = new RegExp(`^gre/draft/(${idPattern})$`);
const practiceRoute = new RegExp(`^gre/practice/(${idPattern})/(${idPattern})$`);
const modes = new Set<string>(['resume', 'all', 'verbal', 'quant', 'wrong', ...Object.keys(QUESTION_TYPES)]);

function isGreMode(mode: string): mode is GreMode {
  return modes.has(mode);
}

export function greRouteInfo(route: string) {
  if (route !== 'gre' && !route.startsWith('gre/')) return null;
  const practice = practiceRoute.exec(route);
  return { practice: !!practice, back: practice ? `#gre/bank/${practice[1]}` : '#gre' };
}

function link(label: string, hash: string, className = 'outline-button') {
  const element = document.createElement('a');
  element.className = className;
  element.textContent = label;
  element.href = `#${hash}`;
  return element;
}

async function sameBundle(store: GreStorage, bank: GreBank, assets: ReadonlyMap<string, Blob>, existing: GreBank | undefined) {
  if (JSON.stringify(existing) !== JSON.stringify(bank)) return false;
  for (const [id, incoming] of assets) {
    const saved = await store.asset(bank.bank_id, id);
    if (!saved || saved.size !== incoming.size) return false;
    const before = new Uint8Array(await saved.arrayBuffer());
    const after = new Uint8Array(await incoming.arrayBuffer());
    if (before.some((byte, index) => byte !== after[index])) return false;
  }
  return true;
}

async function hub(view: HTMLElement, { store, navigate, signal }: GreScreenContext) {
  const [banks, drafts] = await Promise.all([store.listBanks(), store.listDrafts()]);
  if (signal.aborted) return;
  view.innerHTML = `<section class="gre-page">
    <header class="page-intro"><div><h1>GRE 刷题</h1><p class="page-subtitle">${banks.length ? '选择题库开始练习，或从本机导入新的题目。' : '从 PDF 建立题库，或导入已有题包。'}</p></div>
      <div class="gre-actions"><a class="outline-button" href="#gre/import">导入题包</a><a class="primary-button" href="#gre/pdf">导入 PDF</a></div></header>
    <div class="gre-bank-list"></div>
    ${drafts.length ? '<section class="gre-draft-list"><h2>PDF 校对草稿</h2><div class="gre-bank-list"></div></section>' : ''}
    ${banks.some((bank) => bank.bank_id === sampleBank.bank_id) ? '' : '<button type="button" class="text-button" id="gre-demo">添加原创演示题库</button>'}
    <p class="gre-field-error" id="gre-hub-error" role="alert"></p>
  </section>`;
  function row(entry: { title: string }, parent: HTMLElement, label: string, target: string, detail: string) {
    const element = document.createElement('article');
    element.className = 'gre-bank-row';
    const body = document.createElement('div');
    const title = document.createElement('h3');
    const note = document.createElement('p');
    title.textContent = entry.title;
    note.textContent = detail;
    body.append(title, note);
    element.append(body, link(label, target));
    parent.append(element);
  }
  for (const bank of banks) row(bank, element(view, '.gre-bank-list'), '打开题库', `gre/bank/${bank.bank_id}`, `${bank.questions.length} 道题`);
  for (const draft of drafts) row(draft, element(view, '.gre-draft-list .gre-bank-list'), '继续校对', `gre/draft/${draft.id}`,
    `${draft.questions.length} 道草稿题 · ${draft.questions.filter((question) => question.verified).length} 道已核对`);
  const button = view.querySelector<HTMLButtonElement>('#gre-demo');
  button?.addEventListener('click', async () => {
    button.disabled = true;
    try {
      validateBank(sampleBank);
      const existing = await store.bank(sampleBank.bank_id);
      signal.throwIfAborted();
      if (!existing) await store.importBank(sampleBank, new Map());
      if (!signal.aborted) navigate(`gre/bank/${sampleBank.bank_id}`);
    } catch (error) {
      if (!signal.aborted) element(view, '#gre-hub-error').textContent = errorMessage(error);
    } finally { button.disabled = false; }
  });
}

function importForm(view: HTMLElement, { store, navigate, signal }: GreScreenContext, pdf: boolean) {
  view.innerHTML = `<section class="gre-page gre-form-page">
    <header class="page-intro"><div><h1>${pdf ? '导入 PDF' : '导入 GRE 题包'}</h1><p class="page-subtitle">${pdf ? '可以直接打开包含试题、答案和解析的整本 PDF。' : '选择包含 bank.json 和题面图片的 ZIP。'}</p></div><a class="outline-button" href="#gre">返回题库</a></header>
    <form class="gre-import-form">
      ${pdf ? `<label>题库名称（可选）<input type="text" name="title" maxlength="200" placeholder="默认使用原 PDF 文件名"></label>
        <label>PDF 文件<input type="file" name="file" accept=".pdf,application/pdf" required></label>
        <label class="gre-auto-scan"><input type="checkbox" name="autoScan" checked>打开后识别整份 PDF 的题目和答案</label>
        <details><summary>另选配套答案 PDF</summary><label>答案 PDF<input type="file" name="answerFile" accept=".pdf,application/pdf"></label></details>` : '<label>ZIP 题包<input name="file" type="file" accept=".zip,application/zip" required></label>'}
      <div class="gre-actions"><button class="primary-button" type="submit">${pdf ? '导入并校对' : '校验题包'}</button></div>
    </form>
    <p class="gre-help" id="gre-import-status" role="status"></p>
    <div id="gre-import-summary"></div>
  </section>`;
  const form = element<HTMLFormElement>(view, 'form');
  if (pdf) {
    const answerFile = element<HTMLInputElement>(form, '[name="answerFile"]');
    const autoScan = element<HTMLInputElement>(form, '[name="autoScan"]');
    answerFile.addEventListener('change', () => {
      autoScan.disabled = !!answerFile.files?.length;
      element(form, '.gre-auto-scan').hidden = autoScan.disabled;
    });
  }
  const status = element(view, '#gre-import-status');
  const summary = element(view, '#gre-import-summary');
  const submit = element<HTMLButtonElement>(form, '[type="submit"]');
  let revision = 0;
  form.addEventListener('change', () => { revision += 1; summary.replaceChildren(); status.textContent = ''; });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    const submittedRevision = revision;
    summary.replaceChildren();
    const fields = new FormData(form);
    const file = fields.get('file');
    if (!(file instanceof File)) { submit.disabled = false; return; }
    try {
      status.textContent = pdf ? '正在打开 PDF…' : '正在校验题包…';
      status.classList.remove('gre-field-error');
      if (pdf) {
        const documents: DraftDocument[] = [];
        const blobs = new Map<string, Blob>();
        const answerFile = fields.get('answerFile');
        for (const [input, role] of [[file, 'questions'], [answerFile, 'answers']] as const) {
          if (!(input instanceof File) || (!input.size && role === 'answers')) continue;
          const { document, digest, close } = await openPdf(input, { fingerprint: true, signal });
          try {
            const id = `pdf-${digest}`;
            if (blobs.has(id)) continue;
            documents.push({ id, filename: input.name.replace(/[\\/\p{C}]/gu, '').slice(0, 260) || '试题.pdf', sha256: digest,
              page_count: document.numPages, role });
            blobs.set(id, input);
          } finally { close(); }
        }
        signal.throwIfAborted();
        if (revision !== submittedRevision) return;
        const id = `gre-${randomGreId()}`;
        const title = String(fields.get('title') ?? '').trim() || documents[0].filename.replace(/\.pdf$/i, '').slice(0, 200) || 'GRE 题库';
        await store.createDraft({ id, title, documents, materials: [], questions: [], autoScan: fields.has('autoScan') }, blobs);
        if (!signal.aborted) navigate(`gre/draft/${id}`);
        return;
      }
      const { bank, assets } = await readBundle(file);
      const existing = await store.bank(bank.bank_id);
      const duplicate = await sameBundle(store, bank, assets, existing);
      if (signal.aborted || revision !== submittedRevision) return;
      if (duplicate) {
        status.textContent = `「${bank.title}」已导入，共 ${bank.questions.length} 题。`;
        summary.append(link('打开已有题库', `gre/bank/${bank.bank_id}`));
        return;
      }
      const previous = new Map(existing?.questions.map((question) => [question.id, question]) ?? []);
      const incoming = new Set(bank.questions.map((question) => question.id));
      const added = bank.questions.filter((question) => !previous.has(question.id)).length;
      const updated = bank.questions.filter((question) => previous.has(question.id) && JSON.stringify(question) !== JSON.stringify(previous.get(question.id))).length;
      const removed = [...previous.keys()].filter((id) => !incoming.has(id)).length;
      status.textContent = `「${bank.title}」共 ${bank.questions.length} 题。新增 ${added}，更新 ${updated}，移除 ${removed}。`;
      if (existing) {
        const note = document.createElement('p');
        note.className = 'gre-help';
        note.textContent = '更新题包会替换此题库的题目和图片，既有作答记录会保留。';
        summary.append(note);
      }
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'primary-button';
      confirm.textContent = existing ? '确认更新题库' : '确认导入';
      confirm.addEventListener('click', async () => {
        confirm.disabled = true;
        try {
          await store.importBank(bank, assets, existing);
          if (!signal.aborted) navigate(`gre/bank/${bank.bank_id}`);
        } catch (error) {
          status.textContent = errorMessage(error);
          status.classList.add('gre-field-error');
          confirm.disabled = false;
        }
      });
      summary.append(confirm);
    } catch (error) {
      if (!signal.aborted && revision === submittedRevision) { status.textContent = errorMessage(error); status.classList.add('gre-field-error'); }
    } finally { submit.disabled = false; }
  });
}

async function bankPage(view: HTMLElement, { store, bank, navigate, signal }: GreScreenContext & { bank: GreBank }) {
  const [session, attempts] = await Promise.all([store.session(bank.bank_id), store.attempts(bank.bank_id)]);
  if (signal.aborted) return;
  const available = new Set(bank.questions.map((question) => question.id));
  const activeAttempts = attempts.filter((attempt) => available.has(attempt.questionId));
  const wrong = activeAttempts.filter((attempt) => !attempt.lastCorrect);
  const current = session && session.index < session.queue.length;
  view.innerHTML = `<section class="gre-page">
    <header class="page-intro"><div><h1 id="gre-bank-title"></h1><p class="page-subtitle">${bank.questions.length} 题 · 已练 ${activeAttempts.length} 题 · ${wrong.length} 题待重练</p></div>
      <div class="gre-actions"><button class="outline-button" type="button" id="gre-export-bank">导出 ZIP</button><a class="outline-button" href="#gre">所有题库</a></div></header>
    <form class="gre-bank-start"><label>练习范围 <select name="mode"><option value="all">全部题目</option>
      <option value="verbal">Verbal</option><option value="quant">Quant</option>
      ${Object.entries(QUESTION_TYPES).map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}</select></label>
      <div class="gre-actions"><button class="primary-button" type="submit">开始练习</button>
        ${current ? `<a class="outline-button" href="#gre/practice/${bank.bank_id}/resume">继续上次练习</a>` : ''}
        ${wrong.length ? `<a class="outline-button" href="#gre/practice/${bank.bank_id}/wrong">重练错题</a>` : ''}</div></form>
    <p class="gre-field-error" id="gre-bank-error" role="alert"></p>
  </section>`;
  element(view, '#gre-bank-title').textContent = bank.title;
  const form = element<HTMLFormElement>(view, 'form');
  const error = element(view, '#gre-bank-error');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const mode = new FormData(form).get('mode');
    if (mode !== 'all' && !bank.questions.some((question) => question.type === mode || question.section === mode)) {
      error.textContent = '当前题库没有这一类题。'; return;
    }
    navigate(`gre/practice/${bank.bank_id}/${mode}`);
  });
  const button = element<HTMLButtonElement>(view, '#gre-export-bank');
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const assets = new Map<string, Blob>();
      for (const asset of bank.assets) {
        const blob = await store.asset(bank.bank_id, asset.id);
        if (blob) assets.set(asset.id, blob);
      }
      signal.throwIfAborted();
      downloadZip(await writeBundle(bank, assets), bank.bank_id);
    } catch (cause) { if (!signal.aborted) error.textContent = errorMessage(cause); }
    finally { button.disabled = false; }
  });
}

export async function mountGre(view: HTMLElement, route: string, { accountId, navigate, signal }: Omit<GreScreenContext, 'store'> & { accountId?: string }) {
  const context = { store: greStorage(accountId), navigate, signal };
  const bankMatch = bankRoute.exec(route);
  const draftMatch = draftRoute.exec(route);
  const practiceMatch = practiceRoute.exec(route);
  if (route === 'gre/import' || route === 'gre/pdf') return importForm(view, context, route === 'gre/pdf');
  if (draftMatch) {
    const draft = await context.store.draft(draftMatch[1]);
    if (signal.aborted) return;
    if (!draft) throw new Error('此浏览器没有该账号的 PDF 草稿。');
    return mountEditor(view, { ...context, draft });
  }
  const bankId = (bankMatch ?? practiceMatch)?.[1];
  if (bankId) {
    const bank = await context.store.bank(bankId);
    if (signal.aborted) return;
    if (!bank) throw new Error('此浏览器没有该账号的题库。');
    if (bankMatch) return bankPage(view, { ...context, bank });
    const mode = practiceMatch?.[2];
    if (!mode || !isGreMode(mode)) throw new Error('未知的练习方式。');
    return mountPractice(view, { ...context, bank, mode });
  }
  return hub(view, context);
}
