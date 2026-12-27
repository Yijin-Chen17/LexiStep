import type { VocabularyDeck, VocabularyWord } from '../vocabulary/vocabulary.ts';
import type { VocabularyProgress } from '../vocabulary/study.ts';
import { deckLearnedCount, wordForPractice } from '../vocabulary/study.ts';
import { accountAction, accountList, matchesSearch } from './account-list.ts';
import { downloadBlob } from '../dom.ts';
import { errorMessage } from '../../../shared/validation.ts';
import { BANK_CATEGORIES, bankCategory } from '../../../shared/gre-bank.ts';
import { BUILTIN_ID } from '../../../shared/study-snapshot.ts';

function libraryRow(title: string, detail: string, actions: HTMLButtonElement[]) {
  const article = document.createElement('article');
  article.className = 'gre-bank-row';
  const info = document.createElement('div');
  const heading = document.createElement('h3');
  heading.textContent = title;
  const summary = document.createElement('p');
  summary.textContent = detail;
  info.append(heading, summary);
  const buttons = document.createElement('div');
  buttons.className = 'gre-actions';
  buttons.append(...actions);
  article.append(info, buttons);
  return article;
}

function removeButton(name: string, status: HTMLElement, remove: () => Promise<void>) {
  const button = accountAction('删除', async () => {
    if (!confirm(`删除「${name}」及其学习记录？此操作无法撤销。`)) return;
    button.disabled = true;
    try {
      await remove();
    } catch (error) {
      status.textContent = errorMessage(error);
      button.disabled = false;
    }
  }, true);
  button.classList.add('gre-danger-link');
  return button;
}

interface WordLibrary {
  entries: { id: string; name: string }[];
  current: () => string;
  get: (id: string) => { source: VocabularyDeck; progress: VocabularyProgress } | undefined;
  select: (id: string, page?: 'words' | 'vocabulary') => void;
  remove: (id: string) => Promise<void>;
  download: (name: string, words: VocabularyWord[]) => void;
}

export function renderPersonalWords(list: HTMLElement, status: HTMLElement, library: WordLibrary) {
  const refresh = accountList(list, library.entries, {
    placeholder: '搜索单词本名称', filterLabel: '单词本来源',
    filters: { all: '全部单词本', imported: '已导入', builtin: '内置' },
    matches: ({ id, name }, query, filter) => matchesSearch(query, name) &&
      (filter === 'all' || (filter === 'builtin') === (id === BUILTIN_ID)),
    empty: '还没有单词本，可导入 CSV 或从公共资料库添加。',
    row({ id, name }) {
      const current = id === library.current();
      const actions = [];
      const entry = library.get(id);
      let detail = id === BUILTIN_ID ? '暂时无法读取内置词库，请检查连接后重试。' : '词库格式异常';
      if (entry) {
        const { source, progress } = entry;
        const learned = deckLearnedCount(progress, source);
        detail = `${source.eligible.length} 个可练习词 · 已学 ${learned} 词 · ${progress.mistakes.length} 个错词`;
        if (current) {
          actions.push(accountAction('去背单词', () => library.select(id, 'words')));
        } else {
          actions.push(accountAction('设为当前', () => { library.select(id); refresh(); }));
        }
        actions.push(accountAction('查看词库', () => library.select(id, 'vocabulary')));
        actions.push(accountAction('导出 CSV', () => library.download(`${name}.csv`, source.words.map(word => wordForPractice(progress, word)))));
      }
      if (id !== BUILTIN_ID) actions.push(removeButton(name, status, async () => {
        await library.remove(id);
        library.entries.splice(library.entries.findIndex(item => item.id === id), 1);
        refresh();
      }));
      return libraryRow(current ? `${name} · 当前使用中` : name, detail, actions);
    },
  });
}

export async function renderPersonalBanks(list: HTMLElement, status: HTMLElement, accountId: string | undefined, navigate: (page: string) => void) {
  status.textContent = '正在读取题库…';
  try {
    const { greStorage, bankStats } = await import('../gre/storage.ts');
    const store = greStorage(accountId);
    const entries = await bankStats(store, await store.listBanks());
    if (!list.isConnected) return;
    status.textContent = '';
    if (!entries.length) {
      list.innerHTML = '<p class="page-subtitle">还没有题库，可导入 PDF、ZIP 或添加原创演示题。</p><a class="outline-button" href="#exams">前往刷题中心</a>';
      return;
    }
    const refresh = accountList(list, entries, {
      placeholder: '搜索题库名称或考试', filterLabel: '考试板块或练习状态',
      filters: { all: '全部题库', ...BANK_CATEGORIES, active: '进行中', wrong: '有错题', new: '尚未作答' },
      matches: ({ bank, active, wrong, practiced }, query, filter) => matchesSearch(query, bank.title, BANK_CATEGORIES[bankCategory(bank.category)]) &&
        (filter === 'all' || filter === bankCategory(bank.category) || (filter === 'active' && !!active) || (filter === 'wrong' && wrong > 0) || (filter === 'new' && !practiced)),
      empty: '还没有题库，可导入 PDF、ZIP 或从公共资料库添加。',
      row(entry) {
        const { bank, active, practiced, wrong } = entry;
        const id = bank.bank_id;
        const actions = [];
        if (active) actions.push(accountAction('继续练习', () => navigate(`gre/practice/${id}/resume`)));
        actions.push(accountAction('打开题库', () => navigate(`gre/bank/${id}`)));
        const download = accountAction('导出 ZIP', async () => {
          download.disabled = true;
          try {
            const { writeBundle } = await import('../gre/bundle.ts');
            const blob = await writeBundle(bank, await store.assetsForBank(id));
            if (list.isConnected) downloadBlob(blob, `${id}.zip`);
          } catch (error) { status.textContent = errorMessage(error); }
          finally { download.disabled = false; }
        });
        actions.push(download, removeButton(bank.title, status, async () => {
          const { pushGreDeleteBank } = await import('../gre/sync.ts');
          await store.deleteBank(id);
          await pushGreDeleteBank(accountId, id);
          entries.splice(entries.indexOf(entry), 1);
          refresh();
        }));
        return libraryRow(bank.title, `${BANK_CATEGORIES[bankCategory(bank.category)]} · ${bank.questions.length} 道题 · 已练 ${practiced} 题 · ${wrong} 题待重练`, actions);
      },
    });
  } catch (error) {
    status.textContent = `无法读取本机题库。${errorMessage(error)}`;
    list.replaceChildren(accountAction('重新读取', () => {
      list.replaceChildren();
      void renderPersonalBanks(list, status, accountId, navigate);
    }));
  }
}
