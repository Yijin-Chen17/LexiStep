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
  content.innerHTML = `<p class="account-identity">管理员分享的词库和题包，所有人都可以使用。</p><div id="shared-list"></div>${management && user?.role === 'admin' ? `<form class="account-form account-card" id="shared-upload"><h3>发布公共资料</h3><label>类型<select name="kind"><option value="vocabulary">单词本 CSV</option><option value="questions">题本 ZIP</option></select></label><label>名称<input name="name" maxlength="200" required></label><label>文件<input name="file" type="file" accept=".csv,.zip" required></label><button class="primary-button">发布</button></form>` : ''}`;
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
      if (management && user?.role === 'admin') {
        const del = document.createElement('button'); del.type = 'button'; del.className = 'text-button'; del.textContent = '移除';
        del.onclick = async () => { if (!confirm(`移除公共资料「${book.name}」？已导入的副本不会删除。`)) return; try { await request('admin/delete-book', { id: book.id }); await renderShared(content, user, importVocabulary, setStatus, navigate, management, kind); } catch (error) { setStatus(error instanceof Error ? error.message : '移除失败。', true); } };
        row.append(del);
      }
      list.append(row);
    }
    content.querySelector<HTMLFormElement>('#shared-upload')?.addEventListener('submit', async event => {
      event.preventDefault(); const form = event.currentTarget as HTMLFormElement; const data = new FormData(form); const file = data.get('file');
      if (!(file instanceof File) || !file.size) return;
      const uploadKind = String(data.get('kind')); const submit = form.querySelector<HTMLButtonElement>('button')!; submit.disabled = true;
      try {
        if (file.size > (uploadKind === 'vocabulary' ? 2_000_000 : 64 * 1024 * 1024)) throw new Error('文件过大。');
        let contentData: string;
        if (uploadKind === 'vocabulary') { contentData = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()); readVocabulary(contentData); }
        else { await readBundle(file); contentData = await encode(file); }
        setStatus('正在发布…'); await request('admin/books', { kind: uploadKind, name: String(data.get('name')), content: contentData });
        await renderShared(content, user, importVocabulary, setStatus, navigate, management, kind); setStatus('已发布。');
      } catch (error) { setStatus(error instanceof Error ? error.message : '发布失败。', true); }
      finally { submit.disabled = false; }
    });
  } catch (error) { setStatus(error instanceof Error ? error.message : '无法读取公共资料。', true); }
}
