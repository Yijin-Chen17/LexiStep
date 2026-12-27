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

function scopeKey(accountId: string | undefined, ...parts: IDBValidKey[]) {
  const scope = accountId ? ['account', accountId] : ['guest'];
  return [...scope, ...parts];
}

function scopeRange(accountId: string | undefined, ...parts: string[]) {
  return IDBKeyRange.bound(scopeKey(accountId, ...parts), scopeKey(accountId, ...parts, []));
}

function cursorAll<T>(store: IDBObjectStore, range: IDBKeyRange): Promise<[IDBValidKey[], T][]> {
  return new Promise((resolve, reject) => {
    const entries: [IDBValidKey[], T][] = [];
    const request = store.openCursor(range);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { resolve(entries); return; }
      entries.push([cursor.key as IDBValidKey[], cursor.value as T]);
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
  });
}

export function normalizeSession(session: GreSession): GreSession {
  // IDs such as "constructor" and "toString" are valid in imported banks.
  const answers: Record<string, GreFeedback> = Object.assign(Object.create(null), session.answers);
  for (const record of session.records ?? []) {
    if (!answers[record.questionId]) answers[record.questionId] = record;
  }
  if (session.feedback && !answers[session.feedback.questionId]) {
    answers[session.feedback.questionId] = session.feedback;
  }
  const selections: Record<string, string[]> = Object.assign(Object.create(null), session.selections);
  const activeId = session.queue[session.index];
  if (activeId && !selections[activeId] && session.selection.length) {
    selections[activeId] = [...session.selection];
  }
  const pendingTimes = Object.assign(Object.create(null), session.pendingTimes);
  return { ...session, answers, selections, pendingTimes };
}

function activeSession(raw: GreSession | undefined, expected: GreSession) {
  if (!raw || raw.id !== expected.id || raw.index !== expected.index || !!raw.completed !== !!expected.completed) {
    throw new Error('练习已在另一个窗口更新，请刷新。');
  }
  return normalizeSession(raw);
}

export function mergeAttempts(local: readonly GreAttempt[], incoming: readonly GreAttempt[]): GreAttempt[] {
  const merged = new Map<string, GreAttempt>();
  for (const item of local) merged.set(item.questionId, item);
  for (const item of incoming) {
    const current = merged.get(item.questionId);
    if (!current) {
      merged.set(item.questionId, item);
      continue;
    }
    const useIncoming = item.tries > current.tries || (item.tries === current.tries && item.lastAt > current.lastAt);
    const primary = useIncoming ? item : current;
    const secondary = useIncoming ? current : item;
    // Star changes are independent of attempts, including removing a star.
    const star = secondary.starred !== undefined &&
      (primary.starred === undefined || (secondary.starredAt ?? 0) > (primary.starredAt ?? 0)) ? secondary : primary;
    const lastDurationMs = primary.lastDurationMs ?? secondary.lastDurationMs;
    if (useIncoming || star.starred !== current.starred || star.starredAt !== current.starredAt || lastDurationMs !== current.lastDurationMs) {
      merged.set(item.questionId, { ...primary, starred: star.starred, starredAt: star.starredAt, lastDurationMs });
    }
  }
  return [...merged.values()];
}

export async function hasGuestGreData() {
  if (typeof indexedDB === 'undefined') return false;
  return transaction(['banks', 'drafts'], 'readonly', async ({ banks, drafts }) => {
    const [bankCount, draftCount] = await Promise.all([
      result(banks.count(scopeRange(undefined))),
      result(drafts.count(scopeRange(undefined))),
    ]);
    return bankCount > 0 || draftCount > 0;
  });
}

export async function migrateGuestGreData(accountId: string) {
  if (typeof indexedDB === 'undefined') return { banks: 0, drafts: 0 };
  return transaction(STORES, 'readwrite', async (stores) => {
    const [guestBanks, guestAssets, guestDrafts, guestDocs, guestSessions, guestAttempts] = await Promise.all([
      cursorAll<GreBank>(stores.banks, scopeRange(undefined)),
      cursorAll<Blob>(stores.assets, scopeRange(undefined)),
      cursorAll<GreDraft>(stores.drafts, scopeRange(undefined)),
      cursorAll<Blob>(stores.documents, scopeRange(undefined)),
      cursorAll<GreSession>(stores.sessions, scopeRange(undefined)),
      cursorAll<GreAttempt>(stores.attempts, scopeRange(undefined)),
    ]);
    const existingBankIds = new Set((await result<GreBank[]>(stores.banks.getAll(scopeRange(accountId)))).map((bank) => bank.bank_id));
    const existingDraftIds = new Set((await result<GreDraft[]>(stores.drafts.getAll(scopeRange(accountId)))).map((draft) => draft.id));
    let copiedBanks = 0;
    let copiedDrafts = 0;
    const copiedBankIds = new Set<string>();
    for (const [k, bank] of guestBanks) {
      const bankId = String(k[1]);
      if (existingBankIds.has(bankId)) continue;
      stores.banks.put(bank, scopeKey(accountId, bankId));
      copiedBankIds.add(bankId);
      copiedBanks += 1;
    }
    for (const [k, blob] of guestAssets) {
      const bankId = String(k[1]);
      const assetId = String(k[2]);
      if (copiedBankIds.has(bankId)) stores.assets.put(blob, scopeKey(accountId, bankId, assetId));
    }
    for (const [k, session] of guestSessions) {
      const bankId = String(k[1]);
      if (copiedBankIds.has(bankId)) stores.sessions.put(session, scopeKey(accountId, bankId));
    }
    for (const [k, attempt] of guestAttempts) {
      const bankId = String(k[1]);
      const questionId = String(k[2]);
      if (copiedBankIds.has(bankId)) stores.attempts.put(attempt, scopeKey(accountId, bankId, questionId));
    }
    const copiedDraftIds = new Set<string>();
    for (const [k, draft] of guestDrafts) {
      const draftId = String(k[1]);
      if (existingDraftIds.has(draftId)) continue;
      stores.drafts.put(draft, scopeKey(accountId, draftId));
      copiedDraftIds.add(draftId);
      copiedDrafts += 1;
    }
    for (const [k, blob] of guestDocs) {
      const draftId = String(k[1]);
      const docId = String(k[2]);
      if (copiedDraftIds.has(draftId)) stores.documents.put(blob, scopeKey(accountId, draftId, docId));
    }
    return { banks: copiedBanks, drafts: copiedDrafts };
  });
}

export type GreStorage = ReturnType<typeof greStorage>;

export async function bankStats(store: GreStorage, banks: readonly GreBank[]) {
  return Promise.all(banks.map(async (bank) => {
    const [attempts, session] = await Promise.all([store.attempts(bank.bank_id), store.session(bank.bank_id)]);
    const available = new Set(bank.questions.map((question) => question.id));
    let practiced = 0;
    let wrong = 0;
    for (const item of attempts) {
      if (!available.has(item.questionId) || !item.tries) continue;
      practiced++;
      if (!item.lastCorrect) wrong++;
    }
    const active = !!session && !session.completed && session.index < session.queue.length;
    return { bank, practiced, wrong, active };
  }));
}

export function greStorage(accountId?: string) {
  const key = (...parts: IDBValidKey[]) => scopeKey(accountId, ...parts);
  const range = (...parts: string[]) => scopeRange(accountId, ...parts);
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
    renameBank: (id: string, title: string) => transaction(['banks'], 'readwrite', async ({ banks }) => {
      const trimmed = title.trim();
      if (!trimmed || trimmed.length > 200) throw new Error('题库名称需为 1–200 个字符。');
      const current = await result<GreBank | undefined>(banks.get(key(id)));
      if (!current) throw new Error('题库不存在。');
      const updated = { ...current, title: trimmed };
      banks.put(updated, key(id));
      return updated;
    }),
    clearBankHistory: (id: string) => transaction(['sessions', 'attempts'], 'readwrite', ({ sessions, attempts }) => {
      sessions.delete(key(id));
      attempts.delete(range(id));
    }),
    bank: (id: string) => read('banks', id),
    asset: (bank: string, id: string) => read('assets', bank, id),
    assetsForBank: (bank: string) => transaction(['assets'], 'readonly', async ({ assets }) => {
      const entries = await cursorAll<Blob>(assets, range(bank));
      return new Map(entries.map(([k, blob]) => [String(k.at(-1)), blob]));
    }),
    draft: (id: string) => read('drafts', id),
    listDrafts: () => list('drafts'),
    deleteDraft: (id: string) => transaction(['drafts', 'documents'], 'readwrite', ({ drafts, documents }) => {
      drafts.delete(key(id));
      documents.delete(range(id));
    }),
    sourcePdf: (draft: string, id: string) => read('documents', draft, id),
    saveDraft: (draft: GreDraft) => put('drafts', draft, draft.id),
    createDraft: (draft: GreDraft, files: ReadonlyMap<string, Blob>) => transaction(['drafts', 'documents'], 'readwrite', ({ drafts, documents }) => {
      drafts.add(draft, key(draft.id));
      for (const [id, file] of files) documents.put(file, key(draft.id, id));
    }),
    importBank: (bank: GreBank, blobs: ReadonlyMap<string, Blob>, expected?: GreBank) => transaction(['banks', 'assets', 'sessions'], 'readwrite', async ({ banks, assets, sessions }) => {
      const current = await result<GreBank | undefined>(banks.get(key(bank.bank_id)));
      // An import without an existing bank is a create, never a blind replacement.
      if (JSON.stringify(current) !== JSON.stringify(expected)) throw new Error('题库刚被另一个窗口修改，请重新导入。');
      assets.delete(range(bank.bank_id));
      for (const [id, blob] of blobs) assets.put(blob, key(bank.bank_id, id));
      banks.put(bank, key(bank.bank_id));
      if (current && JSON.stringify(current.questions) !== JSON.stringify(bank.questions)) sessions.delete(key(bank.bank_id));
    }),
    attempts: (bank: string) => list('attempts', bank),
    session: (bank: string) => read('sessions', bank),
    toggleStar: (bank: string, questionId: string) => transaction(['attempts'], 'readwrite', async ({ attempts }) => {
      const previous = await result<GreAttempt | undefined>(attempts.get(key(bank, questionId)));
      const next: GreAttempt = {
        ...(previous ?? { questionId, tries: 0, wrong: 0, lastCorrect: true, lastSelection: [], lastAt: new Date().toISOString() }),
        starred: !previous?.starred,
        starredAt: Date.now(),
      };
      attempts.put(next, key(bank, questionId));
      return next;
    }),
    mergeBankProgress: (bank: string, incomingSession: GreSession | null, incomingAttempts: readonly GreAttempt[]) =>
      transaction(['sessions', 'attempts'], 'readwrite', async ({ sessions, attempts }) => {
        const localAttempts = await result<GreAttempt[]>(attempts.getAll(range(bank)));
        const mergedAttempts = mergeAttempts(localAttempts, incomingAttempts);
        // mergeAttempts keeps unchanged local entries in order, appending new IDs.
        mergedAttempts.forEach((item, index) => {
          if (item !== localAttempts[index]) attempts.put(item, key(bank, item.questionId));
        });
        const localSession = await result<GreSession | undefined>(sessions.get(key(bank)));
        let chosenSession = localSession ?? null;
        if (incomingSession) {
          if (!localSession) {
            chosenSession = incomingSession;
          } else {
            const newer = (incomingSession.updatedAt ?? 0) - (localSession.updatedAt ?? 0);
            const score = (session: GreSession) => Object.keys(normalizeSession(session).answers ?? {}).length;
            if (newer > 0 || (newer === 0 && score(incomingSession) > score(localSession))) {
              chosenSession = incomingSession;
            }
          }
          if (chosenSession === incomingSession) sessions.put(incomingSession, key(bank));
        }
        return { session: chosenSession, attempts: mergedAttempts };
      }),
    newSession: (bank: string, session: GreSession, expected?: GreSession) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const latest = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (latest?.id !== expected?.id || latest?.index !== expected?.index ||
          latest?.feedback?.questionId !== expected?.feedback?.questionId || latest?.updatedAt !== expected?.updatedAt) {
        throw new Error('练习已在另一个窗口更新，请刷新。');
      }
      const normalized = normalizeSession({ ...session, updatedAt: Date.now() });
      sessions.put(normalized, key(bank));
      return normalized;
    }),
    saveTiming: (bank: string, session: GreSession, elapsedMs: number) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const current = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (!current || current.completed || current.id !== session.id || current.index !== session.index ||
          Object.hasOwn(current.answers ?? {}, current.queue[current.index]) || (current.elapsedMs ?? 0) >= elapsedMs) return;
      sessions.put({ ...current, elapsedMs, pendingTimes: session.pendingTimes, updatedAt: Date.now() }, key(bank));
    }),
    saveSelection: (bank: string, session: GreSession, selection: string[]) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (!raw || raw.completed || raw.id !== session.id || raw.index !== session.index) return;
      const current = normalizeSession(raw);
      const questionId = current.queue[current.index];
      if (!questionId || current.answers?.[questionId]) return;
      const selections = { ...(current.selections ?? {}), [questionId]: selection };
      sessions.put({ ...current, selection, selections, updatedAt: Date.now() }, key(bank));
    }),
    jumpTo: (bank: string, session: GreSession, nextIndex: number, elapsedMs?: number) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
      const current = activeSession(raw, session);
      const bounded = Math.max(0, Math.min(nextIndex, current.queue.length - 1));
      const targetId = current.queue[bounded];
      const feedback = current.answers?.[targetId] ?? null;
      const selection = feedback?.submitted ?? current.selections?.[targetId] ?? [];
      const next: GreSession = {
        ...current,
        index: bounded,
        selection,
        feedback,
        completed: false,
        elapsedMs: elapsedMs ?? current.elapsedMs,
        pendingTimes: session.pendingTimes ?? current.pendingTimes,
        updatedAt: Date.now(),
      };
      sessions.put(next, key(bank));
      return next;
    }),
    submit: (bank: string, session: GreSession, feedback: GreFeedback, elapsedMs?: number) => transaction(['sessions', 'attempts'], 'readwrite', async ({ sessions, attempts }) => {
      const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
      const current = activeSession(raw, session);
      const questionId = current.queue[current.index];
      if (questionId !== feedback.questionId) throw new Error('当前练习题已变更，请刷新。');
      if (current.answers?.[questionId]) return { session: current, recorded: false };
      const previous = await result<GreAttempt | undefined>(attempts.get(key(bank, questionId)));
      attempts.put({
        questionId,
        tries: (previous?.tries ?? 0) + 1,
        wrong: (previous?.wrong ?? 0) + Number(!feedback.correct),
        lastCorrect: feedback.correct,
        lastSelection: feedback.submitted,
        lastAt: new Date().toISOString(),
        starred: previous?.starred,
        starredAt: previous?.starredAt,
        lastDurationMs: feedback.durationMs,
      }, key(bank, questionId));
      const pendingTimes = { ...(session.pendingTimes ?? current.pendingTimes) };
      delete pendingTimes[questionId];
      const answers = { ...current.answers, [questionId]: feedback };
      const records = current.queue.filter((id) => Object.hasOwn(answers, id)).map((id) => answers[id]);
      const results = records.map((item) => item.correct);
      const selections = { ...(current.selections ?? {}), [questionId]: feedback.submitted };
      const next: GreSession = {
        ...current,
        feedback,
        selection: feedback.submitted,
        selections,
        answers,
        records,
        results,
        elapsedMs: elapsedMs ?? current.elapsedMs,
        pendingTimes,
        updatedAt: Date.now(),
      };
      sessions.put(next, key(bank));
      return { session: next, recorded: true };
    }),
    finishSession: (bank: string, session: GreSession, elapsedMs?: number) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
      const current = activeSession(raw, session);
      const next: GreSession = {
        ...current,
        completed: true,
        elapsedMs: elapsedMs ?? current.elapsedMs,
        pendingTimes: session.pendingTimes ?? current.pendingTimes,
        updatedAt: Date.now(),
      };
      sessions.put(next, key(bank));
      return next;
    }),
  };
}
