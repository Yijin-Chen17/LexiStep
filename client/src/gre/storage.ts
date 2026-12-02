import type { GreBank } from '../../../shared/gre-bank.ts';
import type { GreAttempt, GreDraft, GreFeedback, GreSession } from './types.ts';

interface StoreValues {
  banks: GreBank;
  assets: Blob;
  drafts: GreDraft;
  documents: Blob;
  sessions: GreSession;
  attempts: GreAttempt;
}

type StoreName = keyof StoreValues;
const STORES: StoreName[] = ['banks', 'assets', 'drafts', 'documents', 'sessions', 'attempts'];
let database: Promise<IDBDatabase> | null = null;

function openDatabase() {
  if (!database) database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('lexistep.gre', 1);
    request.onupgradeneeded = () => {
      for (const name of STORES) request.result.createObjectStore(name);
    };
    request.onblocked = () => reject(new Error('另一个窗口正在使用旧版 GRE 数据库，请刷新后重试。'));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); database = null; };
      resolve(request.result);
    };
  }).catch((error) => { database = null; throw error; });
  return database;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<K extends StoreName, T>(names: K[], mode: IDBTransactionMode, operation: (stores: Record<K, IDBObjectStore>) => T | Promise<T>) {
  const db = await openDatabase();
  const tx = db.transaction(names, mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('保存操作已取消。'));
  });
  done.catch(() => {});
  try {
    const value = await operation(Object.fromEntries(names.map((name) => [name, tx.objectStore(name)])) as Record<K, IDBObjectStore>);
    await done;
    return value;
  } catch (error) {
    try { tx.abort(); } catch { /* The transaction already completed. */ }
    await done.catch(() => {});
    throw error;
  }
}

export type GreStorage = ReturnType<typeof greStorage>;

export function greStorage(accountId?: string) {
  const scope = accountId ? ['account', accountId] : ['guest'];
  const key = (...parts: IDBValidKey[]) => [...scope, ...parts];
  const range = (...parts: string[]) => IDBKeyRange.bound(key(...parts), key(...parts, []));
  const read = <K extends StoreName>(store: K, ...parts: string[]) =>
    transaction([store], 'readonly', (stores) => result<StoreValues[K] | undefined>(stores[store].get(key(...parts))));
  const list = <K extends StoreName>(store: K, ...parts: string[]) =>
    transaction([store], 'readonly', (stores) => result<StoreValues[K][]>(stores[store].getAll(range(...parts))));
  const put = <K extends StoreName>(store: K, value: StoreValues[K], ...parts: string[]) => transaction([store], 'readwrite', (stores) => result(stores[store].put(value, key(...parts))));
  return {
    listBanks: () => list('banks'),
    deleteBank: (id: string) => transaction(['banks', 'assets', 'sessions', 'attempts'], 'readwrite', ({ banks, assets, sessions, attempts }) => {
      banks.delete(key(id));
      assets.delete(range(id));
      sessions.delete(key(id));
      attempts.delete(range(id));
    }),
    bank: (id: string) => read('banks', id),
    asset: (bank: string, id: string) => read('assets', bank, id),
    draft: (id: string) => read('drafts', id),
    listDrafts: () => list('drafts'),
    sourcePdf: (draft: string, id: string) => read('documents', draft, id),
    saveDraft: (draft: GreDraft) => put('drafts', draft, draft.id),
    createDraft: (draft: GreDraft, files: ReadonlyMap<string, Blob>) => transaction(['drafts', 'documents'], 'readwrite', ({ drafts, documents }) => {
      drafts.add(draft, key(draft.id));
      for (const [id, file] of files) documents.put(file, key(draft.id, id));
    }),
    importBank: (bank: GreBank, blobs: ReadonlyMap<string, Blob>, expected?: GreBank) => transaction(['banks', 'assets', 'sessions'], 'readwrite', async ({ banks, assets, sessions }) => {
      const current = await result<GreBank | undefined>(banks.get(key(bank.bank_id)));
      if (JSON.stringify(current ?? null) !== JSON.stringify(expected ?? null)) throw new Error('题库刚被另一个窗口修改，请重新导入。');
      assets.delete(range(bank.bank_id));
      for (const [id, blob] of blobs) assets.put(blob, key(bank.bank_id, id));
      banks.put(bank, key(bank.bank_id));
      if (current && JSON.stringify(current) !== JSON.stringify(bank)) sessions.delete(key(bank.bank_id));
    }),
    attempts: (bank: string) => list('attempts', bank),
    session: (bank: string) => read('sessions', bank),
    newSession: (bank: string, session: GreSession, expected?: GreSession) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const latest = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (latest?.id !== expected?.id || latest?.index !== expected?.index || latest?.feedback?.questionId !== expected?.feedback?.questionId) {
        throw new Error('练习已在另一个窗口更新，请刷新。');
      }
      sessions.put(session, key(bank));
    }),
    saveSelection: (bank: string, session: GreSession, selection: string[]) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const current = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (current?.id === session.id && current.index === session.index && !current.feedback) {
        sessions.put({ ...current, selection }, key(bank));
      }
    }),
    submit: (bank: string, session: GreSession, feedback: GreFeedback) => transaction(['sessions', 'attempts'], 'readwrite', async ({ sessions, attempts }) => {
      const current = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (current?.id !== session.id || current.index !== session.index) throw new Error('练习已在另一个窗口更新，请刷新。');
      if (current.feedback) return current;
      const questionId = current.queue[current.index];
      if (questionId !== feedback.questionId) throw new Error('当前练习题已变更，请刷新。');
      const previous = await result<GreAttempt | undefined>(attempts.get(key(bank, questionId)));
      attempts.put({ questionId, tries: (previous?.tries ?? 0) + 1, wrong: (previous?.wrong ?? 0) + Number(!feedback.correct),
        lastCorrect: feedback.correct, lastSelection: feedback.submitted, lastAt: new Date().toISOString() }, key(bank, questionId));
      const next = { ...current, feedback, results: [...current.results, feedback.correct], records: [...(current.records ?? []), feedback] };
      sessions.put(next, key(bank));
      return next;
    }),
    advance: (bank: string, session: GreSession) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const current = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (current?.id !== session.id || current.index !== session.index || !current.feedback) throw new Error('练习已在另一个窗口更新，请刷新。');
      const next = { ...current, index: current.index + 1, selection: [], feedback: null };
      sessions.put(next, key(bank));
      return next;
    }),
  };
}
