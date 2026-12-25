/**
 * IndexedDB Local Vault: persists user-imported character packages & VMD motions locally in their own browser
 * so mobile users only ever have to import a ZIP/VRM/GLB/VMD ONCE!
 */

const DB_NAME = 'xianshizhaohuan-vault-v1';
const DB_VERSION = 1;
const STORE_NAME = 'imports';

export interface StoredFileBlob {
  name: string;
  relPath: string;
  type: string;
  blob: Blob;
}

export interface StoredImportRecord {
  id: string;
  kind: 'character' | 'motion';
  displayName: string;
  createdAt: number;
  files: StoredFileBlob[];
  excludedKeys?: string[];
}

function openVault(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

export async function saveImportRecord(
  id: string,
  kind: 'character' | 'motion',
  displayName: string,
  files: File[]
): Promise<boolean> {
  try {
    const db = await openVault();
    const record: StoredImportRecord = {
      id,
      kind,
      displayName,
      createdAt: Date.now(),
      files: files.map((f) => ({
        name: f.name,
        relPath: f.webkitRelativePath || f.name,
        type: f.type || 'application/octet-stream',
        blob: f,
      })),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

export async function listImportRecords(): Promise<StoredImportRecord[]> {
  try {
    const db = await openVault();
    const records = await new Promise<StoredImportRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as StoredImportRecord[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return records.sort((a, b) => a.createdAt - b.createdAt);
  } catch {
    return [];
  }
}

export async function deleteImportRecord(id: string): Promise<void> {
  try {
    const db = await openVault();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore storage cleanup errors
  }
}

/**
 * Records a deleted sub-item key (e.g. one VMD out of a multi-VMD PlayBox ZIP) so it stays deleted across reloads!
 */
export async function excludeItemInVaultRecord(id: string, sourceKey: string): Promise<void> {
  if (!sourceKey) return;
  try {
    const db = await openVault();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const rec = getReq.result as StoredImportRecord | undefined;
        if (!rec) return;
        const excluded = new Set(rec.excludedKeys ?? []);
        excluded.add(sourceKey);
        rec.excludedKeys = Array.from(excluded);
        store.put(rec);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Ignore persistence update errors
  }
}

/**
 * Reconstructs native File objects (preserving relative paths for PMX folders) from a stored vault record.
 */
export function hydrateRecordFiles(record: StoredImportRecord): File[] {
  return record.files.map((sf) => {
    const file = new File([sf.blob], sf.name, { type: sf.type });
    if (sf.relPath && sf.relPath !== sf.name) {
      try {
        Object.defineProperty(file, 'webkitRelativePath', {
          value: sf.relPath,
          writable: false,
        });
      } catch {
        // Ignore if non-configurable
      }
    }
    return file;
  });
}
