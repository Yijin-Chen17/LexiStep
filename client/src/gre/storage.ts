import { bankCategory, validateBank, type BankCategory, type GreBank } from '../../../shared/gre-bank.ts';
import type { GreAttempt, GreDraft, GreFeedback, GreSession } from './types.ts';
import { withArchive } from './practice/archive.ts';
import { randomGreId } from './crypto.ts';

interface ProgressReset { token: string; replaceBank: boolean }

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
    request.onblocked = () => reject(new Error('另一个窗口正在使用旧版题库数据库，请刷新后重试。'));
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
  const queued = new Set(session.queue);
  const answers: Record<string, GreFeedback> = Object.assign(Object.create(null), session.answers);
  for (const id of Object.keys(answers)) {
    if (!queued.has(id)) delete answers[id];
  }
  for (const record of Array.isArray(session.records) ? session.records : []) {
    if (record && queued.has(record.questionId) && !answers[record.questionId]) answers[record.questionId] = record;
  }
  if (session.feedback && queued.has(session.feedback.questionId) && !answers[session.feedback.questionId]) {
    answers[session.feedback.questionId] = session.feedback;
  }
  const selections: Record<string, string[]> = Object.assign(Object.create(null), session.selections);
  for (const id of Object.keys(selections)) {
    if (!queued.has(id) || !Array.isArray(selections[id])) delete selections[id];
  }
  const selection = Array.isArray(session.selection) ? session.selection : [];
  const activeId = session.queue[session.index];
  if (activeId && !selections[activeId] && selection.length) {
    selections[activeId] = [...selection];
  }
  const pendingTimes = Object.assign(Object.create(null), session.pendingTimes);
  const notes = Object.assign(Object.create(null), session.notes);
  return { ...session, selection, answers, selections, pendingTimes, notes };
}

function activeSession(raw: GreSession | undefined, expected: GreSession) {
  if (!raw || raw.exam || expected.exam || raw.id !== expected.id || raw.index !== expected.index || !!raw.completed !== !!expected.completed) {
    throw new Error('练习已在另一个窗口更新，请刷新。');
  }
  return normalizeSession(raw);
}

function nextTimestamp(session?: GreSession) {
  return Math.max(Date.now(), (session?.updatedAt ?? 0) + 1);
}

export function sessionWithNote(raw: GreSession | undefined, expected: GreSession, questionId: string, note: string) {
  const current = activeSession(raw, expected);
  if (current.completed || current.queue[current.index] !== questionId) throw new Error('当前练习题已变更，请刷新。');
  if ([...note].length > 2000) throw new Error('每题草稿最多可写 2000 字。');
  const notes = current.notes!;
  if (note) notes[questionId] = note;
  else delete notes[questionId];
  if (new TextEncoder().encode(JSON.stringify(notes)).byteLength > 256 * 1024) {
    throw new Error('本轮草稿已达 256 KiB，请删减部分内容。');
  }
  return { ...current, updatedAt: nextTimestamp(current) };
}

// An exam draft may advance its index or section. Its saved revision, not the
// question currently displayed, identifies which draft the writer read.
export function examUpdate(raw: GreSession | undefined, session: GreSession): GreSession {
  if (!raw?.exam || raw.completed || !session.exam || raw.id !== session.id || raw.updatedAt !== session.updatedAt) {
    throw new Error('考试已交卷或在另一个窗口更新，请刷新。');
  }
  if (raw.queue.length !== session.queue.length || raw.queue.some((id, index) => session.queue[index] !== id)) {
    throw new Error('本场试题已变更，请重新载入考试。');
  }
  return {
    ...session, archive: raw.archive, completed: false, updatedAt: nextTimestamp(raw),
    feedback: null, records: [], answers: Object.create(null), results: [],
  };
}

function recordAttempt(input: GreFeedback, previous: GreAttempt | undefined, time: number) {
  const feedback = { ...input, repeat: (previous?.tries ?? 0) > 0 };
  const attempt: GreAttempt = {
    questionId: feedback.questionId,
    tries: (previous?.tries ?? 0) + 1,
    wrong: (previous?.wrong ?? 0) + Number(!feedback.correct),
    lastCorrect: feedback.correct,
    lastSelection: feedback.submitted,
    lastAt: new Date(time).toISOString(),
    starred: previous?.starred,
    starredAt: previous?.starredAt,
    lastDurationMs: feedback.durationMs,
  };
  return { feedback, attempt };
}

export function examSubmission(raw: GreSession | undefined, session: GreSession, feedback: readonly GreFeedback[],
  previous: ReadonlyMap<string, GreAttempt>) {
  const next = examUpdate(raw, session);
  const queue = new Set(next.queue);
  const answers: Record<string, GreFeedback> = Object.create(null);
  const attempts: GreAttempt[] = [];
  for (const item of feedback) {
    const id = item.questionId;
    if (!queue.has(id) || answers[id]) throw new Error('交卷记录包含重复或不属于本轮的题目。');
    if (!item.submitted.length) continue;
    const result = recordAttempt(item, previous.get(id), next.updatedAt!);
    answers[id] = result.feedback;
    attempts.push(result.attempt);
  }
  const records = next.queue.filter(id => answers[id]).map(id => answers[id]);
  return {
    session: { ...next, completed: true, answers, records, results: records.map(item => item.correct) },
    attempts,
  };
}

export function mergeSessions(local: GreSession | undefined, incoming: GreSession | null) {
  if (!incoming) return local ?? null;
  if (!local) return withArchive(incoming);
  const newer = (incoming.updatedAt ?? 0) - (local.updatedAt ?? 0);
  const score = (session: GreSession) => Object.keys(normalizeSession(session).answers ?? {}).length;
  // A later autosave from another device cannot reopen a submitted exam,
  // even if its report has since moved into the other device's archive.
  const submitted = (draft: GreSession, other: GreSession) => !!draft.exam && !draft.completed &&
    ((other.id === draft.id && other.completed) || (Array.isArray(other.archive) && other.archive.some(item => item?.id === draft.id && item.completed)));
  if (submitted(local, incoming)) return withArchive(incoming, local);
  if (submitted(incoming, local)) return withArchive(local, incoming);
  const preferIncoming = newer > 0 || (newer === 0 && score(incoming) > score(local));
  return preferIncoming ? withArchive(incoming, local) : withArchive(local, incoming);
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
    const active = !!session && !session.completed && (!!session.exam || session.index < session.queue.length);
    return { bank, practiced, wrong, active };
  }));
}

export function greStorage(accountId?: string) {
  const key = (...parts: IDBValidKey[]) => scopeKey(accountId, ...parts);
  // Metadata lives outside both session key ranges, in the same transaction as the reset.
  const categoryKey = (id: string) => ['pending-category', accountId ?? '', id];
  const resetKey = (id: string) => ['progress-reset', accountId ?? '', id];
  const resetFor = (sessions: IDBObjectStore, id: string) =>
    result<ProgressReset | undefined>(sessions.get(resetKey(id)));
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
      sessions.delete(resetKey(id));
      sessions.delete(categoryKey(id));
      attempts.delete(range(id));
    }),
    updateBankInfo: (id: string, title: string, category: BankCategory) => transaction(['banks', 'sessions'], 'readwrite', async ({ banks, sessions }) => {
      const trimmed = title.trim();
      if (!trimmed || trimmed.length > 200) throw new Error('题库名称需为 1–200 个字符。');
      const current = await result<GreBank | undefined>(banks.get(key(id)));
      if (!current) throw new Error('题库不存在。');
      const updated = validateBank({ ...current, title: trimmed, category });
      if (accountId && bankCategory(current.category) !== category) sessions.put(category, categoryKey(id));
      banks.put(updated, key(id));
      return updated;
    }),
    confirmCategory: (bank: GreBank) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const pending = categoryKey(bank.bank_id);
      if (await result(sessions.get(pending)) === bankCategory(bank.category)) sessions.delete(pending);
    }),
    // A pending local edit wins until its ZIP has reached the server. Otherwise
    // accept the other device's category without replacing questions or history.
    syncCategory: (id: string, category: BankCategory) => transaction(['banks', 'sessions'], 'readwrite', async ({ banks, sessions }) => {
      const current = await result<GreBank | undefined>(banks.get(key(id)));
      if (!current || bankCategory(current.category) === category) return;
      if (await result(sessions.get(categoryKey(id)))) return current;
      banks.put(validateBank({ ...current, category }), key(id));
    }),
    clearBankHistory: (id: string) => transaction(['sessions', 'attempts'], 'readwrite', async ({ sessions, attempts }) => {
      if (accountId) {
        const pending = await resetFor(sessions, id);
        sessions.put({ token: randomGreId(), replaceBank: !!pending?.replaceBank }, resetKey(id));
      }
      sessions.delete(key(id));
      attempts.delete(range(id));
    }),
    progressForUpload: (id: string) => transaction(['sessions', 'attempts'], 'readonly', async ({ sessions, attempts }) => {
      const [session, rows, reset] = await Promise.all([
        result<GreSession | undefined>(sessions.get(key(id))),
        result<GreAttempt[]>(attempts.getAll(range(id))),
        resetFor(sessions, id),
      ]);
      return { session, attempts: rows, reset };
    }),
    confirmReset: (id: string, token: string) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      if ((await resetFor(sessions, id))?.token === token) sessions.delete(resetKey(id));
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
      if (accountId && current && bankCategory(current.category) !== bankCategory(bank.category)) {
        sessions.put(bankCategory(bank.category), categoryKey(bank.bank_id));
      }
      const replaced = !!current && JSON.stringify(current.questions) !== JSON.stringify(bank.questions);
      if (replaced) {
        sessions.delete(key(bank.bank_id));
        if (accountId) sessions.put({ token: randomGreId(), replaceBank: true }, resetKey(bank.bank_id));
      }
      return replaced;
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
        const localSession = await result<GreSession | undefined>(sessions.get(key(bank)));
        if (accountId && await resetFor(sessions, bank)) {
          return { session: localSession ?? null, attempts: localAttempts, pendingReset: true };
        }
        const mergedAttempts = mergeAttempts(localAttempts, incomingAttempts);
        // mergeAttempts keeps unchanged local entries in order, appending new IDs.
        mergedAttempts.forEach((item, index) => {
          if (item !== localAttempts[index]) attempts.put(item, key(bank, item.questionId));
        });
        const chosenSession = mergeSessions(localSession, incomingSession);
        if (chosenSession && chosenSession !== localSession) sessions.put(chosenSession, key(bank));
        return { session: chosenSession, attempts: mergedAttempts };
      }),
    newSession: (bank: string, session: GreSession, expected?: GreSession) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const latest = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (latest?.id !== expected?.id || latest?.index !== expected?.index ||
          latest?.feedback?.questionId !== expected?.feedback?.questionId || latest?.updatedAt !== expected?.updatedAt) {
        throw new Error('练习已在另一个窗口更新，请刷新。');
      }
      const normalized = withArchive(normalizeSession({ ...session, updatedAt: nextTimestamp(latest) }), latest);
      sessions.put(normalized, key(bank));
      return normalized;
    }),
    saveNote: (bank: string, session: GreSession, questionId: string, note: string) =>
      transaction(['sessions'], 'readwrite', async ({ sessions }) => {
        const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
        sessions.put(sessionWithNote(raw, session, questionId, note), key(bank));
      }),
    saveExam: (bank: string, session: GreSession) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
      const next = examUpdate(raw, session);
      sessions.put(next, key(bank));
      return next;
    }),
    submitExam: (bank: string, session: GreSession, feedback: GreFeedback[]): Promise<GreSession> =>
      transaction(['sessions', 'attempts'], 'readwrite', async ({ sessions, attempts }) => {
        const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
        const prior = await Promise.all(feedback.map(item =>
          result<GreAttempt | undefined>(attempts.get(key(bank, item.questionId)))));
        const previous = new Map(prior.flatMap(item => item ? [[item.questionId, item] as const] : []));
        const submission = examSubmission(raw, session, feedback, previous);
        for (const item of submission.attempts) attempts.put(item, key(bank, item.questionId));
        sessions.put(submission.session, key(bank));
        return submission.session;
      }),
    saveTiming: (bank: string, session: GreSession, elapsedMs: number) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const current = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (!current || current.exam || session.exam || current.completed || current.id !== session.id || current.index !== session.index ||
          Object.hasOwn(current.answers ?? {}, current.queue[current.index]) || (current.elapsedMs ?? 0) >= elapsedMs) return;
      sessions.put({ ...current, elapsedMs, pendingTimes: session.pendingTimes, updatedAt: nextTimestamp(current) }, key(bank));
    }),
    saveSelection: (bank: string, session: GreSession, selection: string[]) => transaction(['sessions'], 'readwrite', async ({ sessions }) => {
      const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
      if (!raw || raw.exam || session.exam || raw.completed || raw.id !== session.id || raw.index !== session.index) return;
      const current = normalizeSession(raw);
      const questionId = current.queue[current.index];
      if (!questionId || current.answers?.[questionId]) return;
      const selections = { ...(current.selections ?? {}), [questionId]: selection };
      sessions.put({ ...current, selection, selections, updatedAt: nextTimestamp(current) }, key(bank));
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
        updatedAt: nextTimestamp(current),
      };
      sessions.put(next, key(bank));
      return next;
    }),
    submit: (bank: string, session: GreSession, feedback: GreFeedback, elapsedMs?: number) => transaction(['sessions', 'attempts'], 'readwrite', async ({ sessions, attempts }) => {
      const raw = await result<GreSession | undefined>(sessions.get(key(bank)));
      const current = activeSession(raw, session);
      const questionId = current.queue[current.index];
      if (current.completed || questionId !== feedback.questionId) throw new Error('当前练习题已变更，请刷新。');
      if (current.answers?.[questionId]) return { session: current, recorded: false };
      const previous = await result<GreAttempt | undefined>(attempts.get(key(bank, questionId)));
      const updatedAt = nextTimestamp(current);
      const recorded = recordAttempt(feedback, previous, updatedAt);
      feedback = recorded.feedback;
      attempts.put(recorded.attempt, key(bank, questionId));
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
        updatedAt,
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
        updatedAt: nextTimestamp(current),
      };
      sessions.put(next, key(bank));
      return next;
    }),
  };
}
