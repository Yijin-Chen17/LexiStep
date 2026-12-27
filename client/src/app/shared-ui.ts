import { categoryOptions } from '../gre/routes.ts';
import { BANK_CATEGORIES, bankCategory, type BankCategory } from '../../../shared/gre-bank.ts';
import { readBundle } from '../gre/bundle.ts';
import { greStorage } from '../gre/storage.ts';
import { pushGreBank } from '../gre/sync.ts';
import { readVocabulary } from '../vocabulary/vocabulary.ts';
import type { AccountUser } from './account-ui.ts';
import { accountAction, accountList, matchesSearch } from './account-list.ts';

interface Book {
  id: string;
  name: string;
  kind: 'vocabulary' | 'questions';
  sourceId: string | null;
  itemCount: number | null;
  category?: BankCategory | null;
  created: number;
}

interface SharedOptions {
  user: AccountUser | null;
  importedVocabularyIds: () => string[];
  importVocabulary: (name: string, csv: string) => Promise<void>;
  setStatus: (message: string, error?: boolean) => void;
  navigate: (page: string) => void;
  management: boolean;
  kind?: Book['kind'];
}

export function matchesBook(book: Book, query: string, filter: string, added: boolean) {
  if ((filter === 'added' && !added) || (filter === 'available' && added)) return false;
  if ((filter === 'vocabulary' || filter === 'questions') && book.kind !== filter) return false;
  const category = book.kind === 'questions' ? bankCategory(book.category) : null;
  if (Object.hasOwn(BANK_CATEGORIES, filter) && filter !== category) return false;
  return matchesSearch(query, book.name, category && BANK_CATEGORIES[category]);
}

async function request(path: string, body?: object) {
  const large = path.startsWith('shared/book?') || path === 'admin/books';
  const response = await fetch(`/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(large ? 90_000 : 15_000),
  }).catch(() => { throw new Error('无法连接公共资料库，请检查网络后重试。'); });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || '公共资料服务暂时不可用，请稍后重试。');
  return data;
}

function encode(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('文件读取失败。'));
    reader.readAsDataURL(file);
  });
}

export function renderShared(content: HTMLElement, options: SharedOptions) {
  const { user, importVocabulary, importedVocabularyIds, navigate, management, kind } = options;
  const isAdmin = management && user?.role === 'admin';
  content.innerHTML = `<p class="account-identity">${isAdmin ? '发布或移除公共资料。移除后，已添加的个人副本仍会保留。' : '添加后可以在「我的资料库」中查看和练习。'}</p><div id="shared-list"></div>
    ${isAdmin ? `<div id="shared-drafts"></div>
      <form class="account-form account-card" id="shared-upload"><h3>发布公共资料</h3>
        <label>类型<select name="kind"><option value="vocabulary">单词本 CSV</option><option value="questions">题库 ZIP</option><option value="questions-pdf">题库 PDF（识别并校对）</option></select></label>
        <label>名称<input type="text" name="name" maxlength="200" required></label>
        <label>文件<input name="file" type="file" accept=".csv,text/csv" required></label>
        <div id="shared-pdf-options" class="shared-pdf-options" hidden>
          <label>考试板块<select name="category">${categoryOptions()}</select></label>
          <label class="gre-auto-scan"><input type="checkbox" name="autoScan" checked>打开后识别整份 PDF 的题目和答案</label>
          <details><summary>另选配套答案 PDF</summary><label>答案 PDF<input type="file" name="answerFile" accept=".pdf,application/pdf"></label></details>
        </div>
        <button class="primary-button" type="submit">发布</button>
      </form>` : ''}`;
  const list = content.querySelector<HTMLElement>('#shared-list')!;
  const store = greStorage(user?.id);
  const current = () => list.isConnected;
  const setStatus = (message: string, error = false) => {
    if (current()) options.setStatus(message, error);
  };
  let busy = false;
  async function run(label: string, operation: () => Promise<void>) {
    if (busy || !current()) return;
    busy = true;
    content.inert = true;
    content.setAttribute('aria-busy', 'true');
    setStatus(label);
    try {
      await operation();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '操作未完成，请稍后重试。', true);
    } finally {
      busy = false;
      if (current()) {
        content.inert = false;
        content.removeAttribute('aria-busy');
      }
    }
  }

  let loadId = 0;
  async function loadBooks() {
    const id = ++loadId;
    const latest = () => current() && id === loadId;
    list.textContent = '正在读取公共资料…';
    try {
      const { books } = await request('shared/books') as { books: Book[] };
      if (!latest()) return;
      const entries = kind ? books.filter(book => book.kind === kind) : books;
      const words = new Set(importedVocabularyIds());
      const banks = new Set<string>();
      if (entries.some(book => book.kind === 'questions' && book.sourceId)) {
        try {
          for (const bank of await store.listBanks()) banks.add(bank.bank_id);
        } catch {
          if (latest()) setStatus('无法读取本机题库，暂时无法确认题库添加状态。', true);
        }
      }
      if (!latest()) return;
      const added = (book: Book) => !!book.sourceId && (book.kind === 'vocabulary' ? words : banks).has(book.sourceId);
      const filters: Record<string, string> = { all: '全部资料' };
      if (!kind) Object.assign(filters, { vocabulary: '单词本', questions: '题库' });
      if (kind !== 'vocabulary') Object.assign(filters, BANK_CATEGORIES);
      Object.assign(filters, { added: '已添加', available: '未添加' });

      async function addBook(book: Book) {
        const { book: result } = await request(`shared/book?id=${encodeURIComponent(book.id)}`);
        if (!current()) return;
        if (result?.id !== book.id || result.kind !== book.kind || typeof result.content !== 'string') {
          throw new Error('公共资料内容有误，请重新加载。');
        }
        if (book.kind === 'vocabulary') {
          if (!words.has(result.sourceId)) await importVocabulary(book.name, result.content);
          if (current()) navigate('my-words');
          return;
        }
        const raw = atob(result.content);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        const { bank, assets } = await readBundle(new Blob([bytes]));
        const existing = await store.bank(bank.bank_id);
        if (!current()) return;
        if (existing && JSON.stringify(existing) !== JSON.stringify(bank)) throw new Error('已存在同编号的不同题库，请先通过题包导入界面确认更新。');
        if (!existing) {
          await store.importBank(bank, assets);
          banks.add(bank.bank_id);
          book.sourceId = bank.bank_id;
          if (current()) refresh();
          try {
            await pushGreBank(user?.id, store, bank);
          } catch {
            throw new Error('题库已添加到本机，账号同步未完成。可在刷题中心重新同步。');
          }
        }
        if (current()) navigate('my-banks');
      }

      const refresh = accountList(list, entries, {
        placeholder: '按资料名称搜索', filterLabel: '筛选公共资料', filters, empty: '暂无公共资料。',
        matches: (book, query, filter) => matchesBook(book, query, filter, added(book)),
        row(book) {
          const isWords = book.kind === 'vocabulary';
          const row = document.createElement('div');
          row.className = 'shared-row';
          const info = document.createElement('div');
          const name = document.createElement('strong');
          name.textContent = book.name;
          const detail = document.createElement('p');
          const count = book.itemCount ? `${book.itemCount} ${isWords ? '个可练习词' : '道题'}` : '';
          detail.textContent = [isWords ? '单词本' : BANK_CATEGORIES[bankCategory(book.category)] + '题库', count, new Date(book.created).toLocaleDateString('zh-CN')].filter(Boolean).join(' · ');
          if (added(book)) {
            const badge = document.createElement('span');
            badge.className = 'added';
            badge.textContent = isWords ? ' · 已添加' : ' · 已添加同编号题库';
            detail.append(badge);
          }
          info.append(name, detail);
          const actions = document.createElement('div');
          actions.className = 'account-actions';
          if (added(book)) {
            actions.append(accountAction(isWords ? '查看我的单词本' : '打开我的题库', () => {
              navigate(isWords ? 'my-words' : `gre/bank/${book.sourceId}`);
            }));
          } else {
            actions.append(accountAction('添加到我的资料库', () => {
              void run('正在添加资料…', () => addBook(book));
            }));
          }
          if (isAdmin) actions.append(accountAction('移除', () => {
            if (!confirm(`移除公共资料「${book.name}」？已导入的副本不会删除。`)) return;
            void run('正在移除…', async () => {
              await request('admin/delete-book', { id: book.id });
              if (!current()) return;
              entries.splice(entries.indexOf(book), 1);
              refresh();
              setStatus(`已移除「${book.name}」。`);
            });
          }, true));
          row.append(info, actions);
          return row;
        },
      });
    } catch (error) {
      if (!latest()) return;
      list.textContent = error instanceof Error ? error.message : '无法读取公共资料。';
      list.append(accountAction('重新加载', () => { void loadBooks(); }));
    }
  }
  void loadBooks();
  if (!isAdmin) return;

  async function loadDrafts() {
    const drafts = (await store.listDrafts()).filter((draft) => draft.target === 'shared');
    if (!current()) return;
    const draftBox = content.querySelector<HTMLElement>('#shared-drafts');
    if (draftBox && drafts.length) {
      draftBox.className = 'account-card';
      draftBox.innerHTML = '<h3>待发布的公共 PDF 草稿</h3>';
      for (const draft of drafts) {
        const row = document.createElement('div'); row.className = 'shared-row';
        const title = document.createElement('span');
        title.textContent = `${draft.title} · ${draft.questions.length} 道草稿题（${draft.questions.filter((q) => q.verified).length} 道已核对）`;
        const actions = document.createElement('div'); actions.className = 'gre-actions';
        const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'outline-button'; edit.textContent = '继续校对';
        edit.onclick = () => { content.closest('dialog')?.close(); navigate(`gre/draft/${draft.id}`); };
        const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'text-button'; remove.textContent = '删除草稿';
        remove.onclick = () => {
          if (!confirm(`删除公共 PDF 草稿「${draft.title}」？此操作无法撤销。`)) return;
          void run('正在删除草稿…', async () => {
            await store.deleteDraft(draft.id);
            row.remove();
            if (!draftBox.querySelector('.shared-row')) draftBox.remove();
            setStatus('草稿已删除。');
          });
        };
        actions.append(edit, remove);
        row.append(title, actions);
        draftBox.append(row);
      }
    }
  }
  void loadDrafts().catch(() => setStatus('本机 PDF 草稿读取失败，仍可发布 CSV 和 ZIP。', true));

  const uploadForm = content.querySelector<HTMLFormElement>('#shared-upload')!;
  const kindSelect = uploadForm.querySelector<HTMLSelectElement>('[name="kind"]')!;
  const nameInput = uploadForm.querySelector<HTMLInputElement>('[name="name"]')!;
  const fileInput = uploadForm.querySelector<HTMLInputElement>('[name="file"]')!;
  const pdfOptions = uploadForm.querySelector<HTMLElement>('#shared-pdf-options')!;
  const answerFileInput = uploadForm.querySelector<HTMLInputElement>('[name="answerFile"]')!;
  const autoScanInput = uploadForm.querySelector<HTMLInputElement>('[name="autoScan"]')!;
  const autoScanLabel = uploadForm.querySelector<HTMLElement>('.gre-auto-scan')!;
  const submitButton = uploadForm.querySelector<HTMLButtonElement>('[type="submit"]')!;

  const syncUploadMode = () => {
    const selected = kindSelect.value;
    const isPdf = selected === 'questions-pdf';
    fileInput.accept = selected === 'vocabulary' ? '.csv,text/csv' : isPdf ? '.pdf,application/pdf' : '.zip,application/zip';
    nameInput.required = !isPdf;
    nameInput.placeholder = isPdf ? '可选，默认使用原 PDF 文件名' : '';
    pdfOptions.hidden = !isPdf;
    submitButton.textContent = isPdf ? '导入并校对' : '发布';
  };
  kindSelect.addEventListener('change', () => {
    fileInput.value = '';
    answerFileInput.value = '';
    autoScanInput.disabled = false;
    autoScanLabel.hidden = false;
    syncUploadMode();
  });
  answerFileInput.addEventListener('change', () => {
    autoScanInput.disabled = !!answerFileInput.files?.length;
    autoScanLabel.hidden = autoScanInput.disabled;
  });
  syncUploadMode();

  uploadForm.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(uploadForm);
    const file = data.get('file');
    if (!(file instanceof File) || !file.size) return setStatus('请选择非空文件。', true);
    const uploadKind = String(data.get('kind'));
    const title = nameInput.value.trim();
    if (!title && uploadKind !== 'questions-pdf') return setStatus('请填写资料名称。', true);
    void run('正在检查文件…', async () => {
      if (uploadKind === 'questions-pdf') {
        setStatus('正在打开 PDF…');
        const answerInput = data.get('answerFile');
        const { createPdfDraft } = await import('../gre/page.ts');
        if (!current()) return;
        const created = await createPdfDraft({
          store, file, title, target: 'shared', category: bankCategory(data.get('category')), autoScan: data.has('autoScan'),
          answerFile: answerInput instanceof File ? answerInput : null,
        });
        if (current()) navigate(`gre/draft/${created.id}`);
        return;
      }
      let contentData: string;
      if (uploadKind === 'vocabulary') {
        if (file.size > 2_000_000) throw new Error('CSV 文件不能超过 2 MB。');
        const bytes = await file.arrayBuffer();
        try { contentData = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { throw new Error('请将 CSV 另存为 UTF-8 编码后重试。'); }
        readVocabulary(contentData);
      } else {
        if (file.size > 64 * 1024 * 1024) throw new Error('ZIP 题库不能超过 64 MiB。');
        await readBundle(file);
        contentData = await encode(file);
      }
      if (!current()) return;
      setStatus('正在发布…');
      await request('admin/books', { kind: uploadKind, name: title, content: contentData });
      if (!current()) return;
      nameInput.value = '';
      fileInput.value = '';
      setStatus(`已发布「${title}」。`);
      await loadBooks();
    });
  });
}
