// "Zapamti me": otključani ključ za podatke (DEK) ostaje na uređaju između osvježavanja stranice,
// da se lozinka ne traži pri svakom otvaranju aplikacije.
//
// Ključ se čuva kao NEIZVLAČIV WebCrypto ključ (extractable = false) u IndexedDB-u: kod aplikacije
// ga može koristiti za šifrovanje/dešifrovanje, ali ga ne može pročitati i poslati negdje drugo.
// Brišu ga: ručno zaključavanje, odjava, promjena računa i "počni iznova".
// Ako "Zapamti me" nije uključen, ključ ostaje samo u memoriji (kao ranije).

const DB_NAME = 'GeoLockKeys';
const STORE = 'dek';
const RECORD_ID = 'current';

interface RememberedRecord {
  id: typeof RECORD_ID;
  userId: string;
  key: CryptoKey;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transakcija prekinuta.'));
    });
  } finally {
    db.close();
  }
}

/** Neizvlačiva kopija ključa (iz izvlačivog DEK-a). */
async function toNonExtractable(dek: CryptoKey): Promise<CryptoKey> {
  const raw = await crypto.subtle.exportKey('raw', dek);
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function saveRemembered(userId: string, dek: CryptoKey): Promise<void> {
  const key = dek.extractable ? await toNonExtractable(dek) : dek;
  const record: RememberedRecord = { id: RECORD_ID, userId, key };
  await run('readwrite', (s) => s.put(record));
}

export async function loadRemembered(): Promise<{ userId: string; key: CryptoKey } | null> {
  try {
    const rec = await run<RememberedRecord | undefined>('readonly', (s) => s.get(RECORD_ID));
    return rec ? { userId: rec.userId, key: rec.key } : null;
  } catch {
    return null;
  }
}

export async function clearRemembered(): Promise<void> {
  try {
    await run('readwrite', (s) => s.delete(RECORD_ID));
  } catch { /* nema šta brisati */ }
}
