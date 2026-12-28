// Pure-browser persistent storage using localStorage (metadata) + IndexedDB (binary files/artifacts).

const META_KEY = 'ipa2apk_offline_studio_v1';
const DB_NAME = 'ipa2apk_offline_blobs';
const STORE_NAME = 'files';

function openBlobDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

export async function idbPutBytes(key: string, bytes: Uint8Array): Promise<void> {
  const db = await openBlobDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(bytes.slice().buffer, key);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('IndexedDB write failed'));
    };
  });
}

export async function idbGetBytes(key: string): Promise<Uint8Array | null> {
  const db = await openBlobDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => {
      db.close();
      const val = req.result;
      if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
      else if (val instanceof Uint8Array) resolve(val);
      else resolve(null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('IndexedDB read failed'));
    };
  });
}

export async function idbDeletePrefix(prefix: string): Promise<void> {
  const db = await openBlobDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.openKeyCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        if (String(cursor.key).startsWith(prefix)) {
          store.delete(cursor.key);
        }
        cursor.continue();
      }
    };
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('IndexedDB delete failed'));
    };
  });
}

export function loadOfflineJson<T>(fallback: T): T {
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function saveOfflineJson<T>(value: T): void {
  localStorage.setItem(META_KEY, JSON.stringify(value));
}

export async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const buf =
    typeof bytes === 'string'
      ? new TextEncoder().encode(bytes)
      : bytes;
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function getAndroidDownloadsBridge():
  | { saveBase64File: (fileName: string, mimeType: string, base64: string) => boolean }
  | null {
  const w = window as unknown as {
    AndroidDownloads?: {
      saveBase64File?: (fileName: string, mimeType: string, base64: string) => boolean;
    };
  };
  if (w.AndroidDownloads && typeof w.AndroidDownloads.saveBase64File === 'function') {
    return w.AndroidDownloads as {
      saveBase64File: (fileName: string, mimeType: string, base64: string) => boolean;
    };
  }
  return null;
}

export function triggerLocalDownload(fileName: string, bytes: Uint8Array, mimeType: string): void {
  const bridge = getAndroidDownloadsBridge();
  if (bridge) {
    bridge.saveBase64File(fileName, mimeType, uint8ToBase64(bytes));
    return;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
