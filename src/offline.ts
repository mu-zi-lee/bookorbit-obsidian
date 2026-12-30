import type { SyncQueueEntry } from "./types";

const DB_NAME = "bookorbit-obsidian";
const DB_VERSION = 1;
const STORE = "queue";
const SNAPSHOT_STORE = "snapshots";
const CACHE_STORE = "epub-cache";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(CACHE_STORE)) db.createObjectStore(CACHE_STORE, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB 打开失败"));
  });
}

export class OfflineStore {
  async putQueue(entry: SyncQueueEntry): Promise<void> {
    const db = await openDb();
    await this.transaction(db, STORE, "readwrite", (store) => {
      store.put(entry);
    });
  }

  async listQueue(): Promise<SyncQueueEntry[]> {
    const db = await openDb();
    return this.request<SyncQueueEntry[]>(db.transaction(STORE, "readonly").objectStore(STORE).getAll());
  }

  async removeQueue(id: string): Promise<void> {
    const db = await openDb();
    await this.transaction(db, STORE, "readwrite", (store) => {
      store.delete(id);
    });
  }

  async updateQueue(entry: SyncQueueEntry): Promise<void> {
    await this.putQueue(entry);
  }

  async putSnapshot(key: string, value: unknown): Promise<void> {
    const db = await openDb();
    await this.transaction(db, SNAPSHOT_STORE, "readwrite", (store) => {
      store.put({ key, value });
    });
  }

  async getSnapshot<T>(key: string): Promise<T | null> {
    const db = await openDb();
    const result = await this.request<{ key: string; value: T } | undefined>(
      db.transaction(SNAPSHOT_STORE, "readonly").objectStore(SNAPSHOT_STORE).get(key),
    );
    return result?.value ?? null;
  }

  async clear(): Promise<void> {
    const db = await openDb();
    await Promise.all([
      this.transaction(db, STORE, "readwrite", (store) => {
        store.clear();
      }),
      this.transaction(db, SNAPSHOT_STORE, "readwrite", (store) => {
        store.clear();
      }),
      this.transaction(db, CACHE_STORE, "readwrite", (store) => {
        store.clear();
      }),
    ]);
  }

  async putEpub(key: string, blob: Blob): Promise<void> {
    const db = await openDb();
    await this.transaction(db, CACHE_STORE, "readwrite", (store) => {
      store.put({ key, blob, size: blob.size, lastUsedAt: Date.now() });
    });
  }

  async getEpub(key: string): Promise<Blob | null> {
    const db = await openDb();
    const result = await this.request<{ key: string; blob: Blob } | undefined>(
      db.transaction(CACHE_STORE, "readonly").objectStore(CACHE_STORE).get(key),
    );
    if (!result?.blob) return null;
    void this.transaction(db, CACHE_STORE, "readwrite", (store) => {
      store.put({ ...result, lastUsedAt: Date.now() });
    });
    return result.blob;
  }

  async trimEpubCache(limitBytes: number): Promise<void> {
    const db = await openDb();
    const entries = await this.request<Array<{ key: string; size: number; lastUsedAt: number }>>(
      db.transaction(CACHE_STORE, "readonly").objectStore(CACHE_STORE).getAll(),
    );
    let total = entries.reduce((sum, entry) => sum + Number(entry.size || 0), 0);
    if (total <= limitBytes) return;
    entries.sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    await this.transaction(db, CACHE_STORE, "readwrite", (store) => {
      for (const entry of entries) {
        if (total <= limitBytes) break;
        store.delete(entry.key);
        total -= Number(entry.size || 0);
      }
    });
  }

  private request<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB 请求失败"));
    });
  }

  private transaction(
    db: IDBDatabase,
    storeName: string,
    mode: IDBTransactionMode,
    operation: (store: IDBObjectStore) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      operation(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB 事务失败"));
    });
  }
}

export function queueId(kind: SyncQueueEntry["kind"], bookId: number | undefined, annotationId: number | undefined, suffix: string): string {
  return [kind, bookId ?? "", annotationId ?? "", suffix].join(":");
}
