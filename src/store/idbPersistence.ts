const DB_NAME = 'archboard_db';
const STORE_NAME = 'workspace';
const GRAPH_KEY = 'current_project_v5';

export type PersistErrorKind = 'quota' | 'unavailable' | 'write_failed';

export interface PersistErrorEvent {
  kind: PersistErrorKind;
  message: string;
}

type PersistErrorListener = (event: PersistErrorEvent) => void;

const errorListeners = new Set<PersistErrorListener>();
let dbPromise: Promise<IDBDatabase> | null = null;
let lastErrorAt = 0;

export function subscribePersistError(listener: PersistErrorListener): () => void {
  errorListeners.add(listener);
  return () => {
    errorListeners.delete(listener);
  };
}

function notifyPersistError(err: unknown): void {
  const now = Date.now();
  // Throttle repeated write errors to avoid toast storms during drags
  if (now - lastErrorAt < 8000) return;
  lastErrorAt = now;

  let kind: PersistErrorKind = 'write_failed';
  let message = '浏览器本地自动保存失败，请及时使用「保存 ⌘S」导出工程文件。';

  if (err instanceof DOMException) {
    if (err.name === 'QuotaExceededError') {
      kind = 'quota';
      message = '浏览器本地存储空间已满，改动未能自动保存，请导出 .arch.json 文件备份。';
    } else if (err.name === 'SecurityError' || err.name === 'InvalidStateError') {
      kind = 'unavailable';
      message = '当前浏览器模式限制了本地存储，请及时手动导出工程文件。';
    }
  }

  for (const listener of errorListeners) {
    try {
      listener({kind, message});
    } catch {
      // Never let a listener failure crash persistence
    }
  }
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onerror = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error('Failed to open IndexedDB'));
    };
  });
  return dbPromise;
}

export async function loadGraphFromIdb<T>(): Promise<T | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return null;
  }
  try {
    const db = await openDb();
    const val = await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(GRAPH_KEY);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
    return val ?? null;
  } catch {
    return null;
  }
}

export async function clearGraphFromIdb(): Promise<void> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return;
  }
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(GRAPH_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Best-effort cleanup
  }
}

let writeTimer: number | null = null;
let latestPayload: unknown = null;

export function saveGraphToIdbDebounced(payload: unknown, delayMs = 240): void {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') return;
  latestPayload = payload;
  if (writeTimer !== null) {
    window.clearTimeout(writeTimer);
  }
  writeTimer = window.setTimeout(async () => {
    writeTimer = null;
    const dataToWrite = latestPayload;
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(dataToWrite, GRAPH_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      });
    } catch (err) {
      notifyPersistError(err);
    }
  }, delayMs);
}
