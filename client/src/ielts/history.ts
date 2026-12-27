import type { Prompt } from './speaking.ts';

export interface Attempt {
  id: string;
  owner: string;
  prompt: Prompt;
  at: number;
  seconds: number;
  note: string;
  bytes: number;
}

// Keep audio out of the history index and the account snapshot. Load it only for playback or export.
async function run<T>(mode: IDBTransactionMode, action: (tx: IDBTransaction) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('lexistep-speaking', 1);
    open.onupgradeneeded = () => {
      const attempts = open.result.createObjectStore('attempts', { keyPath: ['owner', 'id'] });
      attempts.createIndex('owner', 'owner');
      open.result.createObjectStore('audio');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(['attempts', 'audio'], mode);
      tx.onabort = () => reject(tx.error);
      const request = action(tx);
      tx.oncomplete = () => resolve(request.result);
    });
  } finally {
    db.close();
  }
}

export async function loadAttempts(owner: string): Promise<Attempt[]> {
  const rows = await run('readonly', tx => tx.objectStore('attempts').index('owner').getAll(owner));
  return rows.sort((a, b) => b.at - a.at);
}

export function saveAttempt(item: Attempt, audio?: Blob) {
  return run('readwrite', tx => {
    if (audio) tx.objectStore('audio').add(audio, [item.owner, item.id]);
    return tx.objectStore('attempts').add(item);
  });
}

export function updateNote(item: Attempt, note: string) {
  return run('readwrite', tx => {
    const table = tx.objectStore('attempts');
    const request = table.get([item.owner, item.id]);
    request.onsuccess = () => {
      if (request.result) table.put({ ...request.result, note });
      else tx.abort();
    };
    return request;
  });
}

export function loadAudio(item: Attempt): Promise<Blob | undefined> {
  return run('readonly', tx => tx.objectStore('audio').get([item.owner, item.id]));
}

export function deleteAttempt(item: Attempt) {
  return run('readwrite', tx => {
    const key = [item.owner, item.id];
    tx.objectStore('audio').delete(key);
    return tx.objectStore('attempts').delete(key);
  });
}
