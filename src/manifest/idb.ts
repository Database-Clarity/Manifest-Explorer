/**
 * Zero-dependency Promise-based IndexedDB wrapper for the manifest cache.
 *
 * Every public function degrades gracefully: if IndexedDB is unavailable,
 * blocked (private browsing), or a request fails (quota exceeded), the
 * operation resolves to a safe fallback and never throws.
 */

import type { SearchIndexEntry } from '../types/manifest';

const DB_NAME = 'clarity-manifest-v1';
const DB_VERSION = 1;

const STORE_META = 'meta';
const STORE_SEARCH_INDEX = 'searchIndex';
const STORE_TABLES = 'tables';
const STORE_FULL_ITEMS = 'fullItems';
const FULL_ITEM_SCAN_BATCH = 512;
const FULL_ITEM_LOOKUP_BATCH = 256;

export interface FullItemReferenceIndex {
  hashes: Uint32Array;
  offsets: Uint32Array;
  sources: Uint32Array;
}

interface FullItemRecord {
  key: IDBValidKey;
  value: unknown;
}

interface FullItemObjectStore extends IDBObjectStore {
  getAllRecords?(options: { query: IDBKeyRange; count: number }): IDBRequest<FullItemRecord[]>;
}

function fullItemPrefix(locale: string, version: string): string {
  return `${locale}:${version}:item:`;
}

function fullItemCompletionKey(locale: string, version: string): string {
  return `${locale}:${version}:full-items:v1`;
}

export interface ManifestMeta {
  version: string;
  versionSignature: string;
  componentPaths: Record<string, string>;
  fetchedAt: number;
}

export interface SearchIndexCache {
  entries: SearchIndexEntry[];
  indexedTables: string[];
  /**
   * Bump whenever the shape/meaning of a SearchIndexEntry changes so that
   * caches written by an older build are treated as stale and rebuilt instead
   * of being served with missing fields (e.g. `isEnhanced`).
   */
  schemaVersion?: number;
}

/**
 * Current search index schema version. Older caches (or caches without this
 * field) are discarded and rebuilt cleanly.
 */
export const SEARCH_INDEX_SCHEMA_VERSION = 5;

export interface CacheStats {
  available: boolean;
  tableCount: number;
  fullItemBucketCount: number;
  searchIndexCount: number;
  metaCount: number;
}

let dbPromise: Promise<IDBDatabase | null> | undefined;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_META)) db.createObjectStore(STORE_META);
        if (!db.objectStoreNames.contains(STORE_SEARCH_INDEX))
          db.createObjectStore(STORE_SEARCH_INDEX);
        if (!db.objectStoreNames.contains(STORE_TABLES)) db.createObjectStore(STORE_TABLES);
        if (!db.objectStoreNames.contains(STORE_FULL_ITEMS))
          db.createObjectStore(STORE_FULL_ITEMS);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function requestResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

export async function getMeta(locale: string): Promise<ManifestMeta | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  try {
    const tx = db.transaction(STORE_META, 'readonly');
    const result = await requestResult<unknown>(tx.objectStore(STORE_META).get(`manifest:${locale}`));
    return result as ManifestMeta | undefined;
  } catch {
    return undefined;
  }
}

export async function putMeta(locale: string, meta: ManifestMeta): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(meta, `manifest:${locale}`);
    await txComplete(tx);
  } catch {
    // Degrade silently.
  }
}

export async function getSearchIndex(
  locale: string,
  versionSignature: string,
): Promise<SearchIndexCache | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  try {
    const tx = db.transaction(STORE_SEARCH_INDEX, 'readonly');
    const result = await requestResult<unknown>(
      tx.objectStore(STORE_SEARCH_INDEX).get(`${locale}:${versionSignature}`),
    );
    return result as SearchIndexCache | undefined;
  } catch {
    return undefined;
  }
}

/**
 * Commit a search-index snapshot. Resolves `true` only after the readwrite
 * transaction finished (`tx.oncomplete`), i.e. when the snapshot is durable
 * enough for an immediate reload to read back. Failures resolve `false` so the
 * worker can retry instead of reporting a cache that was never written.
 */
export async function putSearchIndex(
  locale: string,
  versionSignature: string,
  cache: SearchIndexCache,
): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    const tx = db.transaction(STORE_SEARCH_INDEX, 'readwrite');
    tx.objectStore(STORE_SEARCH_INDEX).put(cache, `${locale}:${versionSignature}`);
    await txComplete(tx);
    return true;
  } catch (error) {
    console.error('[manifest] Failed to commit the search index to IndexedDB:', error);
    return false;
  }
}

export async function getTableData(
  locale: string,
  versionSignature: string,
  table: string,
): Promise<Record<string, Record<string, unknown>> | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  try {
    const tx = db.transaction(STORE_TABLES, 'readonly');
    const result = await requestResult<unknown>(
      tx.objectStore(STORE_TABLES).get(`${locale}:${versionSignature}:${table}`),
    );
    return result as Record<string, Record<string, unknown>> | undefined;
  } catch {
    return undefined;
  }
}

export async function putTableData(
  locale: string,
  versionSignature: string,
  table: string,
  data: Record<string, Record<string, unknown>>,
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_TABLES, 'readwrite');
    tx.objectStore(STORE_TABLES).put(data, `${locale}:${versionSignature}:${table}`);
    await txComplete(tx);
  } catch {
    // Degrade silently.
  }
}

/**
 * Write a batch of full-item raw JSON entries directly (keyed per hash) in a
 * single synchronous readwrite transaction. O(N) total I/O, zero read-modify-write,
 * and sub-millisecond single-item lookups.
 */
export async function putFullItemEntries(
  locale: string,
  versionSignature: string,
  entries: ReadonlyArray<readonly [number, string]>,
): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  if (entries.length === 0) return true;
  try {
    const tx = db.transaction(STORE_FULL_ITEMS, 'readwrite');
    const store = tx.objectStore(STORE_FULL_ITEMS);
    const prefix = fullItemPrefix(locale, versionSignature);
    for (const [hash, raw] of entries) {
      store.put(raw, `${prefix}${hash}`);
    }
    await txComplete(tx);
    return true;
  } catch {
    return false;
  }
}

export async function getFullItemRaw(
  locale: string,
  versionSignature: string,
  hash: number,
): Promise<string | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  try {
    const tx = db.transaction(STORE_FULL_ITEMS, 'readonly');
    const store = tx.objectStore(STORE_FULL_ITEMS);
    return await requestResult<string | undefined>(
      store.get(`${fullItemPrefix(locale, versionSignature)}${hash}`),
    );
  } catch {
    return undefined;
  }
}

export async function iterateFullItems(
  locale: string,
  versionSignature: string,
  onItem: (hash: number, rawJson: string) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  const prefix = fullItemPrefix(locale, versionSignature);
  const upper = `${prefix}\uffff`;
  const loadBatch = (lower: string) => {
    const store: FullItemObjectStore =
      db.transaction(STORE_FULL_ITEMS, 'readonly').objectStore(STORE_FULL_ITEMS);
    return readFullItemBatch(store, IDBKeyRange.bound(lower, upper, true));
  };
  let next: Promise<FullItemRecord[]> | undefined;
  try {
    if (signal?.aborted) return false;
    next = loadBatch(prefix);
    while (next) {
      const records: FullItemRecord[] = await next;
      if (signal?.aborted) return false;
      // Start the next I/O while processing the current batch in the worker.
      next = records.length === FULL_ITEM_SCAN_BATCH
        ? loadBatch(String(records[records.length - 1]!.key))
        : undefined;
      for (const { key, value } of records) {
        const hash = Number(String(key).slice(prefix.length));
        if (Number.isFinite(hash) && typeof value === 'string') onItem(hash, value);
      }
    }
    return true;
  } catch {
    // A caller may throw while the next read is already in flight.
    void next?.catch(() => undefined);
    return false;
  }
}

async function readFullItemBatch(
  store: FullItemObjectStore,
  range: IDBKeyRange,
): Promise<FullItemRecord[]> {
  if (typeof store.getAllRecords === 'function') {
    return requestResult(store.getAllRecords({ query: range, count: FULL_ITEM_SCAN_BATCH }));
  }
  const [keys, values] = await Promise.all([
    requestResult(store.getAllKeys(range, FULL_ITEM_SCAN_BATCH)),
    requestResult(store.getAll(range, FULL_ITEM_SCAN_BATCH)),
  ]);
  return keys.map((key, index) => ({ key, value: values[index] }));
}

export async function iterateFullItemHashes(
  locale: string,
  versionSignature: string,
  hashes: readonly number[],
  onItem: (hash: number, rawJson: string) => void,
  signal?: AbortSignal,
): Promise<boolean> {
  if (hashes.length === 0) return true;
  const db = await openDb();
  if (!db) return false;
  const prefix = fullItemPrefix(locale, versionSignature);
  try {
    for (let start = 0; start < hashes.length; start += FULL_ITEM_LOOKUP_BATCH) {
      if (signal?.aborted) return false;
      const batch = hashes.slice(start, start + FULL_ITEM_LOOKUP_BATCH);
      const store = db.transaction(STORE_FULL_ITEMS, 'readonly').objectStore(STORE_FULL_ITEMS);
      const values = await Promise.all(batch.map((hash) => requestResult(store.get(`${prefix}${hash}`))));
      if (signal?.aborted) return false;
      for (let i = 0; i < batch.length; i += 1) {
        const raw = values[i];
        if (typeof raw !== 'string') return false;
        onItem(batch[i]!, raw);
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function getCachedFullItemHashes(
  locale: string,
  versionSignature: string,
): Promise<Set<number>> {
  const db = await openDb();
  if (!db) return new Set();
  const prefix = fullItemPrefix(locale, versionSignature);
  try {
    const store = db.transaction(STORE_FULL_ITEMS, 'readonly').objectStore(STORE_FULL_ITEMS);
    const keys = await requestResult(store.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
    return new Set(keys.map((key) => Number(String(key).slice(prefix.length))));
  } catch {
    return new Set();
  }
}

export async function getCachedFullItemCount(
  locale: string,
  versionSignature: string,
): Promise<number> {
  const db = await openDb();
  if (!db) return 0;
  const prefix = fullItemPrefix(locale, versionSignature);
  try {
    const store = db.transaction(STORE_FULL_ITEMS, 'readonly').objectStore(STORE_FULL_ITEMS);
    return await requestResult(store.count(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
  } catch {
    return 0;
  }
}

export async function getFullItemCompletion(
  locale: string,
  versionSignature: string,
): Promise<number | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  try {
    const store = db.transaction(STORE_META, 'readonly').objectStore(STORE_META);
    const value: unknown = await requestResult(store.get(fullItemCompletionKey(locale, versionSignature)));
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export async function markFullItemsComplete(
  locale: string,
  versionSignature: string,
  count: number,
): Promise<boolean> {
  const db = await openDb();
  if (!db || count <= 0) return false;
  try {
    const tx = db.transaction([STORE_FULL_ITEMS, STORE_META], 'readwrite');
    const completed = txComplete(tx);
    const prefix = fullItemPrefix(locale, versionSignature);
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    const meta = tx.objectStore(STORE_META);
    const key = fullItemCompletionKey(locale, versionSignature);
    const countRequest = tx.objectStore(STORE_FULL_ITEMS).count(range);
    let matchesCount = false;
    countRequest.onsuccess = () => {
      matchesCount = countRequest.result === count;
      if (!matchesCount) return;
      const existing = meta.get(key);
      existing.onsuccess = () => {
        if (existing.result !== count) meta.put(count, key);
      };
    };
    await completed;
    return matchesCount;
  } catch {
    return false;
  }
}

export async function getFullItemReferenceIndex(
  locale: string,
  versionSignature: string,
): Promise<FullItemReferenceIndex | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  try {
    const store = db.transaction(STORE_META, 'readonly').objectStore(STORE_META);
    const value = await requestResult<Partial<FullItemReferenceIndex> | undefined>(
      store.get(`${locale}:${versionSignature}:full-refs:v1`),
    );
    if (
      value?.hashes instanceof Uint32Array &&
      value.offsets instanceof Uint32Array &&
      value.sources instanceof Uint32Array &&
      value.offsets.length === value.hashes.length + 1 &&
      value.offsets[value.hashes.length] === value.sources.length
    ) {
      return { hashes: value.hashes, offsets: value.offsets, sources: value.sources };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function putFullItemReferenceIndex(
  locale: string,
  versionSignature: string,
  index: FullItemReferenceIndex,
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put(index, `${locale}:${versionSignature}:full-refs:v1`);
    await txComplete(tx);
  } catch {
    // The full inventory remains usable if the optional index cannot be saved.
  }
}

export async function purgeOldVersions(
  locale: string,
  keepVersionSignature: string,
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const storeNames = [STORE_SEARCH_INDEX, STORE_TABLES, STORE_FULL_ITEMS, STORE_META];
    const tx = db.transaction(storeNames, 'readwrite');
    const completed = txComplete(tx);
    const localeRange = IDBKeyRange.bound(`${locale}:`, `${locale}:\uffff`);

    for (const storeName of storeNames) {
      const store = tx.objectStore(storeName);
      const request = store.openCursor(localeRange);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const key = String(cursor.key);
        const keepKey =
          storeName === STORE_SEARCH_INDEX
            ? `${locale}:${keepVersionSignature}`
            : `${locale}:${keepVersionSignature}:`;
        if (storeName === STORE_SEARCH_INDEX ? key !== keepKey : !key.startsWith(keepKey)) {
          cursor.delete();
        }
        cursor.continue();
      };
    }
    await completed;
  } catch {
    // Degrade silently.
  }
}

export async function clearAllCache(): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    const stores = [STORE_META, STORE_SEARCH_INDEX, STORE_TABLES, STORE_FULL_ITEMS];
    const tx = db.transaction(stores, 'readwrite');
    for (const storeName of stores) tx.objectStore(storeName).clear();
    await txComplete(tx);
  } catch {
    // Degrade silently.
  }
}

export async function getCacheStats(): Promise<CacheStats> {
  const db = await openDb();
  if (!db) {
    return {
      available: false,
      tableCount: 0,
      fullItemBucketCount: 0,
      searchIndexCount: 0,
      metaCount: 0,
    };
  }
  const countKeys = async (storeName: string, range?: IDBKeyRange): Promise<number> => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      return await requestResult<number>(tx.objectStore(storeName).count(range));
    } catch {
      return 0;
    }
  };
  const [tableCount, fullItemBucketCount, searchIndexCount, metaCount] = await Promise.all([
    countKeys(STORE_TABLES),
    countKeys(STORE_FULL_ITEMS),
    countKeys(STORE_SEARCH_INDEX),
    countKeys(STORE_META, IDBKeyRange.bound('manifest:', 'manifest:\uffff')),
  ]);
  return { available: true, tableCount, fullItemBucketCount, searchIndexCount, metaCount };
}
