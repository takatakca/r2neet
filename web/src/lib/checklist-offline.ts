import type { ChecklistTask } from './api.js';

type Task = Pick<ChecklistTask, 'id' | 'bookingId' | 'version'>;
type Role = 'admin' | 'crew';

export interface PendingEdit {
  editId: string;
  version: number;
  completed: boolean;
}

// Derive a lookup key. Never copy a task, account identifier or session into storage.
async function lookupKey(account: string, role: Role, task: Task) {
  if (![account, task.bookingId, task.id].every(value => typeof value === 'string' && value.trim()) ||
      (role !== 'admin' && role !== 'crew')) throw new Error('Missing checklist scope');
  const input = JSON.stringify([account, role, task.bookingId, task.id]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('r2n-pending-tasks', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('edits');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function decode(value: unknown): PendingEdit | undefined {
  if (value === undefined) return undefined;
  const edit = value as PendingEdit;
  if (!edit || typeof edit.editId !== 'string' || !edit.editId ||
      !Number.isSafeInteger(edit.version) || edit.version < 0 ||
      typeof edit.completed !== 'boolean') throw new Error('Invalid pending edit');
  return { editId: edit.editId, version: edit.version, completed: edit.completed };
}

// One transaction covers the read and conditional write across browser tabs.
// A successful request alone does not guarantee that the transaction committed.
async function access<T>(key: string, mode: IDBTransactionMode,
  apply: (current: PendingEdit | undefined, store: IDBObjectStore) => T): Promise<T> {
  const db = await openStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('edits', mode);
      const store = tx.objectStore('edits');
      const read = store.get(key);
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage aborted'));
      read.onsuccess = () => {
        try {
          result = apply(decode(read.result), store);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
    });
  } finally {
    db.close();
  }
}

export async function loadPending(account: string, role: Role, task: Task) {
  return access(await lookupKey(account, role, task), 'readonly', current => current);
}

// An existing edit must be explicitly identified to replace it. Keep the original
// server version even if the caller has since fetched a newer task.
export async function savePending(account: string, role: Role, task: Task,
  completed: boolean, previousId?: string) {
  if (typeof completed !== 'boolean' || !Number.isSafeInteger(task.version) || task.version < 0) {
    throw new Error('Invalid checklist edit');
  }
  const version = task.version;
  const key = await lookupKey(account, role, task);
  return access(key, 'readwrite', (current, store) => {
    if (current?.editId !== previousId) throw new Error('Pending edit changed');
    const edit = { editId: crypto.randomUUID(), version: current?.version ?? version, completed };
    store.put(edit, key);
    return edit;
  });
}

// Call only after a confirmed save or explicit discard. A late acknowledgement
// cannot erase another tab's newer intent. Conflicts and network errors stay pending.
export async function removePending(account: string, role: Role, task: Task, editId: string) {
  const key = await lookupKey(account, role, task);
  return access(key, 'readwrite', (current, store) => {
    if (!current || current.editId !== editId) return false;
    store.delete(key);
    return true;
  });
}

// A refreshed task may have a different version. Recover only the original
// observation for explicit syncChecklistTask calls, never a silent rebase.
export async function recoverPending(account: string, role: Role, task: Task) {
  const edit = await loadPending(account, role, task);
  if (!edit) return undefined;
  return {
    editId: edit.editId,
    observed: { id: task.id, bookingId: task.bookingId, version: edit.version },
    completed: edit.completed,
  };
}
