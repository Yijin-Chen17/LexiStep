import type { GreBank } from '../../../shared/gre-bank.ts';
import { readBundle, writeBundle } from './bundle.ts';
import { mergeAttempts, normalizeSession, type GreStorage } from './storage.ts';
import type { GreAttempt, GreSession } from './types.ts';

interface RemoteSyncResponse {
  banks: { bank_id: string; title: string; updated_at: number }[];
  progress: { bank_id: string; session: GreSession | null; attempts: GreAttempt[]; updated_at: number }[];
}

const syncLocks = new Map<string, Promise<void>>();

function deletedKey(accountId: string) {
  return `lexistep.gre.deleted.${accountId}`;
}

function readPendingDeletes(accountId: string): string[] {
  try {
    const raw = localStorage.getItem(deletedKey(accountId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function writePendingDeletes(accountId: string, ids: string[]) {
  try {
    if (ids.length) localStorage.setItem(deletedKey(accountId), JSON.stringify([...new Set(ids)]));
    else localStorage.removeItem(deletedKey(accountId));
  } catch {
    // Ignore storage quota issues for delete tombstones.
  }
}

export async function pushGreBank(accountId: string | undefined, store: GreStorage, bank: GreBank) {
  if (!accountId) return;
  const pending = readPendingDeletes(accountId).filter((id) => id !== bank.bank_id);
  writePendingDeletes(accountId, pending);
  const assets = await store.assetsForBank(bank.bank_id);
  const zip = await writeBundle(bank, assets);
  const response = await fetch(`/api/gre/bank?id=${encodeURIComponent(bank.bank_id)}&accountId=${encodeURIComponent(accountId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/zip' },
    body: zip,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.error === 'string' ? data.error : '题库云端同步失败。');
  }
}

export async function pushGreDeleteBank(accountId: string | undefined, bankId: string) {
  if (!accountId) return;
  try {
    const response = await fetch('/api/gre/delete-bank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, bankId }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error();
    writePendingDeletes(accountId, readPendingDeletes(accountId).filter((id) => id !== bankId));
  } catch {
    writePendingDeletes(accountId, [...readPendingDeletes(accountId), bankId]);
  }
}

export async function pushGreProgress(accountId: string | undefined, store: GreStorage, bankId: string) {
  if (!accountId) return;
  const [session, attempts] = await Promise.all([store.session(bankId), store.attempts(bankId)]);
  const response = await fetch('/api/gre/progress', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId, bankId, session: session ?? null, attempts }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.error === 'string' ? data.error : '刷题进度云端同步失败。');
  }
}

export async function syncGreAccount(accountId: string, store: GreStorage) {
  const existing = syncLocks.get(accountId);
  if (existing) return existing;
  const task = (async () => {
    for (const bankId of readPendingDeletes(accountId)) {
      await pushGreDeleteBank(accountId, bankId);
    }
    const pendingDeletes = new Set(readPendingDeletes(accountId));
    const syncResponse = await fetch('/api/gre/sync', { signal: AbortSignal.timeout(15_000) });
    if (!syncResponse.ok) throw new Error('无法读取云端 GRE 数据。');
    const remote = await syncResponse.json() as RemoteSyncResponse;
    const localBanks = await store.listBanks();
    const localById = new Map(localBanks.map((bank) => [bank.bank_id, bank]));
    const remoteBankIds = new Set(remote.banks.map((bank) => bank.bank_id));

    for (const remoteBank of remote.banks) {
      if (pendingDeletes.has(remoteBank.bank_id)) continue;
      const local = localById.get(remoteBank.bank_id);
      if (!local) {
        const res = await fetch(`/api/gre/bank?id=${encodeURIComponent(remoteBank.bank_id)}`, { signal: AbortSignal.timeout(30_000) });
        if (!res.ok) continue;
        const { bank, assets } = await readBundle(await res.blob());
        await store.importBank(bank, assets);
        localById.set(bank.bank_id, bank);
      } else if (local.title !== remoteBank.title) {
        // Keep local title if renamed locally, or upload updated ZIP below.
        await pushGreBank(accountId, store, local);
      }
    }

    for (const localBank of localBanks) {
      if (!remoteBankIds.has(localBank.bank_id)) {
        await pushGreBank(accountId, store, localBank);
      }
    }

    const remoteProgress = new Map(remote.progress.map((item) => [item.bank_id, item]));
    const allBankIds = new Set([...localById.keys(), ...remoteProgress.keys()]);
    for (const bankId of allBankIds) {
      if (pendingDeletes.has(bankId) || !localById.has(bankId)) continue;
      const serverItem = remoteProgress.get(bankId);
      const localAttempts = await store.attempts(bankId);
      const localSession = await store.session(bankId);
      const merged = await store.mergeBankProgress(bankId, serverItem?.session ?? null, serverItem?.attempts ?? []);
      const sameAttempts = JSON.stringify(mergeAttempts(serverItem?.attempts ?? [], [])) === JSON.stringify(merged.attempts);
      const sameSession = JSON.stringify(serverItem?.session ? normalizeSession(serverItem.session) : null) ===
        JSON.stringify(merged.session ? normalizeSession(merged.session) : null);
      if (!sameAttempts || !sameSession || (!serverItem && (localAttempts.length || localSession))) {
        await pushGreProgress(accountId, store, bankId);
      }
    }
  })();
  syncLocks.set(accountId, task);
  try {
    await task;
  } finally {
    syncLocks.delete(accountId);
  }
}
