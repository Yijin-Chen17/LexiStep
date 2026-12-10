import { readBundle } from '../gre/bundle.ts';
import { greStorage } from '../gre/storage.ts';
import { pushGreBank } from '../gre/sync.ts';
import { readVocabulary } from '../vocabulary/vocabulary.ts';
import type { AccountUser } from './account-ui.ts';

interface Book { id: string; name: string; kind: 'vocabulary' | 'questions'; content?: string }
async function request(path: string, body?: object) {
  const response = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败。');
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
export async function renderShared(content: HTMLElement, user: AccountUser | null, importVocabulary: (name: string, csv: string) => Promise<void>, setStatus: (message: string, error?: boolean) => void, navigate: (page: string) => void, management = false, kind?: 'vocabulary' | 'questions') {
  const isAdmin = management && user?.role === 'admin';
  content.innerHTML = `<p class="account-identity">管理员分享的词库和题包，所有人都可以使用。</p><div id="shared-list"></div>
    ${isAdmin ? `<div id="shared-drafts"></div>
      <form class="account-form account-card" id="shared-upload"><h3>发布公共资料</h3>
        <label>类型<select name="kind"><option value="vocabulary">单词本 CSV</option><option value="questions">题本 ZIP</option><option value="questions-pdf">题本 PDF（识别并校对）</option></select></label>
        <label>名称<input name="name" maxlength="200" required></label>
        <label>文件<input name="file" type="file" accept=".csv,text/csv" required></label>
        <div id="shared-pdf-options" class="shared-pdf-options" hidden>
          <label class="gre-auto-scan"><input type="checkbox" name="autoScan" checked>打开后识别整份 PDF 的题目和答案</label>
          <details><summary>另选配套答案 PDF</summary><label>答案 PDF<input type="file" name="answerFile" accept=".pdf,application/pdf"></label></details>
        </div>
        <button class="primary-button" type="submit">发布</button>
      </form>` : ''}`;
  const list = content.querySelector<HTMLElement>('#shared-list')!;
  try {
    const { books } = await request('shared/books') as { books: Book[] };
    const filtered = kind ? books.filter(book => book.kind === kind) : books;
    if (!filtered.length) list.textContent = '暂无公共资料。';
    for (const book of filtered) {
      const row = document.createElement('div'); row.className = 'shared-row';
      const name = document.createElement('span'); name.textContent = `${book.name} · ${book.kind === 'vocabulary' ? '单词本' : '题本'}`;
      const use = document.createElement('button'); use.className = 'outline-button'; use.type = 'button'; use.textContent = '添加到我的资料库';
      use.onclick = async () => {
        use.disabled = true; setStatus('正在载入…');
        try {
          const result = await request(`shared/book?id=${encodeURIComponent(book.id)}`) as { book: Book };
          if (book.kind === 'vocabulary') await importVocabulary(book.name, result.book.content!);
          else {
            const raw = atob(result.book.content!); const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
            const { bank, assets } = await readBundle(new Blob([bytes]));
            const store = greStorage(user?.id); const existing = await store.bank(bank.bank_id);
            if (existing && JSON.stringify(existing) !== JSON.stringify(bank)) throw new Error('已存在同编号的不同题库，请先通过题包导入界面确认更新。');
            if (!existing) {
              await store.importBank(bank, assets);
              void pushGreBank(user?.id, store, bank).catch(() => {});
            }
            navigate('my-banks');
          }
          content.closest('dialog')?.close();
        } catch (error) { setStatus(error instanceof Error ? error.message : '载入失败。', true); }
        finally { use.disabled = false; }
      };
      row.append(name, use);
      if (isAdmin) {
        const del = document.createElement('button'); del.type = 'button'; del.className = 'text-button'; del.textContent = '移除';
        del.onclick = async () => { if (!confirm(`移除公共资料「${book.name}」？已导入的副本不会删除。`)) return; try { await request('admin/delete-book', { id: book.id }); await renderShared(content, user, importVocabulary, setStatus, navigate, management, kind); } catch (error) { setStatus(error instanceof Error ? error.message : '移除失败。', true); } };
        row.append(del);
      }
      list.append(row);
    }

    if (isAdmin) {
      const store = greStorage(user.id);
      const drafts = (await store.listDrafts()).filter((draft) => draft.target === 'shared');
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
          remove.onclick = async () => {
            if (!confirm(`删除公共 PDF 草稿「${draft.title}」？此操作无法撤销。`)) return;
            await store.deleteDraft(draft.id);
            await renderShared(content, user, importVocabulary, setStatus, navigate, management, kind);
          };
          actions.append(edit, remove);
          row.append(title, actions);
          draftBox.append(row);
        }
      }

      const uploadForm = content.querySelector<HTMLFormElement>('#shared-upload');
      if (uploadForm) {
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

        uploadForm.addEventListener('submit', async (event) => {
          event.preventDefault();
          const data = new FormData(uploadForm);
          const file = data.get('file');
          if (!(file instanceof File) || !file.size) return;
          const uploadKind = String(data.get('kind'));
          submitButton.disabled = true;
          try {
            if (uploadKind === 'questions-pdf') {
              setStatus('正在打开 PDF…');
              const answerInput = data.get('answerFile');
              const { createPdfDraft } = await import('../gre/page.ts');
              const created = await createPdfDraft({
                store,
                file,
                answerFile: answerInput instanceof File ? answerInput : null,
                title: String(data.get('name') ?? ''),
                autoScan: data.has('autoScan'),
                target: 'shared',
              });
              content.closest('dialog')?.close();
              setStatus('');
              navigate(`gre/draft/${created.id}`);
              return;
            }
            if (file.size > (uploadKind === 'vocabulary' ? 2_000_000 : 64 * 1024 * 1024)) throw new Error('文件过大。');
            let contentData: string;
            if (uploadKind === 'vocabulary') { contentData = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); readVocabulary(contentData); }
            else { await readBundle(file); contentData = await encode(file); }
            setStatus('正在发布…'); await request('admin/books', { kind: uploadKind, name: String(data.get('name')), content: contentData });
            await renderShared(content, user, importVocabulary, setStatus, navigate, management, kind); setStatus('已发布。');
          } catch (error) { setStatus(error instanceof Error ? error.message : '发布失败。', true); }
          finally { submitButton.disabled = false; }
        });
      }
    }
  } catch (error) { setStatus(error instanceof Error ? error.message : '无法读取公共资料。', true); }
}
