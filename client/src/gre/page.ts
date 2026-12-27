import '../../styles/gre-start.css';
import { paceOptions } from './practice/report.ts';
import { matchingQuestions, questionQueue, questionSearchText, roundSizes } from './practice/queue.ts';
import { buildExamPlan, issuePromptLimit, maxMinutes, timedPresets } from './practice/plan.ts';
import { BANK_CATEGORIES, BANK_LIMITS, QUESTION_TYPES, bankCategory, supportsQuestion, validateBank, type BankCategory } from '../../../shared/gre-bank.ts';
import { PLAN_LIMITS } from '../../../shared/study-snapshot.ts';
import { readBundle, writeBundle } from './bundle.ts';
import { randomGreId } from './crypto.ts';
import { formatDuration } from './format.ts';
import { bankRoute, categoryOptions, categoryRoutes, draftRoute, examNavigation, hubCategory, practiceRoute } from './routes.ts';
import { listeningBank, readingBank } from '../ielts/banks.ts';
import { sampleBank } from './sample.ts';
import { bankStats, greStorage, normalizeSession } from './storage.ts';
import { pushGreBank, pushGreDeleteBank, pushGreProgress, syncGreAccount } from './sync.ts';

import type { GreBank } from '../../../shared/gre-bank.ts';
import { errorMessage } from '../../../shared/validation.ts';
import { desktop, downloadBlob, element, showPage } from '../dom.ts';
import type { DraftDocument, GreAttempt, GreCheckinInfo, GreExam, GreMode, GreScreenContext, GreSession } from './types.ts';
import type { GreStorage } from './storage.ts';

const modes = new Set<string>(['resume', 'review', 'all', 'verbal', 'quant', 'wrong', 'starred', ...Object.keys(QUESTION_TYPES)]);

function isGreMode(mode: string): mode is GreMode {
  return modes.has(mode);
}

function link(label: string, hash: string, className = 'outline-button') {
  const anchor = document.createElement('a');
  anchor.className = className;
  anchor.textContent = label;
  anchor.href = `#${hash}`;
  return anchor;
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

async function hub(view: HTMLElement, context: GreScreenContext, category: BankCategory) {
  const { store, navigate, signal, accountId } = context;
  const [allBanks, allDrafts] = await Promise.all([store.listBanks(), store.listDrafts()]);
  const banks = allBanks.filter(bank => bankCategory(bank.category) === category);
  const drafts = allDrafts.filter(draft => bankCategory(draft.category) === category);
  const demo = { gre: sampleBank, 'ielts-reading': readingBank, 'ielts-listening': listeningBank }[category];
  const intro = {
    gre: '自由练习、限时训练或完整模考。',
    'ielts-reading': '阅读短文，练习判断题和选择题，提交后查看解析。',
    'ielts-listening': '原创题可用本机英文语音朗读。导入的试题可配合自己的音频练习。',
  }[category];
  if (signal.aborted) return;
  const stats = await bankStats(store, banks);
  if (signal.aborted) return;
  const checkin = context.getCheckinInfo?.();
  const goalOptions = [1, 3, 5, 10, 15, 20, 30];
  const showDemo = !allBanks.some((bank) => bank.bank_id === demo.bank_id);
  const hasMock = banks.some((bank) => bank.bank_id === 'lexistep-practice-set-01');
  const demoButton = (className: string) => `<button type="button" class="${className}" id="gre-demo">${category === 'gre' ? '添加原创演示题库' : `添加原创${BANK_CATEGORIES[category]}题（${demo.questions.length} 题）`}</button>`;
  view.innerHTML = `<section class="gre-page gre-hub">
    <header class="page-intro"><div><h1>刷题中心</h1><p class="page-subtitle">${BANK_CATEGORIES[category]} · ${intro}</p></div>
      <div class="gre-actions">${accountId ? `<button class="outline-button" type="button" id="gre-sync">${desktop ? '同步本机账号' : '同步云端'}</button>` : ''}<a class="outline-button" href="#gre/import?category=${category}">导入题包</a><a class="primary-button" href="#gre/pdf?category=${category}">导入 PDF</a></div></header>
    ${examNavigation(category)}
    ${checkin ? `<section class="gre-daily-card" aria-labelledby="gre-daily-label">
      <div class="gre-daily-info">
        <h2 id="gre-daily-label">今日刷题 · 全部考试</h2>
        <p class="day-number" id="gre-daily-progress"><strong></strong> <span></span></p>
        <progress aria-labelledby="gre-daily-label gre-daily-progress"></progress>
        <p class="gre-help" id="gre-goal-hint" role="status"></p>
        <p class="gre-field-error" id="gre-checkin-status" role="alert"></p>
      </div>
      <div class="gre-daily-controls">
        <label class="gre-goal-label">每日目标 <select id="gre-daily-goal">${goalOptions.map((n) => `<option value="${n}">${n} 题</option>`).join('')}<option value="custom">自定义…</option></select></label>
        <form id="gre-custom-form" class="gre-goal-label" hidden>
          <label><input type="number" id="gre-custom-goal" aria-label="自定义每日题数" inputmode="numeric" min="1" max="${PLAN_LIMITS.greGoal}" step="1" required> 题</label>
          <button type="submit" class="outline-button">保存</button>
          <button type="button" class="text-button">取消</button>
        </form>
        <button type="button" class="gre-checkin-btn" id="gre-hub-checkin"></button>
      </div>
      <div class="checkin-history-row" id="gre-checkin-history" hidden></div>
    </section>` : ''}
    ${accountId ? '<p class="gre-help" id="gre-sync-status" role="status"></p>' : ''}
    ${category === 'gre' ? `<section class="gre-mock-invite">
      <div><h2>原创模考训练卷 01</h2><p>Issue 写作 + 54 道客观题 · 共 118 分钟 · 含解析</p></div>
      <button type="button" class="outline-button" id="gre-full-demo">${hasMock ? '打开模考设置' : '添加训练卷并设置模考'}</button>
    </section>` : ''}
    <section class="gre-bank-section" aria-labelledby="gre-banks-heading">
      <header class="gre-bank-section-head"><h2 id="gre-banks-heading">我的${category === 'gre' ? ' GRE ' : BANK_CATEGORIES[category]}题库</h2>${banks.length && showDemo ? demoButton('text-button') : ''}</header>
      <div class="gre-bank-list" id="gre-banks-list">${banks.length ? '' : `<div class="gre-bank-empty">
        <span class="module-icon"><svg aria-hidden="true"><use href="#i-practice"/></svg></span>
        <h3>还没有题库</h3><p>导入自己的题目，或用原创演示题熟悉练习流程。</p>
        ${showDemo ? demoButton('outline-button') : '<a class="outline-button" href="#my-banks">查看全部题库</a>'}
      </div>`}</div>
    </section>
    ${drafts.length ? '<section class="gre-draft-list"><h2>PDF 校对草稿</h2><div class="gre-bank-list" id="gre-drafts-list"></div></section>' : ''}
    <p class="gre-field-error" id="gre-hub-error" role="alert"></p>
  </section>`;

  if (checkin) {
    const count = element(view, '#gre-daily-progress strong');
    const target = element(view, '#gre-daily-progress span');
    const goal = element<HTMLSelectElement>(view, '#gre-daily-goal');
    const custom = element<HTMLFormElement>(view, '#gre-custom-form');
    const customGoal = element<HTMLInputElement>(custom, 'input');
    const bar = element<HTMLProgressElement>(view, '.gre-daily-card progress');
    const button = element<HTMLButtonElement>(view, '#gre-hub-checkin');
    const history = element(view, '#gre-checkin-history');
    function updateCheckin(info: GreCheckinInfo) {
      count.textContent = String(info.answered);
      target.textContent = `/ ${info.goal} 题`;
      custom.hidden = true;
      goal.querySelector('[data-extra]')?.remove();
      if (!goalOptions.includes(info.goal)) {
        const extra = new Option(`${info.goal} 题`, String(info.goal));
        extra.dataset.extra = '';
        goal.add(extra, goal.options.length - 1);
      }
      goal.value = customGoal.value = String(info.goal);
      bar.max = info.goal;
      bar.value = Math.min(info.answered, info.goal);
      const ready = info.canRefresh || (info.eligible && !info.checkedIn);
      button.classList.toggle('primary-button', ready);
      button.classList.toggle('outline-button', !ready);
      button.disabled = !info.eligible && !info.checkedIn;
      button.textContent = info.checkedIn && !info.canRefresh ? '查看今日证明'
        : info.canRefresh ? '更新今日证明' : info.eligible ? '立即打卡'
        : `再刷 ${Math.max(0, info.goal - info.answered)} 题可打卡`;
      element(view, '#gre-goal-hint').textContent = info.answered >= info.goal ? '今日刷题目标已达成。'
        : info.eligible ? '今日已有项目达标，可以打卡。' : '完成刷题目标或今日词汇计划即可打卡。';
    }
    updateCheckin(checkin);
    checkin.renderHistory(history);
    goal.addEventListener('change', () => {
      if (goal.value === 'custom') {
        custom.hidden = false;
        customGoal.focus();
        customGoal.select();
        return;
      }
      checkin.onSetGoal(Number(goal.value));
      updateCheckin(context.getCheckinInfo?.() ?? checkin);
    });
    custom.addEventListener('submit', (event) => {
      event.preventDefault();
      checkin.onSetGoal(customGoal.valueAsNumber);
      updateCheckin(context.getCheckinInfo?.() ?? checkin);
      goal.focus();
    });
    element(custom, '[type="button"]').addEventListener('click', () => {
      updateCheckin(context.getCheckinInfo?.() ?? checkin);
      goal.focus();
    });
    button.addEventListener('click', async () => {
      button.disabled = true;
      const status = element(view, '#gre-checkin-status');
      status.textContent = '';
      try {
        await checkin.onCheckin();
        if (!signal.aborted && button.isConnected) {
          const next = context.getCheckinInfo?.() ?? checkin;
          updateCheckin(next);
          next.renderHistory(history);
        }
      } catch (cause) {
        button.disabled = false;
        if (!signal.aborted) status.textContent = errorMessage(cause);
      }
    });
  }

  const banksList = element(view, '#gre-banks-list');
  for (const { bank, practiced, wrong, active } of stats) {
    const row = document.createElement('article');
    row.className = 'gre-bank-row';
    const body = document.createElement('div');
    const title = document.createElement('h3');
    const note = document.createElement('p');
    title.textContent = bank.title;
    note.textContent = `${bank.questions.length} 道题 · 已练 ${practiced} 题 · ${wrong} 题待重练${active ? ' · 进行中' : ''}`;
    body.append(title, note);
    const actions = document.createElement('div');
    actions.className = 'gre-actions';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'text-button gre-danger-link';
    remove.textContent = '删除';
    remove.addEventListener('click', async () => {
      if (!window.confirm(`删除题库「${bank.title}」及其全部作答记录？此操作无法撤销。`)) return;
      remove.disabled = true;
      try {
        await store.deleteBank(bank.bank_id);
        await pushGreDeleteBank(accountId, bank.bank_id);
        if (!signal.aborted) await hub(view, context, category);
      } catch (error) {
        if (!signal.aborted) element(view, '#gre-hub-error').textContent = errorMessage(error);
        remove.disabled = false;
      }
    });
    if (active) actions.append(link('继续练习', `gre/practice/${bank.bank_id}/resume`, 'primary-button'));
    actions.append(link('打开题库', `gre/bank/${bank.bank_id}`), remove);
    row.append(body, actions);
    banksList.append(row);
  }

  if (drafts.length) {
    const draftsList = element(view, '#gre-drafts-list');
    for (const draft of drafts) {
      const row = document.createElement('article');
      row.className = 'gre-bank-row';
      const body = document.createElement('div');
      const title = document.createElement('h3');
      const note = document.createElement('p');
      title.textContent = draft.title;
      note.textContent = `${draft.questions.length} 道草稿题 · ${draft.questions.filter((question) => question.verified).length} 道已核对${draft.target === 'shared' ? ' · 公共资料草稿' : ''}`;
      body.append(title, note);
      const actions = document.createElement('div');
      actions.className = 'gre-actions';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'text-button gre-danger-link';
      remove.textContent = '删除草稿';
      remove.addEventListener('click', async () => {
        if (!window.confirm(`删除 PDF 校对草稿「${draft.title}」及缓存的原文件？此操作无法撤销。`)) return;
        remove.disabled = true;
        try {
          await store.deleteDraft(draft.id);
          if (!signal.aborted) await hub(view, context, category);
        } catch (error) {
          if (!signal.aborted) element(view, '#gre-hub-error').textContent = errorMessage(error);
          remove.disabled = false;
        }
      });
      actions.append(link('继续校对', `gre/draft/${draft.id}`), remove);
      row.append(body, actions);
      draftsList.append(row);
    }
  }

  const syncBtn = view.querySelector<HTMLButtonElement>('#gre-sync');
  if (syncBtn && accountId) {
    const syncStatus = element(view, '#gre-sync-status');
    syncBtn.addEventListener('click', async () => {
      syncBtn.disabled = true;
      syncStatus.classList.remove('gre-field-error');
      syncStatus.textContent = '正在与当前账号同步题库和进度…';
      try {
        await syncGreAccount(accountId, store);
        if (!signal.aborted) {
          await hub(view, context, category);
          const refreshedStatus = view.querySelector('#gre-sync-status');
          if (refreshedStatus) refreshedStatus.textContent = '已同步最新题库与刷题进度。';
        }
      } catch (error) {
        if (!signal.aborted) {
          syncStatus.textContent = errorMessage(error);
          syncStatus.classList.add('gre-field-error');
          syncBtn.disabled = false;
        }
      }
    });
  }

  async function addPracticeSet(button: HTMLButtonElement, full: boolean) {
    button.disabled = true;
    try {
      const selected = full ? (await import('./mock/bank.ts')).mockBank : validateBank(demo);
      const existing = await store.bank(selected.bank_id);
      signal.throwIfAborted();
      if (!existing) {
        await store.importBank(selected, new Map());
        void pushGreBank(accountId, store, selected).catch(() => {});
      }
      if (!signal.aborted) navigate(`gre/bank/${selected.bank_id}${full ? '?kind=mock' : ''}`);
    } catch (error) {
      if (!signal.aborted) element(view, '#gre-hub-error').textContent = errorMessage(error);
    } finally { button.disabled = false; }
  }
  const button = view.querySelector<HTMLButtonElement>('#gre-demo');
  button?.addEventListener('click', () => void addPracticeSet(button, false));
  const full = view.querySelector<HTMLButtonElement>('#gre-full-demo');
  if (full) full.onclick = () => void addPracticeSet(full, true);
}

export async function createPdfDraft({ store, file, answerFile, title, autoScan, category = 'gre', target = 'private', signal }: {
  store: GreStorage;
  file: File;
  answerFile?: File | null;
  title?: string;
  autoScan: boolean;
  category?: BankCategory;
  target?: 'private' | 'shared';
  signal?: AbortSignal;
}) {
  const { openPdf } = await import('./importer/pdf.ts');
  signal?.throwIfAborted();
  const documents: DraftDocument[] = [];
  const blobs = new Map<string, Blob>();
  for (const [input, role] of [[file, 'questions'], [answerFile ?? null, 'answers']] as const) {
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
  signal?.throwIfAborted();
  const id = `gre-${randomGreId()}`;
  const resolvedTitle = (title ?? '').trim() || documents[0].filename.replace(/\.pdf$/i, '').slice(0, 200) || `${BANK_CATEGORIES[category]}题库`;
  const draft = { id, category, title: resolvedTitle, documents, materials: [], questions: [], autoScan: autoScan && !blobs.has(documents[1]?.id ?? ''), target };
  await store.createDraft(draft, blobs);
  return draft;
}

function importForm(view: HTMLElement, { store, navigate, signal, accountId }: GreScreenContext, pdf: boolean, category: BankCategory) {
  view.innerHTML = `<section class="gre-page gre-form-page">
    <header class="page-intro"><div><h1>${pdf ? '导入 PDF' : '导入题包'}</h1><p class="page-subtitle">${pdf ? '可以直接打开包含试题、答案和解析的整本 PDF。' : '选择包含 bank.json 和题面图片的 ZIP。'}</p></div><a class="outline-button" href="#${categoryRoutes[category]}">返回题库</a></header>
    <form class="gre-import-form">
      <p class="gre-help">${pdf ? '每份 PDF 最多 100 MB。原文件和草稿保存在当前浏览器。' : 'ZIP 题包最多 64 MiB。校验通过后可确认导入。'}${accountId ? '加入题库后会同步题目与题图到当前账号。' : ''}</p>
      <label>考试板块<select name="category">${pdf ? '' : '<option value="">沿用题包分类</option>'}${categoryOptions(pdf ? category : undefined)}</select></label>
      <p class="gre-help">雅思阅读与听力支持单选、多选。未标注分类的旧题包默认归入 GRE。</p>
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
  let selection = new AbortController();
  form.addEventListener('change', () => {
    selection.abort();
    selection = new AbortController();
    summary.replaceChildren();
    status.textContent = '';
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    const importSignal = AbortSignal.any([signal, selection.signal]);
    summary.replaceChildren();
    const fields = new FormData(form);
    const file = fields.get('file');
    if (!(file instanceof File)) { submit.disabled = false; return; }
    try {
      status.textContent = pdf ? '正在打开 PDF…' : '正在校验题包…';
      status.classList.remove('gre-field-error');
      if (pdf) {
        const answerInput = fields.get('answerFile');
        const created = await createPdfDraft({
          store,
          file,
          answerFile: answerInput instanceof File ? answerInput : null,
          title: String(fields.get('title') ?? ''),
          autoScan: fields.has('autoScan'),
          category: bankCategory(fields.get('category')),
          signal: importSignal,
        });
        if (!importSignal.aborted) navigate(`gre/draft/${created.id}`);
        return;
      }
      const { bank: incomingBank, assets } = await readBundle(file);
      const selected = fields.get('category');
      const bank = selected ? validateBank({ ...incomingBank, category: bankCategory(selected) }) : incomingBank;
      const existing = await store.bank(bank.bank_id);
      const duplicate = await sameBundle(store, bank, assets, existing);
      if (importSignal.aborted) return;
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
      status.textContent = `${BANK_CATEGORIES[bankCategory(bank.category)]} ·「${bank.title}」共 ${bank.questions.length} 题。新增 ${added}，更新 ${updated}，移除 ${removed}。`;
      if (existing) {
        const note = document.createElement('p');
        note.className = 'gre-help';
        note.textContent = JSON.stringify(existing.questions) !== JSON.stringify(bank.questions)
          ? '更新题目会清除当前练习、历史报告和作文，保留各题的作答和收藏记录。请先下载需要的作文。'
          : '更新题包会替换此题库的名称、分类和图片，既有作答记录会保留。';
        summary.append(note);
      }
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'primary-button';
      confirm.textContent = existing ? '确认更新题库' : '确认导入';
      confirm.addEventListener('click', async () => {
        confirm.disabled = true;
        try {
          const replaced = await store.importBank(bank, assets, existing);
          void (replaced ? pushGreProgress(accountId, store, bank.bank_id) : pushGreBank(accountId, store, bank)).catch(() => {});
          if (!signal.aborted) navigate(`gre/bank/${bank.bank_id}`);
        } catch (error) {
          status.textContent = errorMessage(error);
          status.classList.add('gre-field-error');
          confirm.disabled = false;
        }
      });
      summary.append(confirm);
    } catch (error) {
      if (!importSignal.aborted) { status.textContent = errorMessage(error); status.classList.add('gre-field-error'); }
    } finally { submit.disabled = false; }
  });
}

type QuestionFilter = 'all' | 'unpracticed' | 'wrong' | 'correct' | 'starred';

function roundName(session: GreSession) {
  if (!session.exam) return '自由练习';
  return session.exam.kind === 'timed' ? '限时训练' : session.exam.shortened ? '缩短版模考' : '完整模考';
}

// Show the section that will open on resume, without writing to the saved exam.
function examProgress(exam: GreExam) {
  const now = Date.now();
  let { section, deadline } = exam;
  while (now >= deadline && section + 1 < exam.sections.length) {
    deadline += exam.sections[++section].seconds * 1000;
  }
  if (deadline <= now) return '本场时间已到，请继续查看结果';
  const title = { issue: 'Issue 写作', verbal: 'Verbal', quant: 'Quant', mixed: '综合' }[exam.sections[section].subject];
  return `第 ${section + 1} / ${exam.sections.length} 节 ${title} · 本节剩余 ${formatDuration(Math.ceil((deadline - now) / 1000) * 1000)}`;
}

function renderRoundLinks(view: HTMLElement, bankId: string, session: GreSession, signal: AbortSignal) {
  const route = `gre/practice/${bankId}/resume`;
  const panel = element(view, '#gre-round-links');
  if (!session.completed && session.exam) {
    const exam = session.exam;
    const note = document.createElement('p');
    panel.className = 'gre-exam-resume';
    panel.append(note, link('继续' + roundName(session), route, 'primary-button'));
    const update = () => { note.textContent = `${roundName(session)} · ${examProgress(exam)}。离开页面不会暂停倒计时。`; };
    update();
    const timer = window.setInterval(() => {
      if (panel.isConnected) update();
      else window.clearInterval(timer);
    }, 1000);
    signal.addEventListener('abort', () => window.clearInterval(timer), { once: true });
  }
  const archive = session.archive?.filter((entry) => entry.completed) ?? [];
  if (!archive.length) return;
  const details = document.createElement('details');
  details.className = 'gre-report-archive';
  const summary = document.createElement('summary');
  summary.textContent = `历史报告（${archive.length}）`;
  details.append(summary);
  for (const previous of archive) {
    const date = previous.updatedAt ? new Date(previous.updatedAt).toLocaleString('zh-CN') + ' · ' : '';
    const answered = Object.keys(normalizeSession(previous).answers ?? {}).length;
    const title = `${date}${roundName(previous)} · 已答 ${answered} / ${previous.queue.length} 题`;
    details.append(link(title, `${route}?report=${encodeURIComponent(previous.id)}`, 'gre-report-link'));
  }
  element(view, '.gre-bank-shortcuts').after(details);
}

async function bankPage(view: HTMLElement, context: GreScreenContext & { bank: GreBank }, openMock = false) {
  const { store, navigate, signal, accountId } = context;
  let { bank } = context;
  const category = bankCategory(bank.category);
  const ielts = category !== 'gre';
  const [rawSession, attempts] = await Promise.all([store.session(bank.bank_id), store.attempts(bank.bank_id)]);
  if (signal.aborted) return;

  let listFilter: QuestionFilter = 'all';
  const searchIndex = bank.questions.map(questionSearchText);

  const attemptMap = new Map<string, GreAttempt>(attempts.map((item) => [item.questionId, item]));
  const session = rawSession ? normalizeSession(rawSession) : null;
  const unfinished = session && !session.completed && (session.exam || session.index < session.queue.length) ? session : null;
  const groups = [...new Set(bank.questions.map((question) => question.group))];

  function computeMetrics() {
    const practiced = bank.questions.filter((question) => (attemptMap.get(question.id)?.tries ?? 0) > 0);
    const correct = practiced.filter((question) => attemptMap.get(question.id)?.lastCorrect);
    const wrong = practiced.filter((question) => !attemptMap.get(question.id)?.lastCorrect);
    const starred = bank.questions.filter((question) => attemptMap.get(question.id)?.starred);
    const unpracticed = bank.questions.filter((question) => !(attemptMap.get(question.id)?.tries ?? 0));
    const accuracy = practiced.length ? `${Math.round(100 * correct.length / practiced.length)}%` : '—';
    return { practiced, correct, wrong, starred, unpracticed, accuracy };
  }

  let metrics = computeMetrics();
  view.innerHTML = `<section class="gre-page">
    <header class="page-intro">
      <div class="gre-bank-heading">
        <h1 id="gre-bank-title"></h1>
        <form class="gre-rename-form" id="gre-rename-form" hidden>
          <input type="text" name="title" maxlength="200" aria-label="题库名称" required>
          <select name="category" aria-label="考试板块">${categoryOptions(category)}</select>
          <button class="primary-button" type="submit">保存</button>
          <button class="text-button" type="button" id="gre-rename-cancel">取消</button>
        </form>
        <p class="page-subtitle">${BANK_CATEGORIES[category]} · ${bank.questions.length} 题 · 已练 ${metrics.practiced.length} 题 · ${metrics.wrong.length} 题待重练</p>
      </div>
      <div class="gre-actions">
        <a class="outline-button" href="#${categoryRoutes[category]}">返回${category === 'gre' ? ' GRE 题库' : BANK_CATEGORIES[category]}</a>
        <details class="bank-tools"><summary class="outline-button">管理题库</summary>
          <div>
            <button class="text-button" type="button" id="gre-rename-open">名称与分类</button>
            <button class="text-button" type="button" id="gre-export-bank">导出 ZIP</button>
            <button class="text-button gre-danger-link" type="button" id="gre-clear-history" hidden>清空记录</button>
            <button class="text-button gre-danger-link" type="button" id="gre-delete-bank">删除题库</button>
          </div>
        </details>
      </div>
    </header>
    <div class="gre-stat-grid">
      <div class="gre-stat-card"><span>总题数</span><strong>${bank.questions.length}</strong></div>
      <div class="gre-stat-card"><span>已练 / 正确率</span><strong>${metrics.practiced.length} 题 · ${metrics.accuracy}</strong></div>
      <div class="gre-stat-card"><span>待重练错题</span><strong>${metrics.wrong.length}</strong></div>
      <div class="gre-stat-card"><span>已收藏题目</span><strong id="gre-star-total"></strong></div>
    </div>
    <div id="gre-round-links"></div>
    <form class="gre-bank-start" id="gre-start-form">
      <div class="gre-mode-picker" role="radiogroup" aria-label="练习模式">
        <label><input type="radio" name="kind" value="free" checked>自由练习</label>
        <label><input type="radio" name="kind" value="timed">限时训练</label>
        ${ielts ? '' : '<label><input type="radio" name="kind" value="mock">完整模考</label>'}
      </div>
      <fieldset class="gre-start-fields" data-setup="free">
        <legend class="sr-only">自由练习设置</legend>
        <label>练习范围 <select name="mode"><option value="all">全部题目</option>
          ${ielts ? '' : '<option value="verbal">Verbal</option><option value="quant">Quant</option>'}
          <option value="wrong">错题</option><option value="starred">已收藏</option>
          ${Object.entries(QUESTION_TYPES).filter(([type]) => supportsQuestion(category, type)).map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}</select></label>
        <label>章节筛选 <select name="group"><option value="">全部章节</option>
          </select></label>
        <label>每轮题数 <select name="limit"><option value="">全部</option>
          ${roundSizes.map((size) => `<option value="${size}">最多 ${size} 题</option>`).join('')}</select></label>
        <label>每题配速 <select name="pace"><option value="">不限时</option>
          ${paceOptions.map((seconds) => `<option value="${seconds}">${seconds} 秒提醒</option>`).join('')}</select></label>
      </fieldset>
      <fieldset class="gre-start-fields" data-setup="timed" hidden disabled>
        <legend class="sr-only">限时训练设置</legend>
        <label class="gre-preset-field"${ielts ? ' hidden' : ''}>节次与限时<select name="preset">
          ${(ielts ? [] : timedPresets).map((preset) => `<option value="${preset.id}">${preset.name} · ${preset.count} 题 / ${preset.minutes} 分钟</option>`).join('')}
          <option value="custom">自定义题数和时长</option></select></label>
        <label>科目<select name="subject"><option value="all">综合</option>${ielts ? '' : '<option value="verbal">Verbal</option><option value="quant">Quant</option>'}</select></label>
        <label>题数<input type="number" name="count" inputmode="numeric" min="1" max="${BANK_LIMITS.entries}" step="1" value="${Math.min(bank.questions.length, 12)}" required></label>
        <label>时长（分钟）<input type="number" name="minutes" inputmode="numeric" min="1" max="${maxMinutes}" step="1" value="${Math.ceil(Math.min(bank.questions.length, 12) * 1.5)}" required></label>
      </fieldset>
      <fieldset data-setup="mock" hidden disabled>
        <legend class="sr-only">完整模考设置</legend>
        <ol id="gre-section-preview" aria-label="各节顺序与时间"></ol>
        <details class="gre-issue-setup"><summary>自定义 Issue 题目（可选）</summary>
          <label><span class="sr-only">Issue 写作题目</span><textarea rows="3" name="prompt" maxlength="${issuePromptLimit}" placeholder="留空使用原创题目，最多 ${issuePromptLimit} 字"></textarea></label>
        </details>
      </fieldset>
      <div class="gre-actions gre-round-options">
        <label class="gre-check"><input type="checkbox" name="untried">只练未做题</label>
        <label class="gre-check"><input type="checkbox" name="shuffle"><span id="gre-shuffle-label">乱序出题</span></label>
        <label class="gre-check"><input type="checkbox" name="grouped">按材料整组练</label>
        <label class="gre-check" hidden><input type="checkbox" name="short">题量不足时使用缩短版</label>
      </div>
      <div class="gre-start-footer">
        <p class="gre-help" id="gre-plan-preview" role="status"></p>
        <button class="primary-button" type="submit" aria-describedby="gre-plan-preview">开始练习</button>
      </div>
    </form>
    <div class="gre-actions gre-bank-shortcuts">
        ${session?.completed ? `<a class="outline-button" href="#gre/practice/${bank.bank_id}/resume">查看上轮报告</a>` : ''}
        ${unfinished && !unfinished.exam ? `<a class="outline-button" href="#gre/practice/${bank.bank_id}/resume">继续上次练习（第 ${unfinished.index + 1}/${unfinished.queue.length} 题）</a>` : ''}
        ${metrics.wrong.length ? `<button class="outline-button" type="button" id="gre-practice-wrong">重练错题 (${metrics.wrong.length})</button>` : ''}
        <button class="outline-button" type="button" id="gre-practice-starred" hidden></button>
    </div>
    <p class="gre-field-error" id="gre-bank-error" role="alert"></p>
    <section class="gre-question-section" aria-labelledby="gre-qlist-heading">
      <div class="gre-qlist-head">
        <h2 id="gre-qlist-heading">题目列表</h2>
        <div class="gre-qlist-controls">
          <div class="gre-filter-pills" role="group" aria-label="题目状态筛选"></div>
          <select id="gre-list-group" aria-label="按章节筛选"><option value="">全部章节</option></select>
          <input type="search" id="gre-list-search" placeholder="搜索题号或题干…" aria-label="搜索题目">
          <button class="outline-button" type="button" id="gre-practice-filtered" hidden></button>
        </div>
      </div>
      <div id="gre-question-table-wrap"></div>
    </section>
  </section>`;

  if (session) renderRoundLinks(view, bank.bank_id, session, signal);
  const tools = element<HTMLDetailsElement>(view, '.bank-tools');
  const summary = element(tools, 'summary');
  tools.addEventListener('click', (event) => {
    if (event.target instanceof HTMLButtonElement) tools.open = false;
  });
  tools.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      tools.open = false;
      summary.focus();
    }
  });
  document.addEventListener('click', (event) => {
    if (event.target instanceof Node && !tools.contains(event.target)) tools.open = false;
  }, { signal });
  const titleEl = element(view, '#gre-bank-title');
  titleEl.textContent = bank.title;
  const startForm = element<HTMLFormElement>(view, '#gre-start-form');
  const startGroupSelect = element<HTMLSelectElement>(startForm, '[name="group"]');
  const listGroupSelect = element<HTMLSelectElement>(view, '#gre-list-group');
  groups.forEach((group) => {
    startGroupSelect.add(new Option(group, group));
    listGroupSelect.add(new Option(group, group));
  });

  const error = element(view, '#gre-bank-error');

  function confirmStart(targetRoute: string) {
    if (unfinished?.exam) {
      if (!window.confirm(`${roundName(unfinished)} · ${examProgress(unfinished.exam)}。开始新一轮将放弃当前进度，继续吗？`)) return;
    } else if (unfinished) {
      const answeredCount = Object.keys(unfinished.answers ?? {}).length;
      if (!window.confirm(`当前有未完成的练习（已答 ${answeredCount} / ${unfinished.queue.length} 题），重新开始将覆盖上次进度，继续吗？`)) return;
    } else if (session?.completed && !session.exam && session.queue.some((id) => !session.answers?.[id])) {
      if (!window.confirm('上轮报告还有未答题，开始新一轮后将无法补答。继续吗？')) return;
    }
    navigate(targetRoute);
  }

  // Rename handling
  const renameOpen = element<HTMLButtonElement>(view, '#gre-rename-open');
  const renameForm = element<HTMLFormElement>(view, '#gre-rename-form');
  const renameInput = element<HTMLInputElement>(renameForm, '[name="title"]');
  const categoryInput = element<HTMLSelectElement>(renameForm, '[name="category"]');
  if (bank.questions.some(question => !supportsQuestion('ielts-reading', question.type))) {
    categoryInput.disabled = true;
    categoryInput.title = '含 GRE 专属题型的题库不能改为雅思。';
  }
  renameOpen.addEventListener('click', () => {
    categoryInput.value = category;
    renameInput.value = bank.title;
    renameForm.hidden = false;
    titleEl.hidden = true;
    renameInput.focus();
  });
  element(view, '#gre-rename-cancel').addEventListener('click', () => {
    renameForm.hidden = true;
    titleEl.hidden = false;
  });
  renameForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      bank = await store.updateBankInfo(bank.bank_id, renameInput.value, bankCategory(categoryInput.value));
      void pushGreBank(accountId, store, bank).catch(() => {});
      if (signal.aborted) return;
      if (bank.category !== category) return bankPage(view, { ...context, bank });
      titleEl.textContent = bank.title;
      renameForm.hidden = true;
      titleEl.hidden = false;
    } catch (cause) {
      error.textContent = errorMessage(cause);
    }
  });

  // Clear history
  view.querySelector('#gre-clear-history')?.addEventListener('click', async () => {
    if (!window.confirm(`清空「${bank.title}」的所有做题进度、历史报告、作文、错题和收藏记录？题库本身会保留。`)) return;
    try {
      await store.clearBankHistory(bank.bank_id);
      const synced = await pushGreProgress(accountId, store, bank.bank_id).then(() => true, () => false);
      if (signal.aborted) return;
      await bankPage(view, { ...context, bank });
      if (!synced && !signal.aborted) element(view, '#gre-bank-error').textContent = desktop ? '记录已清空，本机账号尚未同步。' : '本机记录已清空，云端尚未同步。恢复连接后将重试。';
    } catch (cause) {
      error.textContent = errorMessage(cause);
    }
  });

  // Delete bank
  element(view, '#gre-delete-bank').addEventListener('click', async () => {
    if (!window.confirm(`删除题库「${bank.title}」及其全部作答记录？此操作无法撤销。`)) return;
    try {
      await store.deleteBank(bank.bank_id);
      await pushGreDeleteBank(accountId, bank.bank_id);
      if (!signal.aborted) navigate(categoryRoutes[category]);
    } catch (cause) {
      error.textContent = errorMessage(cause);
    }
  });

  const preset = element<HTMLSelectElement>(startForm, '[name="preset"]');
  const preview = element(startForm, '#gre-plan-preview');
  const sectionPreview = element(startForm, '#gre-section-preview');
  const startButton = element<HTMLButtonElement>(startForm, 'button[type="submit"]');
  const grouped = element<HTMLInputElement>(startForm, '[name="grouped"]');
  const short = element<HTMLInputElement>(startForm, '[name="short"]');
  if (bank.questions.filter((question) => question.section === 'verbal').length < 12) preset.value = 'custom';

  function showSections(sections?: { ids: string[]; seconds: number }[]) {
    const labels = ['Issue', ...timedPresets.map((item) => item.name)];
    const defaults = [{ count: 0, minutes: 30 }, ...timedPresets];
    sectionPreview.replaceChildren(...labels.map((label, index) => {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = label;
      const count = sections ? sections[index].ids.length : defaults[index].count;
      const minutes = sections ? sections[index].seconds / 60 : defaults[index].minutes;
      item.append(title, `${index ? count + ' 题' : '写作'} · ${minutes} 分钟`);
      return item;
    }));
  }

  function updateStartButton() {
    const kind = element<HTMLInputElement>(startForm, '[name="kind"]:checked').value;
    for (const fields of startForm.querySelectorAll<HTMLFieldSetElement>('[data-setup]')) {
      fields.hidden = fields.disabled = fields.dataset.setup !== kind;
    }
    const custom = preset.value === 'custom';
    for (const field of startForm.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[name="subject"], [name="count"], [name="minutes"]')) {
      field.closest('label')!.hidden = field.disabled = !custom || (ielts && field.name === 'subject');
    }
    grouped.closest('label')!.hidden = grouped.disabled = kind !== 'free';
    short.closest('label')!.hidden = short.disabled = kind !== 'mock';
    element(startForm, '#gre-shuffle-label').textContent = kind === 'free' && !grouped.checked ? '乱序出题' : '题组间乱序';
    const untried = element<HTMLInputElement>(startForm, '[name="untried"]');
    untried.disabled = kind === 'free' && element<HTMLSelectElement>(startForm, '[name="mode"]').value === 'wrong';
    if (untried.disabled) untried.checked = false;
    const data = new FormData(startForm);
    const mode = String(data.get('mode') ?? data.get('subject') ?? 'all');
    const query = new URLSearchParams();
    for (const key of ['group', 'pace', 'limit', 'preset', 'count', 'minutes', 'prompt']) {
      const value = String(data.get(key) ?? '').trim();
      if (value) query.set(key, value);
    }
    for (const key of ['shuffle', 'untried', 'grouped', 'short']) if (data.has(key)) query.set(key, '1');
    startButton.disabled = true;
    startButton.textContent = kind === 'mock' ? '开始模考' : kind === 'timed' ? '开始限时训练' : '开始练习';
    preview.classList.remove('gre-field-error');
    try {
      if (!isGreMode(mode)) throw new Error('请选择练习范围。');
      if (kind === 'free') {
        const count = questionQueue(bank.questions, attemptMap, mode, query).length;
        if (!count) throw new Error(grouped.checked ? '没有符合条件的完整题组，请调整筛选或题数上限。' : '当前范围没有可练习题目。');
        startButton.textContent = `开始练习（${count} 题）`;
        preview.textContent = grouped.checked ? '只选全组都符合筛选的题，组内保留原序，题数上限不会拆组。' : '逐题提交，即时查看答案和解析。';
      } else {
        query.set('kind', kind);
        const plan = buildExamPlan(bank.questions, attemptMap, mode, query);
        const count = plan.sections.reduce((total, section) => total + section.ids.length, 0);
        const minutes = plan.sections.reduce((total, section) => total + section.seconds, 0) / 60;
        if (kind === 'mock') {
          showSections(plan.sections);
          startButton.textContent = plan.shortened ? '开始缩短版模考' : '开始完整模考';
        }
        const label = kind === 'timed' ? '整组抽题' : plan.shortened ? '缩短版 · 5 节' : '固定组卷 · 5 节';
        preview.textContent = `${label} · 共 ${count} 题 / ${minutes} 分钟。节内可改答，交卷后锁定，倒计时不暂停。`;
      }
      startButton.disabled = false;
      return `gre/practice/${bank.bank_id}/${mode}${query.size ? `?${query}` : ''}`;
    } catch (cause) {
      if (kind === 'mock') showSections();
      preview.classList.add('gre-field-error');
      preview.textContent = errorMessage(cause);
      return null;
    }
  }
  startForm.addEventListener('change', updateStartButton);
  startForm.addEventListener('input', (event) => {
    if (event.target instanceof HTMLInputElement && event.target.type === 'number') updateStartButton();
  });
  if (openMock && !ielts) element<HTMLInputElement>(startForm, '[name="kind"][value="mock"]').checked = true;
  updateStartButton();
  startForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const route = updateStartButton();
    if (route) confirmStart(route);
  });

  view.querySelector('#gre-practice-wrong')?.addEventListener('click', () => confirmStart(`gre/practice/${bank.bank_id}/wrong`));
  view.querySelector('#gre-practice-starred')?.addEventListener('click', () => confirmStart(`gre/practice/${bank.bank_id}/starred`));

  const exportButton = element<HTMLButtonElement>(view, '#gre-export-bank');
  exportButton.addEventListener('click', async () => {
    exportButton.disabled = true;
    try {
      const assets = await store.assetsForBank(bank.bank_id);
      signal.throwIfAborted();
      const zip = await writeBundle(bank, assets);
      signal.throwIfAborted();
      downloadBlob(zip, `${bank.bank_id}.zip`);
    } catch (cause) { if (!signal.aborted) error.textContent = errorMessage(cause); }
    finally { exportButton.disabled = false; }
  });

  const wrap = element(view, '#gre-question-table-wrap');
  const filterPills = element(view, '.gre-filter-pills');
  const search = element<HTMLInputElement>(view, '#gre-list-search');
  const filteredPractice = element<HTMLButtonElement>(view, '#gre-practice-filtered');
  const filters: [QuestionFilter, string][] = [
    ['all', '全部'], ['unpracticed', '未练'], ['wrong', '错题'], ['correct', '已对'], ['starred', '已收藏'],
  ];
  const filterButtons = filters.map(([key, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'gre-filter-pill';
    button.addEventListener('click', () => { listFilter = key; renderQuestionList(); });
    filterPills.append(button);
    return { key, label, button };
  });

  function updateMetrics() {
    element(view, '#gre-star-total').textContent = String(metrics.starred.length);
    const starredButton = element<HTMLButtonElement>(view, '#gre-practice-starred');
    starredButton.hidden = !metrics.starred.length;
    starredButton.textContent = `练习收藏 (${metrics.starred.length})`;
    element(view, '#gre-clear-history').hidden = !metrics.practiced.length && !metrics.starred.length && !session;
    for (const { key, label, button } of filterButtons) {
      const count = key === 'all' ? bank.questions.length : metrics[key].length;
      button.textContent = `${label} (${count})`;
    }
  }

  function listOptions() {
    const mode = listFilter === 'starred' || listFilter === 'wrong' ? listFilter : 'all';
    const query = new URLSearchParams();
    if (listGroupSelect.value) query.set('group', listGroupSelect.value);
    if (search.value.trim()) query.set('q', search.value.trim());
    if (listFilter === 'unpracticed') query.set('untried', '1');
    if (listFilter === 'correct') query.set('correct', '1');
    return { mode, query } as const;
  }

  function practiceList(start?: string) {
    const { mode, query } = listOptions();
    if (start) query.set('start', start);
    confirmStart(`gre/practice/${bank.bank_id}/${mode}${query.size ? `?${query}` : ''}`);
  }

  function renderQuestionList(page = 0) {
    for (const { key, button } of filterButtons) button.setAttribute('aria-pressed', String(listFilter === key));
    const { mode, query } = listOptions();
    const rows = matchingQuestions(bank.questions, attemptMap, mode, query, searchIndex);
    filteredPractice.hidden = !rows.length || (!query.size && mode === 'all');
    filteredPractice.textContent = `练习筛选结果（${rows.length} 题）`;
    if (rows.length) return showPage(wrap, rows, page, renderQuestionTable);
    wrap.innerHTML = '<p class="gre-help" role="status">当前筛选条件下没有题目。</p><button class="outline-button empty-link" type="button">清除筛选</button>';
    element(wrap, 'button').onclick = () => {
      listFilter = 'all';
      listGroupSelect.value = '';
      search.value = '';
      renderQuestionList();
      search.focus();
    };
  }

  function renderQuestionTable(rows: readonly GreBank['questions'][number][], page: number) {
    const table = document.createElement('table');
    table.className = 'gre-question-table';
    table.innerHTML = '<thead><tr><th>题号</th><th>章节</th><th>题型</th><th>状态</th><th>收藏</th><th>用时 / 次数</th><th>操作</th></tr></thead><tbody></tbody>';
    const tbody = element<HTMLTableSectionElement>(table, 'tbody');
    for (const question of rows) {
      const attempt = attemptMap.get(question.id);
      const tried = (attempt?.tries ?? 0) > 0;
      const tr = tbody.insertRow();
      tr.insertCell().textContent = `第 ${question.number} 题`;
      tr.insertCell().textContent = question.group;
      tr.insertCell().textContent = QUESTION_TYPES[question.type];
      const statusCell = tr.insertCell();
      const badge = document.createElement('span');
      badge.className = !tried ? 'gre-status-badge' : attempt?.lastCorrect ? 'gre-status-badge is-right' : 'gre-status-badge is-wrong';
      badge.textContent = !tried ? '未练' : attempt?.lastCorrect ? '正确' : '待重练';
      statusCell.append(badge);
      const starCell = tr.insertCell();
      const starButton = document.createElement('button');
      starButton.type = 'button';
      starButton.className = 'gre-star-mini';
      starButton.setAttribute('aria-label', `收藏第 ${question.number} 题`);
      starButton.setAttribute('aria-pressed', String(!!attempt?.starred));
      starButton.title = attempt?.starred ? '取消收藏' : '收藏此题';
      starButton.textContent = attempt?.starred ? '★' : '☆';
      starButton.addEventListener('click', async () => {
        try {
          starButton.disabled = true;
          const updated = await store.toggleStar(bank.bank_id, question.id);
          if (signal.aborted) return;
          attemptMap.set(question.id, updated);
          void pushGreProgress(accountId, store, bank.bank_id).catch(() => {});
          metrics = computeMetrics();
          updateMetrics();
          updateStartButton();
          if (listFilter === 'starred') {
            renderQuestionList(page);
            filterButtons.find(({ key }) => key === 'starred')?.button.focus({ preventScroll: true });
          } else {
            starButton.setAttribute('aria-pressed', String(!!updated.starred));
            starButton.title = updated.starred ? '取消收藏' : '收藏此题';
            starButton.textContent = updated.starred ? '★' : '☆';
          }
        } catch (cause) {
          if (!signal.aborted) error.textContent = errorMessage(cause);
        } finally {
          starButton.disabled = false;
        }
      });
      starCell.append(starButton);
      tr.insertCell().textContent = tried ? `${attempt?.tries} 次${attempt?.lastDurationMs !== undefined ? ` · ${formatDuration(attempt.lastDurationMs)}` : ''}` : '—';
      const actionCell = tr.insertCell();
      if (tried) actionCell.append(link('回看', `gre/practice/${bank.bank_id}/review?question=${question.id}`, 'text-button'));
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'text-button';
      go.textContent = '从此题练';
      go.title = '从此题开始，按列表顺序练习剩余题目';
      go.addEventListener('click', () => practiceList(question.id));
      actionCell.append(go);
    }
    return table;
  }

  listGroupSelect.addEventListener('change', () => renderQuestionList());
  filteredPractice.addEventListener('click', () => practiceList());
  updateMetrics();
  search.addEventListener('input', () => renderQuestionList());
  renderQuestionList();
}

export async function mountGre(view: HTMLElement, route: string, { accountId, navigate, signal, onGreAttempt, getCheckinInfo }: Omit<GreScreenContext, 'store'> & { accountId?: string }) {
  const [path, queryPart = ''] = route.split('?', 2);
  const params = new URLSearchParams(queryPart);
  const context: GreScreenContext = { store: greStorage(accountId), navigate, signal, accountId, onGreAttempt, getCheckinInfo };
  const bankMatch = bankRoute.exec(path);
  const draftMatch = draftRoute.exec(path);
  const practiceMatch = practiceRoute.exec(path);
  const category = hubCategory(path) ?? 'gre';
  if (path === 'ielts/writing') {
    const { mountWriting } = await import('../ielts/writing.ts');
    if (!signal.aborted) mountWriting(view, signal, accountId);
    return;
  }
  if (path === 'gre/import' || path === 'gre/pdf') return importForm(view, context, path === 'gre/pdf', bankCategory(params.get('category')));
  if (draftMatch) {
    const draft = await context.store.draft(draftMatch[1]);
    if (signal.aborted) return;
    if (!draft) throw new Error('此浏览器没有该账号的 PDF 草稿。');
    const { mountEditor } = await import('./editor/page.ts');
    if (!signal.aborted) return mountEditor(view, { ...context, draft });
    return;
  }
  const bankId = (bankMatch ?? practiceMatch)?.[1];
  if (bankId) {
    const bank = await context.store.bank(bankId);
    if (signal.aborted) return;
    if (!bank) throw new Error('此浏览器没有该账号的题库。');
    if (bankMatch) return bankPage(view, { ...context, bank }, params.get('kind') === 'mock');
    const mode = practiceMatch?.[2];
    if (!mode || !isGreMode(mode)) throw new Error('未知的练习方式。');
    if (bankCategory(bank.category) !== 'gre' && params.has('kind') &&
      (params.get('kind') !== 'timed' || params.get('preset') !== 'custom')) return navigate(`gre/bank/${bankId}`);
    const { mountPractice } = await import('./practice/page.ts');
    if (!signal.aborted) return mountPractice(view, { ...context, bank, mode, params });
    return;
  }
  return hub(view, context, category);
}
