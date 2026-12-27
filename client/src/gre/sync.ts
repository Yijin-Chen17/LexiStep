import { bankCategory, type BankCategory, type GreBank } from '../../../shared/gre-bank.ts';
import { readBundle, writeBundle } from './bundle.ts';
import { normalizeSession, type GreStorage } from './storage.ts';
import type { GreAttempt, GreSession } from './types.ts';

interface RemoteSyncResponse {
  banks: { bank_id: string; title: string; category?: BankCategory; updated_at: number }[];
  progress: { bank_id: string; session: GreSession | null; attempts: GreAttempt[]; updated_at: number }[];
}

const syncLocks = new Map<string, { task: Promise<void>; deleted: Set<string>; cleared: Set<string>; uploaded: Set<string> }>();
interface BankWrite {
  pendingProgress: boolean;
  task: Promise<void>;
}
const writes = new Map<string, BankWrite>();

// Preserve write order for one bank. Consecutive progress saves can share a
// pending read, but an upload already in flight needs a fresh snapshot after it.
function queueWrite(accountId: string, bankId: string, kind: 'bank' | 'delete' | 'progress', operation: () => Promise<void>) {
  const key = JSON.stringify([accountId, bankId]);
  const previous = writes.get(key);
  if (kind === 'progress' && previous?.pendingProgress) return previous.task;
  const entry: BankWrite = {
    pendingProgress: kind === 'progress',
    task: (previous?.task ?? Promise.resolve()).catch(() => {}).then(() => {
      entry.pendingProgress = false;
      return operation();
    }).finally(() => {
      if (writes.get(key) === entry) writes.delete(key);
    }),
  };
  writes.set(key, entry);
  return entry.task;
}

function bankPath(accountId: string, bankId: string) {
  return `bank?id=${encodeURIComponent(bankId)}&accountId=${encodeURIComponent(accountId)}`;
}

async function requestGre(path: string, fallback: string, options: RequestInit) {
  const response = await fetch(`/api/gre/${path}`, options);
  if (response.ok) return response;
  const data = await response.json().catch(() => null);
  throw new Error(typeof data?.error === 'string' ? data.error : fallback);
}

function deletedKey(accountId: string) {
  return `lexistep.gre.deleted.${accountId}`;
}

const unsavedDeletes = new Map<string, string[]>();

function readPendingDeletes(accountId: string): string[] {
  const unsaved = unsavedDeletes.get(accountId);
  if (unsaved) return unsaved;
  try {
    const raw = localStorage.getItem(deletedKey(accountId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function writePendingDeletes(accountId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  try {
    if (unique.length) localStorage.setItem(deletedKey(accountId), JSON.stringify(unique));
    else localStorage.removeItem(deletedKey(accountId));
    unsavedDeletes.delete(accountId);
  } catch {
    // Keep retrying within this page even if browser storage is unavailable.
    unsavedDeletes.set(accountId, unique);
  }
}

export async function pushGreBank(accountId: string | undefined, store: GreStorage, bank: GreBank) {
  if (!accountId) return;
  const pending = readPendingDeletes(accountId);
  if (pending.includes(bank.bank_id)) writePendingDeletes(accountId, pending.filter((id) => id !== bank.bank_id));
  return queueWrite(accountId, bank.bank_id, 'bank', () => uploadBank(accountId, store, bank));
}

async function uploadBank(accountId: string, store: GreStorage, bank: GreBank) {
  const assets = await store.assetsForBank(bank.bank_id);
  const zip = await writeBundle(bank, assets);
  await requestGre(bankPath(accountId, bank.bank_id), '题库云端同步失败。', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/zip' },
    body: zip,
    signal: AbortSignal.timeout(30_000),
  });
  syncLocks.get(accountId)?.uploaded.add(bank.bank_id);
  await store.confirmCategory(bank);
}

export async function pushGreDeleteBank(accountId: string | undefined, bankId: string) {
  if (!accountId) return;
  // A list or download already in flight can still contain the deleted bank.
  // Remember it for that sync even after the server acknowledges the deletion.
  syncLocks.get(accountId)?.deleted.add(bankId);
  writePendingDeletes(accountId, [...readPendingDeletes(accountId), bankId]);
  return queueWrite(accountId, bankId, 'delete', async () => {
    try {
      await requestGre('delete-bank', '删除云端题库失败。', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, bankId }),
        signal: AbortSignal.timeout(15_000),
      });
      writePendingDeletes(accountId, readPendingDeletes(accountId).filter((id) => id !== bankId));
    } catch {
      // Leave the saved deletion for the next sync, including after a reload.
    }
  });
}

export async function pushGreProgress(accountId: string | undefined, store: GreStorage, bankId: string) {
  if (!accountId) return;
  return queueWrite(accountId, bankId, 'progress', async () => {
    const { session, attempts, reset } = await store.progressForUpload(bankId);
    if (reset?.replaceBank) {
      const bank = await store.bank(bankId);
      if (!bank) return;
      await uploadBank(accountId, store, bank);
    }
    await requestGre('progress', '刷题进度云端同步失败。', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, bankId, session: session ?? null, attempts }),
      signal: AbortSignal.timeout(15_000),
    });
    if (reset) {
      // A concurrent sync may still be holding the snapshot from before the reset.
      syncLocks.get(accountId)?.cleared.add(bankId);
      await store.confirmReset(bankId, reset.token);
    }
  });
}

export async function syncGreAccount(accountId: string, store: GreStorage) {
  const existing = syncLocks.get(accountId);
  if (existing) return existing.task;
  const deleted = new Set(readPendingDeletes(accountId));
  const cleared = new Set<string>();
  const uploaded = new Set<string>();
  const task = (async () => {
    for (const bankId of [...deleted]) {
      await pushGreDeleteBank(accountId, bankId);
    }
    const syncResponse = await requestGre(`sync?accountId=${encodeURIComponent(accountId)}`, '无法读取云端刷题数据。', {
      signal: AbortSignal.timeout(15_000),
    });
    const remote = await syncResponse.json() as RemoteSyncResponse;
    const localBanks = await store.listBanks();
    const localById = new Map(localBanks.map((bank) => [bank.bank_id, bank]));
    const remoteBankIds = new Set(remote.banks.map((bank) => bank.bank_id));

    for (const remoteBank of remote.banks) {
      if (deleted.has(remoteBank.bank_id)) continue;
      const local = localById.get(remoteBank.bank_id);
      if (!local) {
        const res = await requestGre(bankPath(accountId, remoteBank.bank_id), '无法下载云端题库。', {
          signal: AbortSignal.timeout(30_000),
        });
        const { bank, assets } = await readBundle(await res.blob());
        if (bank.bank_id !== remoteBank.bank_id) throw new Error('下载的题包编号与云端记录不符。');
        if (deleted.has(bank.bank_id)) continue;
        await store.importBank(bank, assets);
        localById.set(bank.bank_id, bank);
      } else if (uploaded.has(local.bank_id)) {
        continue;
      } else if (remoteBank.category && bankCategory(local.category) !== remoteBank.category) {
        const pending = await store.syncCategory(local.bank_id, remoteBank.category);
        if (pending && !deleted.has(local.bank_id)) await pushGreBank(accountId, store, pending);
      } else if (local.title !== remoteBank.title) {
        // Keep local title if renamed locally, or upload updated ZIP below.
        await pushGreBank(accountId, store, local);
      }
    }

    for (const localBank of localBanks) {
      if (!deleted.has(localBank.bank_id) && !remoteBankIds.has(localBank.bank_id)) {
        await pushGreBank(accountId, store, localBank);
      }
    }

    const remoteProgress = new Map(remote.progress.map((item) => [item.bank_id, item]));
    for (const bankId of localById.keys()) {
      if (deleted.has(bankId) || cleared.has(bankId)) continue;
      const serverItem = remoteProgress.get(bankId);
      const merged = await store.mergeBankProgress(bankId, serverItem?.session ?? null, serverItem?.attempts ?? []);
      if (deleted.has(bankId) || cleared.has(bankId)) continue;
      if (merged.pendingReset) {
        await pushGreProgress(accountId, store, bankId);
        continue;
      }
      const remoteAttempts = new Map(serverItem?.attempts.map((item) => [item.questionId, item]));
      const sameAttempts = remoteAttempts.size === merged.attempts.length &&
        merged.attempts.every((item) => JSON.stringify(remoteAttempts.get(item.questionId)) === JSON.stringify(item));
      const sameSession = JSON.stringify(serverItem?.session ? normalizeSession(serverItem.session) : null) ===
        JSON.stringify(merged.session ? normalizeSession(merged.session) : null);
      if (!sameAttempts || !sameSession) {
        await pushGreProgress(accountId, store, bankId);
      }
    }
    if (readPendingDeletes(accountId).length) throw new Error('部分题库尚未从云端删除，请稍后重新同步。');
  })();
  syncLocks.set(accountId, { task, deleted, cleared, uploaded });
  try {
    await task;
  } finally {
    syncLocks.delete(accountId);
  }
}
