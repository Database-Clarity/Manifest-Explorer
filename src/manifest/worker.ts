/**
 * Manifest Engine Web Worker.
 *
 * Implements a three-stage boot (instant IndexedDB cache → core tables →
 * background secondary tables), Bungie manifest fetching with retry and cache
 * busting, an in-memory search index, on-demand table loading with streaming
 * full-item buckets, a definition inspector with reference resolution, and
 * cache management. Communicates with the main thread over a small typed RPC.
 */

import type {
  BungieLocale,
  ClarityDescriptionEntry,
  DeepMatchSnippet,
  DefinitionDetailPayload,
  DefinitionOverview,
  DefinitionUsage,
  DefinitionUsageEntry,
  DefinitionUsageGroup,
  FilterCatalog,
  FilterOption,
  FuzzySearchOptions,
  GroupBy,
  ManifestSource,
  ManifestStatus,
  OverviewContext,
  OverviewLinkedEntity,
  OverviewLore,
  OverviewPerk,
  OverviewPlugStat,
  OverviewRefNote,
  OverviewSetBonus,
  OverviewSocket,
  OverviewSocketCategory,
  OverviewSocketPlug,
  OverviewStat,
  QueryPrecedence,
  ResolvedHashSummary,
  ResolvedSummaryEntry,
  ReverseReference,
  ReverseReferenceResponse,
  SearchFilters,
  SearchIndexEntry,
  SearchResponse,
  SearchResultItem,
  SortMode,
  SourceFilterOption,
  TableStatus,
  VariantItem,
} from '../types/manifest';
import {
  ARTIFACT_PERKS_TABLE,
  CORE_BOOT_TABLES,
  REVERSE_REF_PRIORITY_TABLES,
  SECONDARY_INDEX_TABLES,
  canonicalTableName,
  extractTableEntrySummary,
  getFriendlyTableName,
  getShortTableName,
  getTableGroup,
} from './tables';
import { parseClarityDatabase } from './clarity';
import { toPlainText } from './overviewFormat';
import {
  bungieAssetUrl,
  getTargetTablesForField,
  getTargetTablesForObjectKey,
  isTablelessField,
  toUnsignedHash,
} from './hash';
import { SEASON_ALIASES, formatShortSeasonName, getD2aiMappings, refreshD2aiMappingsFromRemote } from './d2ai';
import { annotateEnumField } from './enums';
import {
  createReferencePostings,
  findReferences,
  type FieldPath,
  type ReferenceIndex,
} from './referenceIndex';
import {
  hasIndexableTextSearchTerms,
  invalidateTextSearchIndex,
  parseSearchQuery,
  prepareTextSearchIndex,
  rankSearchEntries,
  sortUsesDates,
  type RankedSearchResults,
  type SearchEntryLookup,
} from './query';
import {
  decodeEntryDates,
  type DecodedEntryDates,
  type EntryDateRecord,
} from './entryDates';
import { fetchHistoryVersionsIndex, getHistoryRevision } from './history';
import { streamTopLevelJsonObject } from './streamJson';
import {
  archiveMetaKey,
  archiveVersionSignature,
  fetchArchiveManifest,
  type ArchiveManifestDescriptor,
} from './archive';
import {
  clearAllCache,
  getCacheStats as getCacheStatsFromIdb,
  getCachedFullItemCount,
  getCachedFullItemHashes,
  getFullItemCompletion,
  getFullItemRaw,
  getFullItemReferenceIndex,
  getMeta,
  getSearchIndex,
  getTableData,
  iterateFullItemHashes,
  iterateFullItems,
  markFullItemsComplete,
  pruneArchiveMetas,
  purgeOldVersions,
  putFullItemEntries,
  putFullItemReferenceIndex,
  putMeta,
  putSearchIndex,
  putTableData,
  SEARCH_INDEX_SCHEMA_VERSION,
  type ManifestMeta,
  type SearchIndexCache,
} from './idb';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const INVENTORY_ITEM_TABLE = 'DestinyInventoryItemDefinition';
const INVENTORY_ITEM_LITE_TABLE = 'DestinyInventoryItemLiteDefinition';
const FULL_ITEM_LRU_LIMIT = 256;
const STREAM_FLUSH_ENTRIES = 2500;
const STREAM_FLUSH_BYTES = 10_000_000;
const RAW_TABLE_MEMORY_BUDGET_BYTES = 96 * 1024 * 1024;
const REVERSE_REFERENCE_CACHE_LIMIT = 16;
export const REVERSE_REFERENCE_BLOOM_BITS = 4096;
const REVERSE_REFERENCE_BLOOM_PROBES = 4;

export interface HashBloomFilter {
  bits: Uint32Array;
}

export function createHashBloomFilter(): HashBloomFilter {
  return { bits: new Uint32Array(REVERSE_REFERENCE_BLOOM_BITS >>> 5) };
}

function mixBloomHash(value: number): number {
  let hash = value >>> 0;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

export function addHashToBloomFilter(filter: HashBloomFilter, value: number): void {
  if (!Number.isInteger(value)) return;
  const unsigned = toUnsignedHash(value);
  const first = mixBloomHash(unsigned);
  const step = mixBloomHash(unsigned ^ 0x9e3779b9) | 1;
  for (let probe = 0; probe < REVERSE_REFERENCE_BLOOM_PROBES; probe += 1) {
    const bit = (first + probe * step) & (REVERSE_REFERENCE_BLOOM_BITS - 1);
    const word = bit >>> 5;
    filter.bits[word] = filter.bits[word]! | (1 << (bit & 31));
  }
}

export function hashBloomFilterMayContain(filter: HashBloomFilter, value: number): boolean {
  if (!Number.isInteger(value)) return false;
  const unsigned = toUnsignedHash(value);
  const first = mixBloomHash(unsigned);
  const step = mixBloomHash(unsigned ^ 0x9e3779b9) | 1;
  for (let probe = 0; probe < REVERSE_REFERENCE_BLOOM_PROBES; probe += 1) {
    const bit = (first + probe * step) & (REVERSE_REFERENCE_BLOOM_BITS - 1);
    if ((filter.bits[bit >>> 5]! & (1 << (bit & 31))) === 0) return false;
  }
  return true;
}

const fullItemWaiters = new Map<number, Array<(parsed: Record<string, unknown>) => void>>();
const BUNGIE_MANIFEST_URL = 'https://www.bungie.net/Platform/Destiny2/Manifest/';
const CLARITY_URL =
  'https://database-clarity.github.io/Live-Clarity-Database/descriptions/clarity.json';
const CATEGORY_TABLE = 'DestinyItemCategoryDefinition';

// ---------------------------------------------------------------------------
// RPC protocol types (shared with client.ts)
// ---------------------------------------------------------------------------

export interface InitRequest {
  type: 'init';
  id: number;
  locale: string;
  apiKey?: string;
  forceRefresh?: boolean;
  /** Omit or `{ kind: 'live' }` for Bungie's current manifest; archive for history. */
  source?: ManifestSource;
}

export interface SearchRequest {
  type: 'search';
  id: number;
  query: string;
  filters: SearchFilters;
  sort: SortMode;
  maxResults?: number;
  fuzzy?: FuzzySearchOptions;
  precedence?: QueryPrecedence;
  groupBy?: GroupBy;
}

export interface DeepSearchRequest {
  type: 'deepSearch';
  id: number;
  query: string;
  filters: SearchFilters;
  maxResults?: number;
}

export interface CancelDeepSearchRequest {
  type: 'cancelDeepSearch';
  id: number;
}

export interface GetDefinitionRequest {
  type: 'getDefinition';
  id: number;
  table: string;
  hash: number;
  preferFull?: boolean;
}

export interface LoadTableRequest {
  type: 'loadTable';
  id: number;
  table: string;
}

export interface LoadAllTablesRequest {
  type: 'loadAllTables';
  id: number;
}

export interface GetVariantsRequest {
  type: 'getVariants';
  id: number;
  table: string;
  hash: number;
}

export interface GetOverviewContextRequest {
  type: 'getOverviewContext';
  id: number;
  table: string;
  hash: number;
}

export interface GetDefinitionUsageRequest {
  type: 'getDefinitionUsage';
  id: number;
  table: string;
  hash: number;
}

export interface GetReverseReferencesRequest {
  type: 'getReverseReferences';
  id: number;
  targetHash: number;
  targetTable?: string;
  tablesToScan?: string[];
}

export interface GetClarityDescriptionRequest {
  type: 'getClarityDescription';
  id: number;
  hash: number;
}

export interface GetClarityDescriptionsRequest {
  type: 'getClarityDescriptions';
  id: number;
  hashes: number[];
  /** Also find the notes about this item's exotic perk or catalyst. */
  itemHash?: number;
}

export interface CheckForUpdatesRequest {
  type: 'checkForUpdates';
  id: number;
}

export interface ClearCacheRequest {
  type: 'clearCache';
  id: number;
}

export interface GetCacheStatsRequest {
  type: 'getCacheStats';
  id: number;
}

export interface GetFilterCatalogRequest {
  type: 'getFilterCatalog';
  id: number;
}

export interface ResolveSummariesRequest {
  type: 'resolveSummaries';
  id: number;
  refs: Array<{ table: string; hash: number }>;
}

export type WorkerRequest =
  | InitRequest
  | SearchRequest
  | DeepSearchRequest
  | CancelDeepSearchRequest
  | GetDefinitionRequest
  | LoadTableRequest
  | LoadAllTablesRequest
  | GetVariantsRequest
  | GetReverseReferencesRequest
  | GetOverviewContextRequest
  | GetDefinitionUsageRequest
  | GetClarityDescriptionRequest
  | GetClarityDescriptionsRequest
  | CheckForUpdatesRequest
  | ClearCacheRequest
  | GetCacheStatsRequest
  | GetFilterCatalogRequest
  | ResolveSummariesRequest;

export interface WorkerSuccessResponse {
  id: number;
  ok: true;
  result: unknown;
}

export interface WorkerErrorResponse {
  id: number;
  ok: false;
  error: string;
  aborted?: boolean;
}

export type WorkerResponse = WorkerSuccessResponse | WorkerErrorResponse;

export interface StatusEvent {
  type: 'status';
  status: ManifestStatus;
}

export interface TablesEvent {
  type: 'tables';
  tables: TableStatus[];
}

export interface CatalogEvent {
  type: 'catalog';
  catalog: FilterCatalog;
}

export type WorkerEvent = StatusEvent | TablesEvent | CatalogEvent;

export interface UpdateCheckResult {
  hasUpdate: boolean;
  versionSignature?: string;
  /** Active manifest version at the time of the check. */
  currentVersion?: string;
  /** Latest live manifest version known to the engine. */
  latestVersion?: string;
  error?: string;
}

export interface CacheStatsResult {
  available: boolean;
  tableCount: number;
  fullItemBucketCount: number;
  searchIndexCount: number;
  metaCount: number;
  indexedEntries: number;
  loadedTables: number;
  fullItemsInLru: number;
}

// ---------------------------------------------------------------------------
// Engine state
// ---------------------------------------------------------------------------

interface EngineState {
  locale: BungieLocale;
  version: string;
  versionSignature: string;
  componentPaths: Record<string, string>;
  apiKey: string | undefined;
  fromCache: boolean;
  phase: ManifestStatus['phase'];
  currentTable: string | undefined;
  error: string | undefined;
  lastCheckedAt: number | undefined;
  initialized: boolean;
  sourceKind: 'live' | 'archive';
  versionIndex: number | undefined;
  versionId: string | undefined;
  versionDate: string | undefined;
}

const state: EngineState = {
  locale: 'en',
  version: '',
  versionSignature: '',
  componentPaths: {},
  apiKey: undefined,
  fromCache: false,
  phase: 'idle',
  currentTable: undefined,
  error: undefined,
  lastCheckedAt: undefined,
  initialized: false,
  sourceKind: 'live',
  versionIndex: undefined,
  versionId: undefined,
  versionDate: undefined,
};

let entries: SearchIndexEntry[] = [];
const indexedTables = new Set<string>();
const entriesByTableAndHash = new Map<string, Map<number, SearchIndexEntry>>();
const entryByHash = new Map<number, SearchIndexEntry>();
const firstTableByHash = new Map<number, string>();
const coTablesByHash = new Map<number, Set<string>>();
const unnamedEntriesByTable = new Map<string, number>();
const artifactPerkEntries: SearchIndexEntry[] = [];
let unnamedEntryCount = 0;
const tableStatuses = new Map<string, TableStatus>();
const tableDataMap = new Map<string, Record<string, Record<string, unknown>>>();
const tableDataBytes = new Map<string, number>();
const persistedRawTables = new Set<string>();
const fullItemLru = new Map<number, Record<string, unknown>>();
const categoryNameMap = new Map<number, string>();
const loadingPromises = new Map<string, Promise<void>>();
const reverseReferenceBlooms = new Map<string, HashBloomFilter>();
const tableReferenceIndexes = new Map<string, Promise<ReferenceIndex | undefined>>();
let fullItemCount = 0;
let fullItemReferenceIndex: { key: string; promise: Promise<ReferenceIndex | undefined> } | undefined;
let rawCoverageGeneration = 0;
let manifestGeneration = 0;
/** Increments on every init request so late background checks can be ignored. */
let initGeneration = 0;
let retainedRawTableBytes = 0;
let clarityPromise: Promise<Map<number, ClarityDescriptionEntry>> | undefined;
let indexGeneration = 0;
let filterCatalogCache: { generation: number; tablesCount: number; catalog: FilterCatalog } | undefined;
let searchPageCache: { key: string; ranked: RankedSearchResults } | undefined;
let deepSearchCache: { key: string; scan: DeepSearchScan } | undefined;
let activeDeepSearch: AbortController | undefined;
let decodedEntryDates: DecodedEntryDates | undefined;
let entryDatesPromise: Promise<DecodedEntryDates | undefined> | undefined;
let entryDatesStatus: 'idle' | 'loading' | 'ready' | 'unavailable' = 'idle';
let entryDatesLoadGeneration = 0;
let entryDateLookupCache:
  | { generation: number; decoded: DecodedEntryDates; entries: Map<SearchIndexEntry, EntryDateRecord> }
  | undefined;
let variantIndexGeneration = -1;
const variantEntriesByName = new Map<string, number[]>();
const reverseReferenceCache = new Map<string, ReverseReferenceResponse>();
let artifactPerkHashSetGeneration = -1;
const artifactPerkHashSet = new Set<number>();
const subtitleStringPool = new Map<string, string>();
const subtitleLowerStringPool = new Map<string, string>();
const descriptionStringPool = new Map<string, string>();
const sourceStringPool = new Map<string, string>();
const INTERNED_STRING_LIMIT = 2048;

function internString(pool: Map<string, string>, value: string | undefined): string | undefined {
  if (value === undefined || value.length === 0) return value;
  const existing = pool.get(value);
  if (existing !== undefined) return existing;
  if (pool.size < INTERNED_STRING_LIMIT) pool.set(value, value);
  return value;
}

/** Share common summary strings without retaining an unbounded global pool. */
function internEntryStrings(entry: SearchIndexEntry): void {
  entry.subtitle = internString(subtitleStringPool, entry.subtitle)!;
  entry.subtitleLower = internString(subtitleLowerStringPool, entry.subtitleLower)!;
  entry.descLower = internString(descriptionStringPool, entry.descLower)!;
  if (entry.sourceLower !== undefined) {
    entry.sourceLower = internString(sourceStringPool, entry.sourceLower);
  }
}

function estimateRawTableBytes(data: Record<string, Record<string, unknown>>): number {
  const visit = (value: unknown, addBytes: (bytes: number) => void): void => {
    if (typeof value === 'string') {
      addBytes(24 + value.length * 2);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      addBytes(16);
    } else if (Array.isArray(value)) {
      addBytes(24 + value.length * 8);
      for (const item of value) visit(item, addBytes);
    } else if (typeof value === 'object' && value !== null) {
      addBytes(32);
      const record = value as Record<string, unknown>;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        addBytes(24 + key.length * 2);
        visit(record[key], addBytes);
      }
    }
  };
  const SAMPLE_SIZE = 128;
  let count = 0;
  let sampled = 0;
  let sampleBytes = 0;
  for (const hash in data) {
    if (!Object.prototype.hasOwnProperty.call(data, hash)) continue;
    count += 1;
    if (sampled >= SAMPLE_SIZE) continue;
    let entryBytes = 32 + hash.length * 2;
    visit(data[hash], (bytes) => {
      entryBytes += bytes;
    });
    sampleBytes += entryBytes;
    sampled += 1;
  }
  return sampled === 0 ? 64 : Math.round((sampleBytes / sampled) * count + 64);
}

function visitDefinitionNumbers(value: unknown, visit: (value: number) => void): void {
  if (typeof value === 'number') {
    if (Number.isInteger(value)) visit(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const child of value) {
      if (typeof child === 'number' || (typeof child === 'object' && child !== null)) {
        visitDefinitionNumbers(child, visit);
      }
    }
    return;
  }
  if (typeof value !== 'object' || value === null) return;

  const record = value as Record<string, unknown>;
  for (const key in record) {
    if (key === 'displayProperties' || key === 'flavorText') continue;
    const child = record[key];
    if (typeof child === 'number' || (typeof child === 'object' && child !== null)) {
      visitDefinitionNumbers(child, visit);
    }
  }
}

export function buildTableHashBloomFilter(
  data: Record<string, Record<string, unknown>>,
): HashBloomFilter {
  const filter = createHashBloomFilter();
  const addNumber = (value: number): void => addHashToBloomFilter(filter, value);
  for (const hashKey in data) {
    visitDefinitionNumbers(data[hashKey], addNumber);
  }
  return filter;
}

function getTableReferenceBloom(
  table: string,
  data: Record<string, Record<string, unknown>>,
): HashBloomFilter {
  let filter = reverseReferenceBlooms.get(table);
  if (!filter) {
    filter = buildTableHashBloomFilter(data);
    reverseReferenceBlooms.set(table, filter);
  }
  return filter;
}

function isProtectedRawTable(table: string): boolean {
  return (
    (CORE_BOOT_TABLES as readonly string[]).includes(table) ||
    ENRICHMENT_DEPENDENCY_TABLES.has(table)
  );
}

function evictRawTablesIfNeeded(): void {
  if (retainedRawTableBytes <= RAW_TABLE_MEMORY_BUDGET_BYTES) return;
  for (const table of tableDataMap.keys()) {
    if (retainedRawTableBytes <= RAW_TABLE_MEMORY_BUDGET_BYTES) break;
    if (isProtectedRawTable(table) || !persistedRawTables.has(table)) continue;
    tableDataMap.delete(table);
    const bytes = tableDataBytes.get(table) ?? 0;
    tableDataBytes.delete(table);
    retainedRawTableBytes = Math.max(0, retainedRawTableBytes - bytes);
  }
}

function retainRawTable(
  table: string,
  data: Record<string, Record<string, unknown>>,
  persisted = true,
): void {
  const oldBytes = tableDataBytes.get(table) ?? 0;
  retainedRawTableBytes = Math.max(0, retainedRawTableBytes - oldBytes);
  const bytes = estimateRawTableBytes(data);
  if (oldBytes > 0) reverseReferenceBlooms.delete(table);
  // Reloading an evicted table brings back identical data; only a fresh
  // download can change what the usage index has to say about it.
  if (oldBytes > 0) tableReferenceIndexes.delete(table);
  tableDataBytes.set(table, bytes);
  retainedRawTableBytes += bytes;
  if (persisted) persistedRawTables.add(table);
  tableDataMap.delete(table);
  tableDataMap.set(table, data);
  evictRawTablesIfNeeded();
}

function getRetainedRawTable(
  table: string,
): Record<string, Record<string, unknown>> | undefined {
  const data = tableDataMap.get(table);
  if (data) {
    tableDataMap.delete(table);
    tableDataMap.set(table, data);
  }
  return data;
}

async function getRawTableFromCache(
  table: string,
): Promise<Record<string, Record<string, unknown>> | undefined> {
  const retained = getRetainedRawTable(table);
  if (retained) return retained;
  const generation = manifestGeneration;
  const cached = await getTableData(state.locale, state.versionSignature, table);
  if (generation !== manifestGeneration) return undefined;
  if (cached) retainRawTable(table, cached, true);
  return cached;
}

function invalidateIndexDerivedCaches(): void {
  indexGeneration += 1;
  invalidateTextSearchIndex(entries);
  filterCatalogCache = undefined;
  searchPageCache = undefined;
  variantIndexGeneration = -1;
  variantEntriesByName.clear();
  reverseReferenceCache.clear();
  artifactPerkHashSetGeneration = -1;
  artifactPerkHashSet.clear();
}

// Cross-table enrichment state. Rebuilt from the loaded DestinyArtifactDefinition
// and DestinySeasonDefinition data before the search index is persisted.
const artifactItemHashes = new Set<number>();
const seasonNumberByHash = new Map<number, number>();
const seasonNameByNumber = new Map<number, string>();
const watermarkSeasonByIcon = new Map<string, number>();
const seasonArtifactByNumber = new Map<number, { hash: number; name: string; icon?: string }>();
let latestSeasonNumber = 0;

/**
 * Tables whose loaded data feeds cross-table enrichment: season metadata comes
 * from DestinySeasonDefinition, active artifact membership from
 * DestinyArtifactDefinition, collectible sources from DestinyCollectibleDefinition,
 * and artifact display identities from the inventory item tables. Loading one of
 * these invalidates enrichment for every entry, so one full pass is required.
 */
const ENRICHMENT_DEPENDENCY_TABLES: ReadonlySet<string> = new Set([
  INVENTORY_ITEM_TABLE,
  INVENTORY_ITEM_LITE_TABLE,
  'DestinySeasonDefinition',
  'DestinyArtifactDefinition',
  'DestinyCollectibleDefinition',
]);

export function isEnrichmentDependencyTable(table: string): boolean {
  return ENRICHMENT_DEPENDENCY_TABLES.has(table);
}

// ---------------------------------------------------------------------------
// Search index persistence coalescing
// ---------------------------------------------------------------------------

/** Persist at most once per this many newly indexed tables during Stage 3. */
export const SEARCH_INDEX_PERSIST_TABLE_BATCH = 15;
/** ... or once this many milliseconds have elapsed since the last write. */
export const SEARCH_INDEX_PERSIST_INTERVAL_MS = 4_000;

export function shouldFlushSearchIndex(
  tablesSincePersist: number,
  lastPersistAt: number,
  now: number,
): boolean {
  return (
    tablesSincePersist >= SEARCH_INDEX_PERSIST_TABLE_BATCH ||
    now - lastPersistAt >= SEARCH_INDEX_PERSIST_INTERVAL_MS
  );
}

/** True when the next IndexedDB write needs a full enrichment pass first. */
let fullEnrichmentPending = true;
/** True when in-memory entries changed since the last completed write. */
let indexDirty = false;
/** Coalescing bookkeeping for the expensive full-index write. */
let tablesSincePersist = 0;
let lastPersistAt = 0;

/**
 * Number of write attempts a `ready` transition makes before giving up on a
 * dirty index (and logging it) instead of hanging the UI forever.
 */
const SEARCH_INDEX_PERSIST_ATTEMPTS = 3;

type WorkerScope = {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

const scope = globalThis as unknown as WorkerScope;

// ---------------------------------------------------------------------------
// Small type guards
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asUnsigned(value: unknown): number | undefined {
  const n = asNumber(value);
  if (n === undefined || !Number.isInteger(n)) return undefined;
  return toUnsignedHash(n);
}

function asNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    if (typeof item === 'number' && Number.isFinite(item)) out.push(toUnsignedHash(item));
  }
  return out;
}

function asRecordArray(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: Record<string, unknown>[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (rec) out.push(rec);
  }
  return out;
}

function toError(error: unknown): Error {
  return error instanceof Error || error instanceof DOMException ? error : new Error(String(error));
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

interface ManifestIndexResponse {
  Response: {
    version: string;
    jsonWorldComponentContentPaths: Record<string, Record<string, string>>;
  };
}

function componentSuffix(path: string | undefined): string {
  if (!path) return '';
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(idx + 1) : path;
}

function computeVersionSignature(paths: Record<string, string>): string {
  return [
    componentSuffix(paths[INVENTORY_ITEM_TABLE]),
    componentSuffix(paths['DestinySandboxPerkDefinition']),
    componentSuffix(paths['DestinyRecordDefinition']),
  ].join('|');
}

async function fetchManifestIndex(
  _locale: string,
  apiKey?: string,
): Promise<ManifestIndexResponse> {
  const headers: Record<string, string> = {};
  if (apiKey) headers['X-API-Key'] = apiKey;
  const res = await fetch(BUNGIE_MANIFEST_URL, { headers });
  if (!res.ok) throw new Error(`Manifest index HTTP ${res.status}`);
  return (await res.json()) as ManifestIndexResponse;
}

function isAbsoluteHttpUrl(path: string): boolean {
  return /^https?:\/\//i.test(path);
}

function componentUrls(path: string): string[] {
  // Archive tables are absolute `storage.manifest.report` URLs: fetch them
  // directly. They are versioned and immutable, so no cache-busting retries
  // are needed (and the archive host must never receive the Bungie API key).
  if (isAbsoluteHttpUrl(path)) return [path];
  const base = `https://www.bungie.net${path}`;
  return [base, `${base}?cb=1`, `${base}?cb=${Date.now()}`];
}

async function fetchComponentJson(
  path: string,
): Promise<Record<string, Record<string, unknown>>> {
  let lastError: unknown = new Error('Unknown fetch error');
  for (const url of componentUrls(path)) {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status} for ${url}`);
        continue;
      }
      try {
        return (await res.json()) as Record<string, Record<string, unknown>>;
      } catch (error) {
        lastError = error;
        continue;
      }
    } catch (error) {
      lastError = error;
    }
  }
  throw toError(lastError);
}

async function fetchComponentResponse(path: string): Promise<Response> {
  let lastError: unknown = new Error('Unknown fetch error');
  for (const url of componentUrls(path)) {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status} for ${url}`);
        continue;
      }
      return res;
    } catch (error) {
      lastError = error;
    }
  }
  throw toError(lastError);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function post(message: WorkerEvent): void {
  scope.postMessage(message);
}

function currentStatus(): ManifestStatus {
  let loaded = 0;
  for (const status of tableStatuses.values()) {
    if (status.name === ARTIFACT_PERKS_TABLE) continue;
    if (status.loaded) loaded += 1;
  }
  return {
    phase: state.phase,
    version: state.version,
    versionSignature: state.versionSignature,
    locale: state.locale,
    fromCache: state.fromCache,
    loadedTableCount: loaded,
    totalTableCount: Object.keys(state.componentPaths).length,
    indexedEntryCount: entries.length,
    currentTable: state.currentTable,
    error: state.error,
    lastCheckedAt: state.lastCheckedAt,
    source: state.sourceKind,
    ...(state.versionIndex !== undefined ? { versionIndex: state.versionIndex } : {}),
    ...(state.versionId !== undefined ? { versionId: state.versionId } : {}),
    ...(state.versionDate !== undefined ? { versionDate: state.versionDate } : {}),
  };
}

// During rapid background loading many tables finish in quick succession and
// each one triggers status/table emits. Throttle those non-phase-change emits
// to avoid UI flicker, while always flushing immediately on phase transitions
// and explicit load completion.
const EMIT_THROTTLE_MS = 300;
let loadAllInProgress = false;

function isBackgroundIndexing(): boolean {
  return state.phase === 'indexing-secondary' || loadAllInProgress;
}

interface EmitThrottle {
  timer: ReturnType<typeof setTimeout> | null;
  last: number;
}

const statusThrottle: EmitThrottle = { timer: null, last: 0 };
const tablesThrottle: EmitThrottle = { timer: null, last: 0 };

function shouldThrottleEmits(): boolean {
  return isBackgroundIndexing();
}

function throttleEmit(throttle: EmitThrottle, emit: () => void, force: boolean): void {
  if (force || !shouldThrottleEmits()) {
    if (throttle.timer !== null) {
      clearTimeout(throttle.timer);
      throttle.timer = null;
    }
    throttle.last = Date.now();
    emit();
    return;
  }

  const now = Date.now();
  const elapsed = now - throttle.last;
  if (elapsed >= EMIT_THROTTLE_MS) {
    throttle.last = now;
    emit();
    return;
  }
  if (throttle.timer === null) {
    throttle.timer = setTimeout(() => {
      throttle.timer = null;
      throttle.last = Date.now();
      emit();
    }, EMIT_THROTTLE_MS - elapsed);
  }
}

function emitStatus(force = false): void {
  throttleEmit(statusThrottle, () => {
    post({ type: 'status', status: currentStatus() });
  }, force);
}

function emitTables(force = false): void {
  throttleEmit(tablesThrottle, () => {
    post({ type: 'tables', tables: [...tableStatuses.values()] });
  }, force);
}

function currentCatalog(): FilterCatalog {
  // Season/source counts and labels are derived from enriched entries.
  ensureIndexEnriched();
  const tablesCount = indexedTables.size;
  if (
    filterCatalogCache?.generation === indexGeneration &&
    filterCatalogCache.tablesCount === tablesCount
  ) {
    return filterCatalogCache.catalog;
  }

  const categories: FilterOption[] = [...categoryNameMap.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label));

  rebuildSeasonMetadata();
  const seasons = buildSeasonOptions();
  const sources = buildSourceOptions();

  const catalog: FilterCatalog = { categories };
  if (seasons.length > 0) catalog.seasons = seasons;
  if (sources.length > 0) catalog.sources = sources;
  filterCatalogCache = { generation: indexGeneration, tablesCount, catalog };
  return catalog;
}

function buildSeasonOptions(): FilterOption[] {
  const counts = new Map<number, number>();
  for (const entry of entries) {
    if (entry.seasonNumber === undefined) continue;
    counts.set(entry.seasonNumber, (counts.get(entry.seasonNumber) ?? 0) + 1);
  }

  const options: FilterOption[] = [];
  for (const [seasonNumber, name] of [...seasonNameByNumber.entries()].sort(
    (a, b) => b[0] - a[0],
  )) {
    if (seasonNumber < 1) continue;
    const shortName = name ? formatShortSeasonName(name) : '';
    options.push({
      value: seasonNumber,
      label: shortName ? `S${seasonNumber} · ${shortName}` : `Season ${seasonNumber}`,
      count: counts.get(seasonNumber) ?? 0,
    });
  }
  return options;
}

function buildSourceOptions(): SourceFilterOption[] {
  const d2ai = getD2aiMappings();
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const tags = entry.sourceTags;
    if (!tags || tags.length === 0) continue;
    for (const tag of tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }

  const options: SourceFilterOption[] = [];
  for (const [key, count] of counts) {
    if (count <= 0) continue;
    const aliases = d2ai.sourceAliasesByKey[key];
    const option: SourceFilterOption = {
      key,
      label: d2ai.sourceLabels[key] ?? key,
      count,
    };
    if (aliases && aliases.length > 0) option.aliases = aliases;
    options.push(option);
  }
  options.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return options;
}

function emitCatalog(): void {
  post({ type: 'catalog', catalog: currentCatalog() });
}

// ---------------------------------------------------------------------------
// Index bookkeeping
// ---------------------------------------------------------------------------

function rebuildEntryLookups(): void {
  entriesByTableAndHash.clear();
  entryByHash.clear();
  firstTableByHash.clear();
  coTablesByHash.clear();
  unnamedEntriesByTable.clear();
  artifactPerkEntries.length = 0;
  unnamedEntryCount = 0;
  categoryNameMap.clear();
  for (const entry of entries) {
    indexOneEntry(entry);
  }
}

function indexOneEntry(entry: SearchIndexEntry): void {
  if (!entry.name) {
    unnamedEntryCount += 1;
    unnamedEntriesByTable.set(entry.table, (unnamedEntriesByTable.get(entry.table) ?? 0) + 1);
    if (entry.isArtifactPerk === true) {
      unnamedEntriesByTable.set(ARTIFACT_PERKS_TABLE, (unnamedEntriesByTable.get(ARTIFACT_PERKS_TABLE) ?? 0) + 1);
    }
  }
  if (entry.isArtifactPerk === true) artifactPerkEntries.push(entry);
  let tableEntries = entriesByTableAndHash.get(entry.table);
  if (!tableEntries) {
    tableEntries = new Map<number, SearchIndexEntry>();
    entriesByTableAndHash.set(entry.table, tableEntries);
  }
  tableEntries.set(entry.hash, entry);
  const existing = entryByHash.get(entry.hash);
  if (
    !existing ||
    (entry.table === INVENTORY_ITEM_TABLE && existing.table !== INVENTORY_ITEM_TABLE)
  ) {
    entryByHash.set(entry.hash, entry);
  }
  const firstTable = firstTableByHash.get(entry.hash);
  if (firstTable === undefined) {
    firstTableByHash.set(entry.hash, entry.table);
  } else if (firstTable !== entry.table) {
    let tables = coTablesByHash.get(entry.hash);
    if (!tables) {
      tables = new Set<string>([firstTable]);
      coTablesByHash.set(entry.hash, tables);
    }
    tables.add(entry.table);
  }
  if (entry.table === CATEGORY_TABLE && entry.name) {
    categoryNameMap.set(entry.hash, entry.name);
  }
}

function getIndexedEntry(table: string, hash: number): SearchIndexEntry | undefined {
  return entriesByTableAndHash.get(table)?.get(hash);
}

const searchEntryLookup: SearchEntryLookup = {
  get unnamedCount() {
    return unnamedEntryCount;
  },
  byHash(hash) {
    const tables = coTablesByHash.get(hash);
    if (!tables) {
      const entry = entryByHash.get(hash);
      return entry ? [entry] : [];
    }
    return Array.from(tables, (table) => getIndexedEntry(table, hash)!);
  },
  byTable(key) {
    if (key === getShortTableName(ARTIFACT_PERKS_TABLE).toLowerCase()) {
      return {
        entries: artifactPerkEntries,
        count: artifactPerkEntries.length,
        unnamedCount: unnamedEntriesByTable.get(ARTIFACT_PERKS_TABLE) ?? 0,
      };
    }
    let result: ReturnType<SearchEntryLookup['byTable']>;
    for (const [table, lookup] of entriesByTableAndHash) {
      if (getShortTableName(table).toLowerCase() !== key) continue;
      if (result) return undefined;
      result = {
        entries: lookup.values(),
        count: lookup.size,
        unnamedCount: unnamedEntriesByTable.get(table) ?? 0,
      };
    }
    return result ?? { entries: [], count: 0, unnamedCount: 0 };
  },
};

function appendEntries(newEntries: SearchIndexEntry[]): void {
  for (const entry of newEntries) {
    entries.push(entry);
    indexOneEntry(entry);
  }
  if (newEntries.length > 0) invalidateIndexDerivedCaches();
}

function normalizeSearchText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Derive a season number from a trait id such as `season_25` or `season25`. */
function seasonNumberFromTraits(traitIds: readonly string[] | undefined): number | undefined {
  if (!traitIds) return undefined;
  for (const trait of traitIds) {
    const match = trait.match(/(?:^|[_-])season[_-]?(\d+)$/);
    if (match) {
      const num = Number(match[1]);
      if (Number.isInteger(num) && num >= 1) return num;
    }
  }
  return undefined;
}

/** Resolve the display identity of a seasonal artifact item hash. */
function lookupArtifactIdentity(
  artifactItemHash: number,
): { hash: number; name: string; icon?: string } | undefined {
  const indexed = getIndexedEntry(INVENTORY_ITEM_TABLE, artifactItemHash);
  if (indexed?.name) {
    return {
      hash: artifactItemHash,
      name: indexed.name,
      ...(indexed.icon ? { icon: indexed.icon } : {}),
    };
  }
  const rawArtifact =
    tableDataMap.get('DestinyInventoryItemLiteDefinition')?.[String(artifactItemHash)] ??
    tableDataMap.get(INVENTORY_ITEM_TABLE)?.[String(artifactItemHash)];
  if (rawArtifact) {
    const name = asString(asRecord(rawArtifact.displayProperties)?.name);
    if (name) {
      const icon =
        asString(asRecord(rawArtifact.displayProperties)?.icon) ?? asString(rawArtifact.icon);
      return { hash: artifactItemHash, name, ...(icon ? { icon } : {}) };
    }
  }
  return undefined;
}

/** Rebuild season metadata maps from the loaded DestinySeasonDefinition data. */
function rebuildSeasonMetadata(): void {
  seasonNumberByHash.clear();
  seasonNameByNumber.clear();
  watermarkSeasonByIcon.clear();
  seasonArtifactByNumber.clear();

  const data = tableDataMap.get('DestinySeasonDefinition');
  if (data) {
    for (const [hashKey, raw] of Object.entries(data)) {
      const seasonNumber = asNumber(raw.seasonNumber);
      if (seasonNumber === undefined) continue;
      const hash = toUnsignedHash(Number(hashKey));
      seasonNumberByHash.set(hash, seasonNumber);
      if (seasonNumber > latestSeasonNumber) latestSeasonNumber = seasonNumber;

      if (seasonNumber >= 1 && !seasonNameByNumber.has(seasonNumber)) {
        const rawName = asString(asRecord(raw.displayProperties)?.name)?.trim();
        const name =
          rawName || SEASON_ALIASES[seasonNumber]?.fallbackName || `Season ${seasonNumber}`;
        if (name) seasonNameByNumber.set(seasonNumber, name);
      }

      const watermark =
        asString(asRecord(raw.displayProperties)?.iconWatermark) ?? asString(raw.iconWatermark);
      if (watermark) watermarkSeasonByIcon.set(watermark, seasonNumber);

      const artifactItemHash = asUnsigned(raw.artifactItemHash);
      if (artifactItemHash !== undefined && !seasonArtifactByNumber.has(seasonNumber)) {
        const identity = lookupArtifactIdentity(artifactItemHash);
        if (identity) seasonArtifactByNumber.set(seasonNumber, identity);
      }
    }
  }

  // Cached boots have no raw table data in memory; reconstruct names/numbers
  // from the already-indexed season definition entries so the seasons catalog
  // and `season:<name>` search keep working without a full reload.
  if (seasonNameByNumber.size === 0) {
    for (const entry of entries) {
      if (entry.table !== 'DestinySeasonDefinition' || entry.seasonNumber === undefined) continue;
      if (entry.seasonNumber >= 1 && !seasonNameByNumber.has(entry.seasonNumber)) {
        seasonNameByNumber.set(
          entry.seasonNumber,
          (entry.name && entry.name.trim()) ||
            SEASON_ALIASES[entry.seasonNumber]?.fallbackName ||
            `Season ${entry.seasonNumber}`,
        );
      }
    }
  }
}

/** Rebuild the set of hashes belonging to the active seasonal artifact. */
function rebuildArtifactHashes(): void {
  artifactItemHashes.clear();
  const data = tableDataMap.get('DestinyArtifactDefinition');
  if (!data) return;

  let activeHash: number | undefined;
  let activeIndex = -1;
  const perkHashes = new Set<number>();

  for (const [hashKey, raw] of Object.entries(data)) {
    const hash = toUnsignedHash(Number(hashKey));
    const index = asNumber(raw.index) ?? 0;
    if (index >= activeIndex) {
      activeIndex = index;
      activeHash = hash;
    }

    const tiers = raw.tiers;
    if (!Array.isArray(tiers)) continue;
    for (const tier of tiers) {
      const items = asRecord(tier)?.items;
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const itemHash = asUnsigned(asRecord(item)?.itemHash);
        if (itemHash !== undefined) perkHashes.add(itemHash);
      }
    }
  }

  if (activeHash !== undefined) artifactItemHashes.add(activeHash);
  for (const hash of perkHashes) artifactItemHashes.add(hash);
}

/** Collect canonical DIM source tags for an entry from item/source hash mappings. */
function collectSourceTagsForEntry(
  entry: SearchIndexEntry,
  d2ai: ReturnType<typeof getD2aiMappings>,
  collectibles: Record<string, Record<string, unknown>> | undefined,
): string[] | undefined {
  const tags = new Set<string>();

  const fromItem = d2ai.itemHashToSourceTags.get(entry.hash);
  if (fromItem) {
    for (const tag of fromItem) tags.add(tag);
  }

  if (entry.collectibleHash !== undefined && collectibles) {
    const collectible = collectibles[String(entry.collectibleHash)];
    const sourceHash = asUnsigned(collectible?.sourceHash);
    if (sourceHash !== undefined) {
      const fromSource = d2ai.sourceHashToSourceTags.get(sourceHash);
      if (fromSource) {
        for (const tag of fromSource) tags.add(tag);
      }
    }
  }

  if (entry.table === 'DestinyCollectibleDefinition' && collectibles) {
    const raw = collectibles[String(entry.hash)];
    const sourceHash = asUnsigned(raw?.sourceHash);
    if (sourceHash !== undefined) {
      const fromSource = d2ai.sourceHashToSourceTags.get(sourceHash);
      if (fromSource) {
        for (const tag of fromSource) tags.add(tag);
      }
    }
  }

  return tags.size > 0 ? [...tags] : undefined;
}

interface EnrichmentLookups {
  d2ai: ReturnType<typeof getD2aiMappings>;
  collectibles: Record<string, Record<string, unknown>> | undefined;
}

function currentEnrichmentLookups(): EnrichmentLookups {
  return {
    d2ai: getD2aiMappings(),
    collectibles: tableDataMap.get('DestinyCollectibleDefinition'),
  };
}

/**
 * Fill in the per-entry portions of cross-table enrichment: season number (via
 * watermark, item hash, collectible source, season hash or trait ids), crafting
 * and artifact membership, and collectible source strings. Idempotent and
 * order-independent, so it works whether the item or the referenced table
 * loads first.
 */
function enrichEntry(entry: SearchIndexEntry, lookups: EnrichmentLookups): void {
  const { d2ai, collectibles } = lookups;

  // Resolve season number in priority order (existing value wins).
  if (entry.seasonNumber === undefined && entry.iconWatermark) {
    const fromWatermark = d2ai.watermarkToSeason[entry.iconWatermark];
    if (fromWatermark !== undefined) entry.seasonNumber = fromWatermark;
  }
  if (entry.seasonNumber === undefined && entry.table === INVENTORY_ITEM_TABLE) {
    const fromItemHash = d2ai.itemHashToSeason[String(entry.hash)];
    if (fromItemHash !== undefined) entry.seasonNumber = fromItemHash;
  }
  if (entry.seasonNumber === undefined && entry.collectibleHash !== undefined && collectibles) {
    const collectible = collectibles[String(entry.collectibleHash)];
    const sourceHash = asUnsigned(collectible?.sourceHash);
    if (sourceHash !== undefined) {
      const fromSource = d2ai.sourceHashToSeason[String(sourceHash)];
      if (fromSource !== undefined) entry.seasonNumber = fromSource;
    }
  }
  if (entry.seasonNumber === undefined && entry.seasonHash !== undefined) {
    const number = seasonNumberByHash.get(entry.seasonHash);
    if (number !== undefined) entry.seasonNumber = number;
  }
  if (entry.seasonNumber === undefined) {
    const fromTrait = seasonNumberFromTraits(entry.traitIds);
    if (fromTrait !== undefined) entry.seasonNumber = fromTrait;
  }
  if (entry.seasonNumber === undefined && entry.iconWatermark) {
    const number = watermarkSeasonByIcon.get(entry.iconWatermark);
    if (number !== undefined) entry.seasonNumber = number;
  }

  if (entry.table === INVENTORY_ITEM_TABLE && d2ai.craftableHashes.has(entry.hash)) {
    entry.isCraftable = true;
  }

  if (artifactItemHashes.has(entry.hash)) entry.isArtifact = true;

  if (entry.sourceLower === undefined && entry.collectibleHash !== undefined && collectibles) {
    const collectible = collectibles[String(entry.collectibleHash)];
    const source = asString(collectible?.sourceString) ?? asString(collectible?.displaySource);
    if (source) entry.sourceLower = normalizeSearchText(source);
  }

  const sourceTags = collectSourceTagsForEntry(entry, d2ai, collectibles);
  if (sourceTags && sourceTags.length > 0) entry.sourceTags = sourceTags;
  else entry.sourceTags = undefined;
}

/**
 * Attach parent artifact metadata to an artifact perk. Requires season metadata
 * (seasonArtifactByNumber / latestSeasonNumber) to be settled first.
 */
function attachParentArtifact(entry: SearchIndexEntry): void {
  if (entry.isArtifactPerk !== true) return;
  let parent =
    entry.seasonNumber !== undefined ? seasonArtifactByNumber.get(entry.seasonNumber) : undefined;
  if (parent === undefined && artifactItemHashes.has(entry.hash)) {
    parent = seasonArtifactByNumber.get(latestSeasonNumber);
  }
  if (parent) {
    entry.parentArtifactHash = parent.hash;
    entry.parentArtifactName = parent.name;
    if (parent.icon) entry.parentArtifactIcon = parent.icon;
  }
}

/**
 * Fill in cross-table metadata on the in-memory search entries before they are
 * persisted. Runs a full pass over the index, so it is only invoked when a
 * dependency table changed (or on the first persist), never once per
 * background table.
 */
function enrichIndexedEntries(): void {
  rebuildSeasonMetadata();
  rebuildArtifactHashes();

  const lookups = currentEnrichmentLookups();
  for (const entry of entries) enrichEntry(entry, lookups);
  recomputeLatestSeasonFromEntries();

  // Second pass: attach parent artifact metadata once season numbers are settled.
  for (const entry of entries) attachParentArtifact(entry);

  syncArtifactPerksTableStatus();

  fullEnrichmentPending = false;
  indexDirty = true;
  invalidateIndexDerivedCaches();
}

/**
 * Enrich only the entries a background table just added. Used for tables that
 * have no cross-table enrichment impact, so Stage 3 never rescans all ~277k
 * entries per table.
 */
function enrichNewEntries(newEntries: readonly SearchIndexEntry[]): void {
  if (newEntries.length === 0) return;
  const lookups = currentEnrichmentLookups();
  for (const entry of newEntries) {
    enrichEntry(entry, lookups);
    if (entry.seasonNumber !== undefined && entry.seasonNumber > latestSeasonNumber) {
      latestSeasonNumber = entry.seasonNumber;
    }
  }
  for (const entry of newEntries) attachParentArtifact(entry);
  addArtifactPerksToStatus(newEntries);
}

function recomputeLatestSeasonFromEntries(): void {
  latestSeasonNumber = 0;
  for (const entry of entries) {
    if (entry.seasonNumber !== undefined && entry.seasonNumber > latestSeasonNumber) {
      latestSeasonNumber = entry.seasonNumber;
    }
  }
  for (const seasonNumber of seasonNameByNumber.keys()) {
    if (seasonNumber > latestSeasonNumber) latestSeasonNumber = seasonNumber;
  }
}

function setArtifactPerksTableStatus(count: number): void {
  tableStatuses.set(ARTIFACT_PERKS_TABLE, {
    name: ARTIFACT_PERKS_TABLE,
    shortName: 'Artifact Perks',
    group: 'primary',
    count,
    loaded: true,
    loading: false,
    indexed: true,
    hasFullData: true,
  });
}

/** Maintain the virtual ArtifactPerks table status from the indexed entries. */
function syncArtifactPerksTableStatus(): void {
  let count = 0;
  for (const entry of entries) {
    if (entry.isArtifactPerk === true) count += 1;
  }
  setArtifactPerksTableStatus(count);
}

/** Fold freshly indexed entries into the ArtifactPerks count without a rescan. */
function addArtifactPerksToStatus(newEntries: readonly SearchIndexEntry[]): void {
  let added = 0;
  for (const entry of newEntries) {
    if (entry.isArtifactPerk === true) added += 1;
  }
  if (added === 0) return;
  const status = tableStatuses.get(ARTIFACT_PERKS_TABLE);
  if (!status) {
    syncArtifactPerksTableStatus();
    return;
  }
  setArtifactPerksTableStatus(status.count + added);
}

/**
 * Ensure every indexed entry has current cross-table metadata. At most one full
 * pass runs per enrichment dependency change.
 */
function ensureIndexEnriched(): void {
  if (!fullEnrichmentPending) return;
  enrichIndexedEntries();
}

/**
 * Coalesce async writes into at most one in-flight run while still starting a
 * fresh run for every call made after the previous run settled.
 *
 * The in-flight slot is filled before the write body can run (the body starts
 * on a microtask) and is cleared only when it still points at that run. Clearing
 * it from a synchronous `finally` inside the run meant an already-clean run
 * (which never awaited) cleared the slot *before* it was assigned, pinning a
 * settled promise in the slot forever: every later persist then resolved
 * without touching IndexedDB, so `Ready · 98/98` could be shown while only the
 * Stage 2 snapshot was durable and a reload had to re-index 83 tables.
 */
export function createCoalescedWriter(write: () => Promise<void>): () => Promise<void> {
  let inFlight: Promise<void> | null = null;
  return () => {
    if (inFlight) return inFlight;
    const run = Promise.resolve().then(write);
    inFlight = run;
    const clear = (): void => {
      if (inFlight === run) inFlight = null;
    };
    void run.then(clear, clear);
    return run;
  };
}

/**
 * Write the in-memory search index to IndexedDB. Concurrent callers share the
 * in-flight write, and the loop re-runs if entries changed mid-write, so at
 * most one structured clone/write is ever in flight.
 */
const runSearchIndexWrite = createCoalescedWriter(async () => {
  try {
    while (indexDirty || fullEnrichmentPending) {
      ensureIndexEnriched();
      indexDirty = false;
      const committed = await putSearchIndex(state.locale, state.versionSignature, {
        entries,
        indexedTables: [...indexedTables],
        schemaVersion: SEARCH_INDEX_SCHEMA_VERSION,
      });
      if (!committed) {
        // Keep the index dirty so the next flush retries the snapshot instead
        // of reporting `ready` for a write that never reached IndexedDB.
        indexDirty = true;
        return;
      }
      lastPersistAt = Date.now();
      tablesSincePersist = 0;
    }
  } catch (error) {
    indexDirty = true;
    console.error('[manifest] Failed to write the search index:', error);
  }
});

async function persistSearchIndex(): Promise<void> {
  await runSearchIndexWrite();
}

/**
 * Force a committed snapshot of the current search index. Every transition to
 * `phase: 'ready'` goes through this so a reload immediately afterwards boots
 * from the full cache rather than resuming background indexing.
 */
async function flushSearchIndex(): Promise<void> {
  for (let attempt = 0; attempt < SEARCH_INDEX_PERSIST_ATTEMPTS; attempt += 1) {
    await persistSearchIndex();
    if (!indexDirty && !fullEnrichmentPending) return;
  }
  console.error('[manifest] Search index still has unpersisted changes after flushing');
}

/**
 * Stage 3 batching: write after every `SEARCH_INDEX_PERSIST_TABLE_BATCH` tables
 * or once `SEARCH_INDEX_PERSIST_INTERVAL_MS` elapsed; otherwise leave the dirty
 * index for the next batch or the final flush. Outside background indexing a
 * single user-triggered table load persists immediately.
 */
async function maybePersistSearchIndex(): Promise<void> {
  if (
    isBackgroundIndexing() &&
    !shouldFlushSearchIndex(tablesSincePersist, lastPersistAt, Date.now())
  ) {
    return;
  }
  await persistSearchIndex();
}

function getOrCreateTableStatus(table: string): TableStatus {
  let status = tableStatuses.get(table);
  if (!status) {
    status = {
      name: table,
      shortName: getShortTableName(table),
      group: getTableGroup(table),
      count: 0,
      loaded: false,
      loading: false,
      indexed: false,
      hasFullData: false,
    };
    tableStatuses.set(table, status);
  }
  return status;
}

function resetEngineState(): void {
  manifestGeneration += 1;
  activeDeepSearch?.abort();
  deepSearchCache = undefined;
  fullItemReferenceIndex = undefined;
  fullItemWaiters.clear();
  rawCoverageGeneration = 0;
  entryDatesLoadGeneration += 1;
  decodedEntryDates = undefined;
  entryDatesPromise = undefined;
  entryDatesStatus = 'idle';
  entryDateLookupCache = undefined;
  entries = [];
  indexedTables.clear();
  entriesByTableAndHash.clear();
  entryByHash.clear();
  firstTableByHash.clear();
  coTablesByHash.clear();
  unnamedEntriesByTable.clear();
  artifactPerkEntries.length = 0;
  unnamedEntryCount = 0;
  tableStatuses.clear();
  tableDataMap.clear();
  tableDataBytes.clear();
  persistedRawTables.clear();
  retainedRawTableBytes = 0;
  fullItemLru.clear();
  categoryNameMap.clear();
  subtitleStringPool.clear();
  subtitleLowerStringPool.clear();
  descriptionStringPool.clear();
  sourceStringPool.clear();
  loadingPromises.clear();
  reverseReferenceBlooms.clear();
  tableReferenceIndexes.clear();
  fullItemCount = 0;
  fullEnrichmentPending = true;
  indexDirty = false;
  tablesSincePersist = 0;
  lastPersistAt = 0;
  invalidateIndexDerivedCaches();
}

function applyCachedState(
  meta: ManifestMeta,
  cached: SearchIndexCache,
): void {
  resetEngineState();
  state.version = meta.version;
  state.versionSignature = meta.versionSignature;
  state.componentPaths = meta.componentPaths;
  state.fromCache = true;
  state.initialized = true;
  entries = cached.entries;
  for (const entry of entries) internEntryStrings(entry);
  for (const table of cached.indexedTables) indexedTables.add(table);
  rebuildEntryLookups();
  recomputeLatestSeasonFromEntries();
  for (const table of Object.keys(meta.componentPaths)) getOrCreateTableStatus(table);
  for (const table of cached.indexedTables) getOrCreateTableStatus(table);
  // Indexed tables are fully restored from IndexedDB, so they must report as
  // loaded with their real entry counts. Leaving them unloaded is what made a
  // cache boot show 0/98 tables and a download icon on every row.
  for (const cachedTable of deriveCachedTableStatuses(
    meta.componentPaths,
    cached.indexedTables,
    cached.entries,
  )) {
    const status = getOrCreateTableStatus(cachedTable.name);
    status.indexed = cachedTable.indexed;
    status.loaded = cachedTable.loaded;
    status.loading = false;
    status.count = cachedTable.count;
  }
  syncArtifactPerksTableStatus();
  // The cached snapshot was written after a full enrichment pass by the prior
  // session, so no re-enrichment is needed until a dependency table changes.
  fullEnrichmentPending = false;
  indexDirty = false;
  tablesSincePersist = 0;
  lastPersistAt = Date.now();
}

export interface CachedTableState {
  name: string;
  count: number;
  indexed: boolean;
  loaded: boolean;
}

/**
 * Derive the per-table status for an IndexedDB cache boot.
 *
 * Search index entries carry the canonical table name (Lite inventory entries
 * are folded into DestinyInventoryItemDefinition), so counts must be tallied
 * through `canonicalTableName`, not the raw indexed table list. The Lite and
 * full inventory tables describe the same definitions, so indexing either one
 * makes both statuses loaded with the canonical entry count.
 */
export function deriveCachedTableStatuses(
  componentPaths: Readonly<Record<string, string>>,
  cachedIndexedTables: readonly string[],
  cachedEntries: readonly SearchIndexEntry[],
): CachedTableState[] {
  const countsByTable = new Map<string, number>();
  for (const entry of cachedEntries) {
    const canonical = canonicalTableName(entry.table);
    countsByTable.set(canonical, (countsByTable.get(canonical) ?? 0) + 1);
  }

  const cachedTables = new Set<string>();
  for (const table of cachedIndexedTables) cachedTables.add(table);
  if (
    cachedTables.has(INVENTORY_ITEM_TABLE) ||
    cachedTables.has(INVENTORY_ITEM_LITE_TABLE)
  ) {
    cachedTables.add(INVENTORY_ITEM_TABLE);
    cachedTables.add(INVENTORY_ITEM_LITE_TABLE);
  }

  const tableNames = new Set<string>(Object.keys(componentPaths));
  for (const table of cachedIndexedTables) tableNames.add(table);

  const statuses: CachedTableState[] = [];
  for (const table of tableNames) {
    if (!cachedTables.has(table)) continue;
    statuses.push({
      name: table,
      count: countsByTable.get(table) ?? countsByTable.get(canonicalTableName(table)) ?? 0,
      indexed: true,
      loaded: true,
    });
  }
  return statuses;
}

/**
 * Cache boots restore item summaries only; the full-item buckets live in a
 * separate IndexedDB store. Verify them asynchronously so the canonical
 * inventory table reports `hasFullData` accurately without delaying the
 * instant cache boot.
 */
async function refreshCachedFullItemStatus(): Promise<void> {
  if (!state.componentPaths[INVENTORY_ITEM_TABLE]) return;
  const status = getOrCreateTableStatus(INVENTORY_ITEM_TABLE);
  if (status.hasFullData || status.loading) return;
  const generation = manifestGeneration;
  const count = await getFullItemCompletion(state.locale, state.versionSignature);
  if (count === undefined || generation !== manifestGeneration || status.hasFullData || status.loading) return;
  status.hasFullData = true;
  status.loaded = true;
  status.count = count;
  emitStatus();
  emitTables();
}

// ---------------------------------------------------------------------------
// Init / loading
// ---------------------------------------------------------------------------

type ArchiveSource = Extract<ManifestSource, { kind: 'archive' }>;

/** Archive metas to retain alongside the active one on an archive boot. */
const ARCHIVE_BOOT_KEEP_VERSIONS = 2;
/** Archive metas to retain when pruning during a live boot. */
const LIVE_BOOT_KEEP_ARCHIVE_VERSIONS = 2;

async function init(
  localeInput: string,
  apiKey?: string,
  forceRefresh = false,
  source?: ManifestSource,
): Promise<ManifestStatus> {
  initGeneration += 1;
  if (source?.kind === 'archive') {
    return initArchive(source, localeInput, forceRefresh);
  }
  return initLive(localeInput, apiKey, forceRefresh);
}

/** Keep the live version plus recent archive versions in IndexedDB. */
async function pruneCacheForLive(locale: string, liveSignature: string): Promise<void> {
  const keep = new Set<string>(await pruneArchiveMetas(locale, LIVE_BOOT_KEEP_ARCHIVE_VERSIONS));
  keep.add(liveSignature);
  await purgeOldVersions(locale, keep);
}

/** Keep the live version plus the active archive and one other recent archive. */
async function pruneCacheForArchive(locale: string, activeSignature: string): Promise<void> {
  const keep = new Set<string>(await pruneArchiveMetas(locale, ARCHIVE_BOOT_KEEP_VERSIONS));
  const liveMeta = await getMeta(locale);
  if (liveMeta?.versionSignature) keep.add(liveMeta.versionSignature);
  keep.add(activeSignature);
  await purgeOldVersions(locale, keep);
}

async function initLive(
  localeInput: string,
  apiKey: string | undefined,
  forceRefresh: boolean,
): Promise<ManifestStatus> {
  const locale = localeInput as BungieLocale;
  state.locale = locale;
  state.apiKey = apiKey;
  state.error = undefined;
  state.sourceKind = 'live';
  state.versionIndex = undefined;
  state.versionId = undefined;
  state.versionDate = undefined;

  // Stage 1: boot instantly from cache if available.
  if (!forceRefresh) {
    const meta = await getMeta(locale);
    const cached = meta ? await getSearchIndex(locale, meta.versionSignature) : undefined;
    const cachedIsCurrent = cached?.schemaVersion === SEARCH_INDEX_SCHEMA_VERSION;
    if (meta && cachedIsCurrent) {
      applyCachedState(meta, cached);
      state.sourceKind = 'live';
      state.versionIndex = undefined;
      state.versionId = undefined;
      state.versionDate = undefined;
      // Full inventory buckets are stored separately from the search index;
      // verify them in the background so cached boots stay instant.
      void refreshCachedFullItemStatus();
      state.phase = 'ready';
      emitStatus(true);
      emitTables(true);
      emitCatalog();
      scheduleTextSearchIndexWarmup();
      void backgroundUpdateCheck();
      void refreshD2aiMappingsFromRemote().then((updated) => {
        if (updated) {
          enrichIndexedEntries();
          emitCatalog();
          void persistSearchIndex();
        }
      });
      // Resume background indexing for tables a prior visit did not finish.
      void resumeBackgroundIndexing();
      return currentStatus();
    }
  }

  // Stage 2: cold boot / forced refresh.
  resetEngineState();
  state.phase = 'fetching-index';
  state.currentTable = undefined;
  emitStatus(true);

  const index = await fetchManifestIndex(locale, apiKey);
  const paths = index.Response.jsonWorldComponentContentPaths[locale] ?? {};
  const version = index.Response.version;
  const versionSignature = computeVersionSignature(paths);

  await putMeta(locale, {
    version,
    versionSignature,
    componentPaths: paths,
    fetchedAt: Date.now(),
  });
  await pruneCacheForLive(locale, versionSignature);

  state.version = version;
  state.versionSignature = versionSignature;
  state.componentPaths = paths;
  state.fromCache = false;
  state.initialized = true;

  for (const table of Object.keys(paths)) getOrCreateTableStatus(table);

  state.phase = 'loading-core';
  emitStatus(true);
  emitTables(true);

  // Item categories are required for search filtering, so load them up front.
  const coreTables = [...CORE_BOOT_TABLES];
  if (!coreTables.includes(CATEGORY_TABLE)) coreTables.push(CATEGORY_TABLE);
  await loadTablesInParallel(coreTables, 4);

  // Persist before flipping to `ready`: a reload the instant the UI says Ready
  // must read this snapshot back, not an older one.
  await flushSearchIndex();
  state.phase = 'ready';
  emitStatus(true);
  emitTables(true);
  emitCatalog();

  // Future-proof the mappings with a non-blocking remote refresh.
  void refreshD2aiMappingsFromRemote().then((updated) => {
    if (updated) {
      enrichIndexedEntries();
      emitCatalog();
      void persistSearchIndex();
    }
  });

  // Stage 3: background secondary + remaining-table indexing.
  state.phase = 'indexing-secondary';
  emitStatus(true);
  void (async () => {
    try {
      await loadTablesInParallel(SECONDARY_INDEX_TABLES, 4);
      emitCatalog();
      await indexRemainingTables();
    } finally {
      // Always leave a durable, fully enriched index before reporting ready.
      await flushSearchIndex();
      state.phase = 'ready';
      state.currentTable = undefined;
      emitStatus(true);
      emitTables(true);
      emitCatalog();
      scheduleTextSearchIndexWarmup();
    }
  })();

  return currentStatus();
}

async function initArchive(
  source: ArchiveSource,
  localeInput: string,
  forceRefresh: boolean,
): Promise<ManifestStatus> {
  if (localeInput !== 'en') {
    throw new Error('Archived manifests are only available in English.');
  }
  const locale: BungieLocale = 'en';
  const versionId = source.versionId;
  if (typeof versionId !== 'string' || versionId.length === 0) {
    throw new Error('An archived manifest version id is required.');
  }
  const signature = archiveVersionSignature(versionId);
  const metaKey = archiveMetaKey(locale, versionId);

  // Resolve the descriptor *before* touching the active engine state. An
  // invalid/unreachable archive must never wipe the manifest that is in use.
  const rawCachedMeta = await getMeta(locale, metaKey);
  const cachedMeta =
    rawCachedMeta?.versionSignature === signature ? rawCachedMeta : undefined;
  const rawCachedIndex = cachedMeta
    ? await getSearchIndex(locale, cachedMeta.versionSignature)
    : undefined;
  const cachedIndex =
    rawCachedIndex?.schemaVersion === SEARCH_INDEX_SCHEMA_VERSION ? rawCachedIndex : undefined;

  let descriptor: ArchiveManifestDescriptor;
  if (cachedMeta && !forceRefresh) {
    descriptor = {
      versionId,
      version: cachedMeta.version,
      componentPaths: cachedMeta.componentPaths,
    };
  } else {
    // Throws on invalid/unreachable descriptors while the active engine state
    // is still untouched; the init request fails cleanly in that case.
    descriptor = await fetchArchiveManifest(versionId, { forceRefresh });
  }

  // From here on the archive manifest is validated; it is now safe to replace
  // the active engine state.
  state.locale = locale;
  // Never leak the Bungie API key to the archive host: table fetches are
  // header-free, and the key is not needed for archived manifests at all.
  state.apiKey = undefined;
  state.error = undefined;
  state.sourceKind = 'archive';
  state.versionIndex = source.versionIndex;
  state.versionId = versionId;
  state.versionDate = source.date;

  const useCachedIndex = Boolean(cachedMeta && cachedIndex && !forceRefresh);
  if (useCachedIndex && cachedMeta && cachedIndex) {
    applyCachedState(cachedMeta, cachedIndex);
    state.sourceKind = 'archive';
    state.versionIndex = source.versionIndex;
    state.versionId = versionId;
    state.versionDate = source.date;
    state.version = descriptor.version;
    state.componentPaths = descriptor.componentPaths;

    // Refresh the recency stamp so pruning always keeps the active archive.
    await putMeta(
      locale,
      {
        version: descriptor.version,
        versionSignature: signature,
        componentPaths: descriptor.componentPaths,
        fetchedAt: Date.now(),
      },
      metaKey,
    );
    await pruneCacheForArchive(locale, signature);

    state.phase = 'ready';
    emitStatus(true);
    emitTables(true);
    emitCatalog();
    scheduleTextSearchIndexWarmup();
    void refreshCachedFullItemStatus();
    // Resume indexing for secondary tables a prior archive visit did not finish.
    // The shared pipeline never loads the full inventory table here.
    void resumeBackgroundIndexing();
    return currentStatus();
  }

  resetEngineState();
  state.version = descriptor.version;
  state.versionSignature = signature;
  state.componentPaths = { ...descriptor.componentPaths };
  state.fromCache = false;
  state.initialized = true;
  state.currentTable = undefined;
  state.phase = 'loading-core';

  for (const table of Object.keys(state.componentPaths)) getOrCreateTableStatus(table);
  emitStatus(true);
  emitTables(true);

  await putMeta(
    locale,
    {
      version: descriptor.version,
      versionSignature: signature,
      componentPaths: state.componentPaths,
      fetchedAt: Date.now(),
    },
    metaKey,
  );
  await pruneCacheForArchive(locale, signature);

  // Older versions may lack newer tables: only request paths that exist.
  const coreTables: string[] = CORE_BOOT_TABLES.filter(
    (table) => state.componentPaths[table] !== undefined,
  );
  if (state.componentPaths[CATEGORY_TABLE] && !coreTables.includes(CATEGORY_TABLE)) {
    coreTables.push(CATEGORY_TABLE);
  }
  const failedCoreTables = await loadTablesInParallel(coreTables, 4);
  // The App rolls back to the previous manifest when an archive boot rejects.
  // Never report a half-reset engine as ready: a missing core table produces a
  // searchable-looking archive with no searchable definitions.
  if (failedCoreTables.length > 0) {
    const names = failedCoreTables.slice(0, 3).join(', ');
    throw new Error(
      `archived manifest core tables failed to load (${names}${failedCoreTables.length > 3 ? ', …' : ''})`,
    );
  }
  if (entryByHash.size === 0) {
    throw new Error('archived manifest contains no core definitions');
  }

  await flushSearchIndex();
  state.phase = 'ready';
  emitStatus(true);
  emitTables(true);
  emitCatalog();

  // Archive descriptors are historical and immutable; no Bungie update check.
  void refreshD2aiMappingsFromRemote().then((updated) => {
    if (updated) {
      enrichIndexedEntries();
      emitCatalog();
      void persistSearchIndex();
    }
  });

  state.phase = 'indexing-secondary';
  emitStatus(true);
  const secondaryTables = SECONDARY_INDEX_TABLES.filter(
    (table) => state.componentPaths[table] !== undefined,
  );
  void (async () => {
    try {
      await loadTablesInParallel(secondaryTables, 4);
      emitCatalog();
      await indexRemainingTables();
    } finally {
      await flushSearchIndex();
      state.phase = 'ready';
      state.currentTable = undefined;
      emitStatus(true);
      emitTables(true);
      emitCatalog();
      scheduleTextSearchIndexWarmup();
    }
  })();

  return currentStatus();
}

function archiveSourceActive(): boolean {
  return state.sourceKind === 'archive';
}

async function backgroundUpdateCheck(): Promise<void> {
  if (archiveSourceActive()) return;
  const generation = initGeneration;
  const result = await checkForUpdates();
  // The user may have switched manifests while the check was in flight. Never
  // start a hidden Live rebuild over an archive boot that already began.
  if (result.hasUpdate && generation === initGeneration && !archiveSourceActive()) {
    // Seamlessly rebuild with the newer manifest in the background.
    void init(state.locale, state.apiKey, true);
  }
}

/** Tables handled by the streaming full-item loader rather than the JSON path. */
const FULL_ITEM_TABLES = new Set<string>([
  INVENTORY_ITEM_TABLE,
  INVENTORY_ITEM_LITE_TABLE,
]);

/** Tables in componentPaths that are not yet indexed (and not full-item tables). */
function computeRemainingTables(): string[] {
  const remaining: string[] = [];
  for (const table of Object.keys(state.componentPaths)) {
    if (indexedTables.has(table)) continue;
    if (FULL_ITEM_TABLES.has(table)) continue;
    remaining.push(table);
  }
  return remaining;
}

/** Stage 3: cache + index every remaining manifest table in the background. */
async function indexRemainingTables(): Promise<void> {
  const remaining = computeRemainingTables();
  if (remaining.length === 0) return;
  await loadTablesInParallel(remaining, 4);
  await flushSearchIndex();
  emitCatalog();
}

/** Resume Stage 3 on a cached boot when a prior visit stopped partway through. */
async function resumeBackgroundIndexing(): Promise<void> {
  if (computeRemainingTables().length === 0) return;
  state.phase = 'indexing-secondary';
  emitStatus(true);
  try {
    await indexRemainingTables();
  } finally {
    // Flush any batched writes before the UI reports a completed index.
    await flushSearchIndex();
    state.phase = 'ready';
    state.currentTable = undefined;
    emitStatus(true);
    emitTables(true);
    emitCatalog();
    scheduleTextSearchIndexWarmup();
  }
}

async function loadTablesInParallel(
  tables: readonly string[],
  concurrency: number,
): Promise<string[]> {
  const queue = [...tables];
  const workerCount = Math.max(1, Math.min(concurrency, queue.length));
  const workers: Promise<void>[] = [];
  const failed: string[] = [];
  for (let i = 0; i < workerCount; i++) {
    workers.push(
      (async () => {
        for (;;) {
          const next = queue.shift();
          if (next === undefined) return;
          try {
            await loadTable(next);
          } catch (error) {
            console.error(`Failed to load ${next}:`, error);
            failed.push(next);
          }
        }
      })(),
    );
  }
  await Promise.all(workers);
  return failed;
}

async function loadTable(table: string, explicit = false): Promise<void> {
  if (table === ARTIFACT_PERKS_TABLE) return;
  const status = getOrCreateTableStatus(table);
  if (status.hasFullData) {
    if (FULL_ITEM_TABLES.has(table) || getRetainedRawTable(table)) return;
    // A raw secondary table can be marked loaded after its in-memory copy was
    // evicted. Restore the durable copy before deciding the load is complete.
    if (await getRawTableFromCache(table)) return;
  }
  const inFlight = loadingPromises.get(table);
  if (inFlight) {
    await inFlight;
    return;
  }
  status.loading = true;
  emitTables();
  const promise = doLoadTable(table, explicit);
  loadingPromises.set(table, promise);
  try {
    await promise;
  } finally {
    if (loadingPromises.get(table) === promise) loadingPromises.delete(table);
    status.loading = false;
    emitTables(explicit);
  }
}

async function doLoadTable(table: string, explicit: boolean): Promise<void> {
  const generation = manifestGeneration;
  const { locale, versionSignature } = state;
  const status = getOrCreateTableStatus(table);
  const path = state.componentPaths[table];
  if (!path) throw new Error(`No component path for table ${table}`);

  if (table === INVENTORY_ITEM_TABLE) {
    state.currentTable = table;
    emitStatus();
    // Full inventory data lives in per-item IndexedDB buckets. If those
    // buckets are already cached, never re-download the (very large) table.
    const cachedCount = await getFullItemCompletion(locale, versionSignature);
    if (generation !== manifestGeneration) return;
    if (cachedCount !== undefined) {
      status.loaded = true;
      status.hasFullData = true;
      status.indexed =
        indexedTables.has(table) || indexedTables.has(INVENTORY_ITEM_LITE_TABLE);
      status.count = cachedCount;
      state.currentTable = undefined;
    } else {
      const res = await fetchComponentResponse(path);
      if (generation !== manifestGeneration) return;
      if (!res.body) throw new Error(`No response body for ${table}`);
      const complete = await streamIntoBuckets(res.body);
      if (generation !== manifestGeneration) return;
      status.loaded ||= complete;
      status.hasFullData = complete;
      status.count = fullItemCount;
      status.indexed =
        indexedTables.has(table) || indexedTables.has(INVENTORY_ITEM_LITE_TABLE);
      state.currentTable = undefined;
    }
  } else {
    state.currentTable = table;
    emitStatus();
    // The table store is keyed by manifest version signature: reuse a table
    // already on disk instead of re-downloading it from Bungie. Cache boots
    // restore only the search summaries, so this is the hot path for loading
    // raw definitions of a table that is already indexed.
    let data = await getTableData(locale, versionSignature, table);
    if (generation !== manifestGeneration) return;
    let persisted = data !== undefined;
    if (!data) {
      data = await fetchComponentJson(path);
      if (generation !== manifestGeneration) return;
      await putTableData(locale, versionSignature, table, data);
      // The IndexedDB wrapper degrades silently when unavailable. Only make
      // newly fetched data evictable when the browser exposes a backing store;
      // cache reads are independently confirmed by getTableData above.
      persisted = typeof indexedDB !== 'undefined';
    }
    if (generation !== manifestGeneration) return;
    rawCoverageGeneration += 1;
    reverseReferenceCache.clear();
    retainRawTable(table, data, persisted);
    status.loaded = true;
    status.hasFullData = true;
    let entryCount = 0;
    for (const hashKey in data) {
      if (Object.prototype.hasOwnProperty.call(data, hashKey)) entryCount += 1;
    }
    status.count = entryCount;
    state.currentTable = undefined;

    const enrichmentDependency = isEnrichmentDependencyTable(table);
    let indexedNewTable = false;
    if (!indexedTables.has(table)) {
      const newEntries = buildEntries(table, data);
      appendEntries(newEntries);
      indexedTables.add(table);
      status.indexed = true;
      indexedNewTable = true;
      indexDirty = true;
      if (enrichmentDependency) {
        // Dependency data just landed: one full pass makes it visible to every
        // entry, and the coalesced persist below flushes it.
        fullEnrichmentPending = true;
      } else {
        // Tables with no cross-table impact only need their own new entries
        // enriched, avoiding a full ~277k-entry rescan per table.
        enrichNewEntries(newEntries);
      }
      // Collectible-derived source tags + source counts become available the
      // moment collectibles land, so refresh the filter catalog immediately.
      if (table === 'DestinyCollectibleDefinition') emitCatalog();
    } else {
      status.indexed = true;
      if (enrichmentDependency) {
        // Raw data for an already-indexed dependency table can unlock more
        // cross-table metadata for entries indexed earlier.
        fullEnrichmentPending = true;
        indexDirty = true;
      }
    }

    if (indexedNewTable || enrichmentDependency) {
      if (indexedNewTable) tablesSincePersist += 1;
      await maybePersistSearchIndex();
    }
  }
  emitTables(explicit);
  emitStatus(explicit);
}

function buildEntries(
  table: string,
  data: Record<string, Record<string, unknown>>,
): SearchIndexEntry[] {
  const out: SearchIndexEntry[] = [];
  for (const hashKey in data) {
    if (!Object.prototype.hasOwnProperty.call(data, hashKey)) continue;
    const raw = data[hashKey]!;
    const entry = extractTableEntrySummary(table, hashKey, raw);
    internEntryStrings(entry);
    out.push(entry);
  }
  return out;
}

/** Reject a clean EOF inside the inventory object, including after a complete item. */
export function requireCompleteInventoryBody(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let depth = 0;
  let started = false;
  let inString = false;
  let escaped = false;
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      for (const byte of chunk) {
        if (started && depth === 0) {
          if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) {
            throw new Error('Unexpected data after full inventory object');
          }
          continue;
        }
        if (inString) {
          if (escaped) escaped = false;
          else if (byte === 0x5c) escaped = true;
          else if (byte === 0x22) inString = false;
        } else if (byte === 0x7b) {
          depth += 1;
          started = true;
        } else if (byte === 0x7d) {
          depth -= 1;
        } else if (byte === 0x22) {
          inString = true;
        }
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (!started || depth !== 0 || inString) throw new Error('Incomplete full inventory data');
    },
  }));
}

function fullInventoryKey(locale: string, version: string): string {
  return `${locale}:${version}`;
}

async function streamIntoBuckets(body: ReadableStream<Uint8Array>): Promise<boolean> {
  const locale = state.locale;
  const signature = state.versionSignature;
  const generation = manifestGeneration;
  const cachedHashes = await getCachedFullItemHashes(locale, signature);
  const references = createReferencePostings();
  let pending: Array<readonly [number, string]> = [];
  let pendingBytes = 0;
  let writesSucceeded = true;

  const flush = async (): Promise<void> => {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    pendingBytes = 0;
    const written = await putFullItemEntries(locale, signature, batch);
    writesSucceeded &&= written;
  };

  const count = await streamTopLevelJsonObject(
    requireCompleteInventoryBody(body),
    async (batch) => {
      if (generation !== manifestGeneration) throw new Error('Manifest changed during inventory download');
      for (const [key, raw] of batch) {
        const parsedKey = Number(key);
        if (!Number.isSafeInteger(parsedKey) || Math.abs(parsedKey) > 0xffff_ffff) {
          throw new Error('Invalid full inventory hash');
        }
        const hash = toUnsignedHash(parsedKey);
        const parsed = asRecord(JSON.parse(raw));
        if (!parsed || Array.isArray(parsed)) throw new Error('Invalid full inventory definition');
        references.add(hash, parsed);
        const waiters = fullItemWaiters.get(hash);
        if (waiters && waiters.length > 0) {
          fullItemWaiters.delete(hash);
          setLru(hash, parsed);
          for (const resolve of waiters) resolve(parsed);
        }
        // Existing records use the same immutable manifest version signature.
        if (!cachedHashes.has(hash)) {
          pending.push([hash, raw]);
          pendingBytes += utf8ByteLength(raw);
        }
      }
      if (pending.length >= STREAM_FLUSH_ENTRIES || pendingBytes >= STREAM_FLUSH_BYTES) {
        await flush();
      }
    },
    500,
  );

  if (generation !== manifestGeneration) return false;
  await flush();
  if (generation !== manifestGeneration) return false;
  const complete = writesSucceeded && await markFullItemsComplete(locale, signature, count);
  if (generation !== manifestGeneration) return false;
  fullItemCount = count;
  if (complete) {
    rawCoverageGeneration += 1;
    reverseReferenceCache.clear();
    const index = references.pack();
    fullItemReferenceIndex = {
      key: fullInventoryKey(locale, signature),
      promise: Promise.resolve(index),
    };
    void putFullItemReferenceIndex(locale, signature, index);
  }
  return complete;
}

/** Count TextEncoder-compatible UTF-8 bytes without allocating an encoded copy. */
function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        // TextEncoder replaces an unpaired surrogate with U+FFFD.
        bytes += 3;
      }
    } else {
      // Includes unpaired low surrogates, also replaced by U+FFFD.
      bytes += 3;
    }
  }
  return bytes;
}

async function loadAllTables(): Promise<void> {
  loadAllInProgress = true;
  // `ready` must mean "the cache I just read is durable". While this
  // user-triggered load changes the index, report the busy phase and only
  // return to `ready` after the final flush commits.
  const wasReady = state.phase === 'ready';
  if (wasReady) {
    state.phase = 'indexing-secondary';
    emitStatus(true);
  }
  try {
    const all = Object.keys(state.componentPaths);
    const remaining = all.filter((table) => !getOrCreateTableStatus(table).loaded);
    await loadTablesInParallel(remaining, 4);
    emitCatalog();
  } finally {
    loadAllInProgress = false;
    await flushSearchIndex();
    if (wasReady) {
      state.phase = 'ready';
      state.currentTable = undefined;
      scheduleTextSearchIndexWarmup();
    }
    emitStatus(true);
    emitTables(true);
  }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function scheduleTextSearchIndexWarmup(): void {
  const generation = indexGeneration;
  const start = (): void => {
    if (generation !== indexGeneration || !state.initialized) return;
    void prepareTextSearchIndex(entries).catch((error: unknown) => {
      console.error('[manifest] Failed to prepare the text search index:', error);
    });
  };
  const idleWindow = globalThis as typeof globalThis & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  };
  if (typeof idleWindow.requestIdleCallback === 'function') {
    idleWindow.requestIdleCallback(start, { timeout: 1_000 });
  } else {
    setTimeout(start, 0);
  }
}

async function fetchEntryDates(): Promise<DecodedEntryDates | undefined> {
  const generation = entryDatesLoadGeneration;
  entryDatesStatus = 'loading';
  try {
    let url = '/api/history/entry-dates';
    try {
      const index = await fetchHistoryVersionsIndex();
      const latestVersionIndex = index.versions.reduce(
        (maximum, version) => Math.max(maximum, version.i),
        0,
      );
      if (index.versions.length > 0) {
        const revision = getHistoryRevision(index);
        const params = new URLSearchParams({ v: String(latestVersionIndex) });
        if (revision) params.set('rev', revision);
        url = `${url}?${params.toString()}`;
      }
    } catch {
      // Older deployments may publish entry dates without a versions index.
      // Retry the unkeyed endpoint below rather than failing search.
    }

    const decoded = await fetchEntryDatePayload(url);
    if (generation !== entryDatesLoadGeneration) return undefined;
    decodedEntryDates = decoded;
    entryDateLookupCache = undefined;
    entryDatesStatus = 'ready';
    // A search may have been cached while this lazy load was in flight.
    searchPageCache = undefined;
    return decoded;
  } catch {
    if (generation === entryDatesLoadGeneration) {
      entryDatesStatus = 'unavailable';
    }
    return undefined;
  }
}

export async function fetchEntryDatePayload(url: string): Promise<DecodedEntryDates> {
  if (typeof DecompressionStream === 'function') {
    try {
      const compressed = await fetch(`${url}${url.includes('?') ? '&' : '?'}fmt=gz`);
      if (compressed.ok && compressed.body) {
        const stream = compressed.body.pipeThrough(new DecompressionStream('gzip'));
        return decodeEntryDates(await new Response(stream).arrayBuffer());
      }
    } catch {
      // Older deployments can return raw bytes for the compressed URL.
    }
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Entry dates request failed (${response.status})`);
  return decodeEntryDates(await response.arrayBuffer());
}

function loadEntryDates(): Promise<DecodedEntryDates | undefined> {
  if (decodedEntryDates) return Promise.resolve(decodedEntryDates);
  if (entryDatesStatus === 'unavailable') return Promise.resolve(undefined);
  if (!entryDatesPromise) {
    const request = fetchEntryDates();
    entryDatesPromise = request;
    void request.finally(() => {
      if (entryDatesPromise === request) entryDatesPromise = undefined;
    });
  }
  return entryDatesPromise;
}

function getEntryDateLookup(
  decoded: DecodedEntryDates | undefined,
): Map<SearchIndexEntry, EntryDateRecord> | undefined {
  if (!decoded) return undefined;
  if (
    entryDateLookupCache?.generation === indexGeneration &&
    entryDateLookupCache.decoded === decoded
  ) {
    return entryDateLookupCache.entries;
  }
  const lookup = new Map<SearchIndexEntry, EntryDateRecord>();
  for (const entry of entries) {
    const records = decoded.tables.get(canonicalTableName(entry.table));
    const record = records?.get(entry.hash >>> 0);
    if (record) lookup.set(entry, record);
  }
  entryDateLookupCache = { generation: indexGeneration, decoded, entries: lookup };
  return lookup;
}

async function search(
  query: string,
  filters: SearchFilters,
  sort: SortMode,
  maxResults?: number,
  fuzzy?: FuzzySearchOptions,
  precedence?: QueryPrecedence,
  groupBy: GroupBy = 'none',
): Promise<SearchResponse> {
  const startedAt = Date.now();
  let dateData = decodedEntryDates;
  if (sortUsesDates(sort) && !dateData && entryDatesStatus !== 'unavailable') {
    await loadEntryDates();
    dateData = decodedEntryDates;
  }
  const cacheKey = JSON.stringify([
    query,
    filters,
    sort,
    fuzzy ?? null,
    precedence ?? null,
    groupBy,
    indexGeneration,
  ]);
  if (searchPageCache?.key !== cacheKey) {
    searchPageCache = undefined;
    const availableTables = [...Object.keys(state.componentPaths), ARTIFACT_PERKS_TABLE];
    const parsed = parseSearchQuery(query, availableTables, precedence);
    const grouped = groupBy === 'table' && filters.table === 'all' && parsed.tableFilter === undefined;
    const ranked = rankSearchEntries(
      entries,
      parsed,
      filters,
      sort,
      categoryNameMap,
      {
        latestSeason: latestSeasonNumber,
        seasonNameMap: seasonNameByNumber,
        seasonAliases: SEASON_ALIASES,
        sourceAliasToKey: getD2aiMappings().sourceAliasToKey,
        fuzzy,
        entryDates: getEntryDateLookup(dateData),
        entryLookup: searchEntryLookup,
      },
      grouped,
    );
    searchPageCache = { key: cacheKey, ranked };
    if (state.phase === 'ready' && !fuzzy?.enabled && hasIndexableTextSearchTerms(parsed)) {
      const generation = indexGeneration;
      setTimeout(() => {
        if (state.phase !== 'ready' || generation !== indexGeneration) return;
        scheduleTextSearchIndexWarmup();
      }, 0);
    }
  }
  const page = searchPageCache.ranked.page(maxResults);
  return {
    ...page,
    ...(dateData ? { versionDates: dateData.versionDates } : {}),
    entryDatesStatus,
    durationMs: Date.now() - startedAt,
  };
}

async function getFilterCatalog(): Promise<FilterCatalog> {
  return currentCatalog();
}

// ---------------------------------------------------------------------------
// Deep JSON search
// ---------------------------------------------------------------------------

const DEEP_SEARCH_TERM_RE = /(?:[^\s",;]+|"[^"]*")+/g;
const DEEP_MATCH_PREVIEW_MAX = 120;

function parseDeepSearchTerms(query: string): string[] {
  const terms: string[] = [];
  const matches = query.match(DEEP_SEARCH_TERM_RE) ?? [];
  for (const raw of matches) {
    const token = raw.trim();
    if (!token) continue;
    let body = token;
    if (body.startsWith('-') && body.length > 1) body = body.slice(1);
    if (body.length >= 2 && body.startsWith('"') && body.endsWith('"')) {
      body = body.slice(1, -1);
    }
    const phrase = body.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!phrase) continue;
    if (!terms.includes(phrase)) terms.push(phrase);
  }
  return terms;
}

function matchesAllTerms(haystack: string, terms: string[]): boolean {
  if (terms.every((term) => haystack.includes(term))) return true;
  const lower = haystack.toLowerCase();
  for (const term of terms) {
    if (!lower.includes(term)) return false;
  }
  return true;
}

let activeDeepSearchTerms: string[] = [];
let activeDeepSearchMask = 0;
let activeDeepSearchFoundMask = 0;
let activeDeepSearchUsesMask = true;
const deepSearchFoundTerms = new Set<string>();
const deepSearchLowerKeyCache = new Map<string, string>();
const deepSearchLowerTextCache = new Map<string, string>();
const DEEP_SEARCH_LETTER_FREQUENCY = 'etaoinshrdlcumwfgypbvkjxqz';

function lowerDeepSearchKey(key: string): string {
  let lower = deepSearchLowerKeyCache.get(key);
  if (lower === undefined) {
    lower = key.toLowerCase();
    if (deepSearchLowerKeyCache.size < 256) deepSearchLowerKeyCache.set(key, lower);
  }
  return lower;
}

function lowerDeepSearchText(text: string): string {
  const cached = deepSearchLowerTextCache.get(text);
  if (cached !== undefined) return cached;
  const lower = text.toLowerCase();
  if (text.length <= 96) {
    if (deepSearchLowerTextCache.size >= 256) {
      const oldest = deepSearchLowerTextCache.keys().next().value;
      if (oldest !== undefined) deepSearchLowerTextCache.delete(oldest);
    }
    deepSearchLowerTextCache.set(text, lower);
  }
  return lower;
}

function chooseDeepSearchProbeChar(term: string): string {
  let selected = '';
  let selectedRank = -1;
  for (let index = 0; index < term.length; index += 1) {
    const code = term.charCodeAt(index);
    if (code >= 48 && code <= 57) {
      if (selectedRank < 27) {
        selected = term.charAt(index);
        selectedRank = 27;
      }
      continue;
    }
    if (code < 97 || code > 122) continue;
    const rank = DEEP_SEARCH_LETTER_FREQUENCY.indexOf(term.charAt(index));
    if (rank > selectedRank) {
      selected = term.charAt(index);
      selectedRank = rank;
    }
  }
  return selected;
}

function hasDeepSearchProbeChar(value: string, probe: string): boolean {
  if (!probe) return true;
  const code = probe.charCodeAt(0);
  if (code >= 97 && code <= 122) {
    if (value.indexOf(probe) !== -1 || value.indexOf(String.fromCharCode(code - 32)) !== -1) {
      return true;
    }
    // Unicode's lowercase mappings for long s, dotted capital I and Kelvin
    // sign can introduce these ASCII letters without a literal ASCII byte.
    if (probe === 's' && value.indexOf('\u017f') !== -1) return true;
    if (probe === 'i' && value.indexOf('\u0130') !== -1) return true;
    if (probe === 'k' && value.indexOf('\u212a') !== -1) return true;
    return false;
  }
  return value.indexOf(probe) !== -1;
}

function hasDeepSearchTerm(value: unknown, term: string, probe: string): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    return (
      value.length >= term.length &&
      hasDeepSearchProbeChar(value, probe) &&
      lowerDeepSearchText(value).indexOf(term) !== -1
    );
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    const text = String(value);
    return text.length >= term.length && text.toLowerCase().indexOf(term) !== -1;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return false;
    for (const child of value) {
      if (hasDeepSearchTerm(child, term, probe)) return true;
    }
    return false;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      if (
        (key.length >= term.length &&
          hasDeepSearchProbeChar(key, probe) &&
          lowerDeepSearchKey(key).indexOf(term) !== -1) ||
        hasDeepSearchTerm(record[key], term, probe)
      ) {
        return true;
      }
    }
  }
  return false;
}

function deepSearchAllTermsFound(): boolean {
  return activeDeepSearchUsesMask
    ? activeDeepSearchFoundMask === activeDeepSearchMask
    : deepSearchFoundTerms.size === activeDeepSearchTerms.length;
}

function checkDeepSearchText(text: string): void {
  const lower = lowerDeepSearchText(text);
  if (activeDeepSearchUsesMask) {
    for (let i = 0; i < activeDeepSearchTerms.length; i += 1) {
      const bit = 1 << i;
      if (
        (activeDeepSearchFoundMask & bit) === 0 &&
        lower.includes(activeDeepSearchTerms[i]!)
      ) {
        activeDeepSearchFoundMask |= bit;
      }
    }
  } else {
    for (const term of activeDeepSearchTerms) {
      if (!deepSearchFoundTerms.has(term) && lower.includes(term)) deepSearchFoundTerms.add(term);
    }
  }
}

function visitDeepSearchValue(value: unknown): boolean {
  if (deepSearchAllTermsFound() || value === null || value === undefined) {
    return deepSearchAllTermsFound();
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    checkDeepSearchText(String(value));
    return deepSearchAllTermsFound();
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return false;
    for (const child of value) {
      if (visitDeepSearchValue(child)) return true;
    }
    return false;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key in record) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
      checkDeepSearchText(lowerDeepSearchKey(key));
      if (deepSearchAllTermsFound() || visitDeepSearchValue(record[key])) return true;
    }
  }
  return deepSearchAllTermsFound();
}

/** Search object text without serializing every definition into a new JSON string. */
function matchesAllValues(value: unknown, terms: string[], probe: string): boolean {
  if (terms.length === 0) return true;
  if (terms.length === 1) return hasDeepSearchTerm(value, terms[0]!, probe);
  activeDeepSearchTerms = terms;
  activeDeepSearchUsesMask = terms.length <= 31;
  if (activeDeepSearchUsesMask) {
    activeDeepSearchMask = (1 << terms.length) - 1;
    activeDeepSearchFoundMask = 0;
  } else {
    deepSearchFoundTerms.clear();
  }
  return visitDeepSearchValue(value);
}

function truncateString(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function deepPrimitiveMatches(value: string | number | boolean, terms: string[]): boolean {
  const text = typeof value === 'string' ? value : String(value);
  const lower = lowerDeepSearchText(text);
  for (const term of terms) {
    if (lower.indexOf(term) === -1) return false;
  }
  return true;
}

/** Walk a parsed definition and return the first path whose value matches all terms. */
function findDeepMatch(value: unknown, terms: string[], path: string): DeepMatchSnippet | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    if (deepPrimitiveMatches(value, terms)) {
      return { path, preview: truncateString(String(value), DEEP_MATCH_PREVIEW_MAX) };
    }
    return undefined;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const child = value[i];
      if (child === null || child === undefined) continue;
      if (typeof child === 'string' || typeof child === 'number' || typeof child === 'boolean') {
        if (deepPrimitiveMatches(child, terms)) {
          const childPath = path ? `${path}[${i}]` : `[${i}]`;
          return {
            path: childPath,
            preview: truncateString(String(child), DEEP_MATCH_PREVIEW_MAX),
          };
        }
        continue;
      }
      if (Array.isArray(child) ? child.length === 0 : Object.keys(child as object).length === 0) {
        continue;
      }
      const childPath = path ? `${path}[${i}]` : `[${i}]`;
      const found = findDeepMatch(child, terms, childPath);
      if (found) return found;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const child = record[key];
    if (typeof child === 'string' || typeof child === 'number' || typeof child === 'boolean') {
      if (deepPrimitiveMatches(child, terms)) {
        const childPath = path ? `${path}.${key}` : key;
        return {
          path: childPath,
          preview: truncateString(String(child), DEEP_MATCH_PREVIEW_MAX),
        };
      }
      continue;
    }
    if (child === null || child === undefined) continue;
    if (Array.isArray(child) ? child.length === 0 : Object.keys(child as object).length === 0) {
      continue;
    }
    const childPath = path ? `${path}.${key}` : key;
    const found = findDeepMatch(child, terms, childPath);
    if (found) return found;
  }
  return undefined;
}

function getArtifactPerkHashes(): Set<number> {
  if (artifactPerkHashSetGeneration !== indexGeneration) {
    artifactPerkHashSet.clear();
    for (const entry of artifactPerkEntries) artifactPerkHashSet.add(entry.hash);
    artifactPerkHashSetGeneration = indexGeneration;
  }
  return artifactPerkHashSet;
}

function entryToResult(entry: SearchIndexEntry): SearchResultItem {
  const item: SearchResultItem = {
    hash: entry.hash,
    table: entry.table,
    name: entry.name,
    subtitle: entry.subtitle,
  };
  if (entry.icon !== undefined) item.icon = entry.icon;
  if (entry.iconWatermark !== undefined) item.iconWatermark = entry.iconWatermark;
  if (entry.tierType !== undefined) item.tierType = entry.tierType;
  if (entry.damageType !== undefined) item.damageType = entry.damageType;
  if (entry.classType !== undefined) item.classType = entry.classType;
  if (entry.isRedacted !== undefined) item.isRedacted = entry.isRedacted;
  if (entry.isEnhanced !== undefined) item.isEnhanced = entry.isEnhanced;
  if (entry.index !== undefined) item.index = entry.index;
  return item;
}

interface DeepMatchRef {
  table: string;
  hashKey: string;
}

interface DeepSearchScan {
  matches: DeepMatchRef[];
  items: SearchResultItem[];
  coverage: NonNullable<SearchResponse['deepSearchCoverage']>;
}

const DEEP_SCAN_BATCH = 128;
const DEEP_SCAN_TIME_SLICE_MS = 8;
const DEFAULT_DEEP_SEARCH_LIMIT = 200;

function yieldWorker(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Keep the interactive default while allowing explicitly requested full scans. */
export function normalizeDeepSearchLimit(maxResults?: number): number {
  if (maxResults === undefined || Number.isNaN(maxResults) || maxResults <= 0) {
    return DEFAULT_DEEP_SEARCH_LIMIT;
  }
  return Math.max(
    0,
    Math.min(Number.MAX_SAFE_INTEGER, Math.floor(maxResults)),
  );
}

async function scanTableForDeepSearch(
  table: string,
  data: Record<string, Record<string, unknown>>,
  terms: string[],
  onMatch: (hashKey: string, raw: Record<string, unknown>) => void,
  probe: string,
  signal: AbortSignal,
  onlyArtifactPerks: boolean,
  seenFullItems?: ReadonlySet<number>,
): Promise<void> {
  const artifactHashes = onlyArtifactPerks ? getArtifactPerkHashes() : undefined;
  let scanned = 0;
  let yieldAt = performance.now() + DEEP_SCAN_TIME_SLICE_MS;
  for (const hashKey in data) {
    if (++scanned % DEEP_SCAN_BATCH === 0 && performance.now() >= yieldAt) {
      await yieldWorker();
      signal.throwIfAborted();
      yieldAt = performance.now() + DEEP_SCAN_TIME_SLICE_MS;
    }
    if (!Object.prototype.hasOwnProperty.call(data, hashKey)) continue;
    if (artifactHashes || seenFullItems) {
      const hash = toUnsignedHash(Number(hashKey));
      if (seenFullItems?.has(hash)) continue;
      if (artifactHashes) {
        if (!artifactHashes.has(hash)) continue;
        const entry = getIndexedEntry(table, hash) ?? entryByHash.get(hash);
        if (entry?.isArtifactPerk !== true) continue;
      }
    }
    const raw = data[hashKey]!;
    if (matchesAllValues(raw, terms, probe)) onMatch(hashKey, raw);
  }
}

function parseFullItemJson(json: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(json));
  } catch {
    return undefined;
  }
}

function makeDeepSearchItem(
  table: string,
  hashKey: string,
  raw: Record<string, unknown>,
  terms: string[],
  onlyArtifactPerks: boolean,
): SearchResultItem {
  const hash = toUnsignedHash(Number(hashKey));
  const entry = onlyArtifactPerks && table !== INVENTORY_ITEM_TABLE
    ? getIndexedEntry(table, hash) ?? entryByHash.get(hash)
    : undefined;
  const item = entryToResult(entry ?? extractTableEntrySummary(table, hashKey, raw));
  const deepMatch = findDeepMatch(raw, terms, '');
  if (deepMatch) item.deepMatch = deepMatch;
  return item;
}

async function materializeDeepSearchPage(
  scan: DeepSearchScan,
  terms: string[],
  cap: number,
  onlyArtifactPerks: boolean,
  signal: AbortSignal,
): Promise<SearchResultItem[]> {
  const limit = Math.min(cap, scan.matches.length);
  let activeTable: string | undefined;
  let data: Awaited<ReturnType<typeof getRawTableFromCache>>;
  let yieldAt = performance.now() + DEEP_SCAN_TIME_SLICE_MS;
  for (let i = scan.items.length; i < limit;) {
    const ref = scan.matches[i]!;
    if (ref.table === INVENTORY_ITEM_TABLE) {
      const hashes: number[] = [];
      while (i < limit && scan.matches[i]!.table === INVENTORY_ITEM_TABLE) {
        hashes.push(Number(scan.matches[i++]!.hashKey));
      }
      const complete = await iterateFullItemHashes(
        state.locale, state.versionSignature, hashes,
        (hash, json) => {
          const raw = parseFullItemJson(json);
          if (!raw) throw new Error('Invalid cached full inventory definition');
          scan.items.push(makeDeepSearchItem(INVENTORY_ITEM_TABLE, String(hash), raw, terms, onlyArtifactPerks));
        },
        signal,
      );
      signal.throwIfAborted();
      if (!complete) throw new Error('Could not read the cached Deep Search results');
      continue;
    }
    if (ref.table !== activeTable) {
      activeTable = ref.table;
      data = await getRawTableFromCache(activeTable);
      signal.throwIfAborted();
    }
    const raw = data?.[ref.hashKey];
    if (!raw) throw new Error('Could not read the cached Deep Search results');
    scan.items.push(makeDeepSearchItem(ref.table, ref.hashKey, raw, terms, onlyArtifactPerks));
    if (++i % DEEP_SCAN_BATCH === 0 && performance.now() >= yieldAt) {
      await yieldWorker();
      signal.throwIfAborted();
      yieldAt = performance.now() + DEEP_SCAN_TIME_SLICE_MS;
    }
  }
  return scan.items.slice(0, limit);
}

async function deepSearch(
  query: string,
  filters: SearchFilters,
  maxResults?: number,
): Promise<SearchResponse> {
  activeDeepSearch?.abort();
  const controller = new AbortController();
  activeDeepSearch = controller;
  try {
    return await runDeepSearch(query, filters, maxResults, controller.signal);
  } finally {
    if (activeDeepSearch === controller) activeDeepSearch = undefined;
  }
}

async function runDeepSearch(
  query: string,
  filters: SearchFilters,
  maxResults: number | undefined,
  signal: AbortSignal,
): Promise<SearchResponse> {
  const startedAt = performance.now();
  const terms = parseDeepSearchTerms(query);
  const requestedTable =
    filters.table && filters.table !== 'all' ? filters.table : undefined;
  const allTables = new Set(
    [...Object.keys(state.componentPaths), ...indexedTables].map(canonicalTableName),
  );
  const coverage = {
    scannedTables: 0,
    totalTables: requestedTable ? 1 : allTables.size,
    usedLiteFallback: false,
  };
  if (terms.length === 0) {
    return { items: [], totalMatches: 0, durationMs: performance.now() - startedAt, deepSearchCoverage: coverage };
  }
  ensureIndexEnriched();

  const locale = state.locale;
  const signature = state.versionSignature;
  const onlyArtifactPerks = requestedTable === ARTIFACT_PERKS_TABLE;
  const wantsInventory = requestedTable === INVENTORY_ITEM_TABLE || onlyArtifactPerks ||
    (!requestedTable && allTables.has(INVENTORY_ITEM_TABLE));
  const fullCount = wantsInventory ? await getFullItemCompletion(locale, signature) : undefined;
  signal.throwIfAborted();
  const bucketCount = fullCount ?? (wantsInventory ? await getCachedFullItemCount(locale, signature) : 0);
  signal.throwIfAborted();
  const key = JSON.stringify([
    manifestGeneration, rawCoverageGeneration, fullCount, bucketCount, requestedTable, terms,
  ]);
  let scan = deepSearchCache?.key === key ? deepSearchCache.scan : undefined;
  let reusable = true;
  const cap = normalizeDeepSearchLimit(maxResults);
  if (!scan) {
    deepSearchCache = undefined;
    const matches: DeepMatchRef[] = [];
    const items: SearchResultItem[] = [];
    const prefillLimit = Math.min(cap, DEFAULT_DEEP_SEARCH_LIMIT);
    const addMatch = (table: string, hashKey: string, value: Record<string, unknown> | string): void => {
      if (items.length < prefillLimit && items.length === matches.length) {
        const raw = typeof value === 'string' ? parseFullItemJson(value) : value;
        if (raw) items.push(makeDeepSearchItem(table, hashKey, raw, terms, onlyArtifactPerks));
      }
      matches.push({ table, hashKey });
    };
    const scanned = new Set<string>();
    const probe = terms.length === 1 ? chooseDeepSearchProbeChar(terms[0]!) : '';
    let yieldAt = performance.now() + DEEP_SCAN_TIME_SLICE_MS;
    const scanTable = async (table: string, seenFullItems?: ReadonlySet<number>): Promise<void> => {
      if (performance.now() >= yieldAt) {
        await yieldWorker();
        yieldAt = performance.now() + DEEP_SCAN_TIME_SLICE_MS;
      }
      signal.throwIfAborted();
      const raw = await getRawTableFromCache(table);
      signal.throwIfAborted();
      if (!raw) return;
      await scanTableForDeepSearch(
        table, raw, terms, (hashKey, row) => addMatch(table, hashKey, row),
        probe, signal, onlyArtifactPerks, seenFullItems,
      );
      scanned.add(canonicalTableName(table));
      if (table === INVENTORY_ITEM_LITE_TABLE && requestedTable !== table) coverage.usedLiteFallback = true;
    };

    if (!requestedTable) {
      for (const table of [...indexedTables]) {
        if (table === INVENTORY_ITEM_TABLE || (table === INVENTORY_ITEM_LITE_TABLE && bucketCount > 0)) continue;
        await scanTable(table);
      }
    } else if (!wantsInventory) {
      await scanTable(requestedTable);
    }
    const seenFullItems = fullCount === undefined && bucketCount > 0 ? new Set<number>() : undefined;
    if (bucketCount > 0) {
      const artifactHashes = onlyArtifactPerks ? getArtifactPerkHashes() : undefined;
      const beforeMatches = matches.length;
      const beforeItems = items.length;
      let scannedCount = 0;
      const complete = await iterateFullItems(locale, signature, (hash, raw) => {
        scannedCount += 1;
        seenFullItems?.add(hash);
        if (artifactHashes && !artifactHashes.has(hash)) return;
        if (!matchesAllTerms(raw, terms)) return;
        const hashKey = String(hash);
        if (onlyArtifactPerks) {
          const parsed = parseFullItemJson(raw);
          if (!parsed || extractTableEntrySummary(INVENTORY_ITEM_TABLE, hashKey, parsed).isArtifactPerk !== true) return;
          addMatch(INVENTORY_ITEM_TABLE, hashKey, parsed);
        } else {
          addMatch(INVENTORY_ITEM_TABLE, hashKey, raw);
        }
      }, signal);
      signal.throwIfAborted();
      if (!complete || (fullCount !== undefined && scannedCount !== bucketCount)) {
        matches.length = beforeMatches;
        items.length = beforeItems;
        seenFullItems?.clear();
      }
      if (!complete || scannedCount !== bucketCount) {
        reusable = false;
      } else if (fullCount !== undefined) {
        scanned.add(INVENTORY_ITEM_TABLE);
      }
    }
    if (wantsInventory && !scanned.has(INVENTORY_ITEM_TABLE)) {
      await scanTable(INVENTORY_ITEM_LITE_TABLE, seenFullItems);
    }
    coverage.scannedTables = scanned.size;
    scan = { matches, items, coverage };
  }

  const items = await materializeDeepSearchPage(
    scan, terms, cap, onlyArtifactPerks, signal,
  );
  signal.throwIfAborted();
  if (reusable) deepSearchCache = { key, scan };
  return {
    items,
    totalMatches: scan.matches.length,
    durationMs: performance.now() - startedAt,
    deepSearchCoverage: scan.coverage,
  };
}

// ---------------------------------------------------------------------------
// Definition inspector
// ---------------------------------------------------------------------------

function touchLru(hash: number): void {
  const value = fullItemLru.get(hash);
  if (value !== undefined) {
    fullItemLru.delete(hash);
    fullItemLru.set(hash, value);
  }
}

function setLru(hash: number, value: Record<string, unknown>): void {
  fullItemLru.delete(hash);
  fullItemLru.set(hash, value);
  while (fullItemLru.size > FULL_ITEM_LRU_LIMIT) {
    const oldest = fullItemLru.keys().next().value;
    if (oldest === undefined) break;
    fullItemLru.delete(oldest);
  }
}

async function tryReadFullItem(hash: number): Promise<Record<string, unknown> | undefined> {
  const cached = fullItemLru.get(hash);
  if (cached) {
    touchLru(hash);
    return cached;
  }
  const raw = await getFullItemRaw(state.locale, state.versionSignature, hash);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    setLru(hash, parsed);
    return parsed;
  } catch {
    return undefined;
  }
}

async function ensureFullItem(hash: number): Promise<void> {
  const existing = await tryReadFullItem(hash);
  if (existing) return;

  const earlyHit = new Promise<void>((resolve) => {
    const list = fullItemWaiters.get(hash) ?? [];
    list.push(() => resolve());
    fullItemWaiters.set(hash, list);
  });

  const streamPromise = loadTable(INVENTORY_ITEM_TABLE);
  const recheck = await tryReadFullItem(hash);
  if (recheck) {
    fullItemWaiters.delete(hash);
    return;
  }

  await Promise.race([earlyHit, streamPromise]);
}

function maybeLoadFullTableInBackground(): void {
  const status = getOrCreateTableStatus(INVENTORY_ITEM_TABLE);
  if (status.hasFullData || status.loading) return;
  void loadTable(INVENTORY_ITEM_TABLE).catch(() => undefined);
}

function buildLiteData(entry: SearchIndexEntry): Record<string, unknown> {
  const rawLite = tableDataMap.get('DestinyInventoryItemLiteDefinition')?.[String(entry.hash)];
  if (rawLite) {
    return { hash: entry.hash, ...rawLite };
  }
  const displayProperties: Record<string, unknown> = {
    name: entry.name,
    description: '',
    hasIcon: Boolean(entry.icon),
  };
  if (entry.icon) displayProperties.icon = entry.icon;

  const data: Record<string, unknown> = {
    hash: entry.hash,
    displayProperties,
    itemTypeAndTierDisplayName: entry.subtitle,
  };
  if (entry.iconWatermark) data.iconWatermark = entry.iconWatermark;
  if (entry.index !== undefined) data.index = entry.index;
  if (entry.tierType !== undefined) data.inventory = { tierType: entry.tierType };
  if (entry.itemType !== undefined) data.itemType = entry.itemType;
  if (entry.itemSubType !== undefined) data.itemSubType = entry.itemSubType;
  if (entry.classType !== undefined) data.classType = entry.classType;
  if (entry.damageType !== undefined) data.defaultDamageType = entry.damageType;
  if (entry.itemCategoryHashes) data.itemCategoryHashes = entry.itemCategoryHashes;
  if (entry.isRedacted !== undefined) data.redacted = entry.isRedacted;
  if (entry.isAdept !== undefined) data.isAdept = entry.isAdept;
  return data;
}

async function getDefinition(
  table: string,
  hashInput: number,
  preferFull = false,
): Promise<DefinitionDetailPayload> {
  const hash = toUnsignedHash(hashInput);

  if (table === INVENTORY_ITEM_TABLE) {
    const full = await tryReadFullItem(hash);
    if (full) return buildDetail(table, hash, full, false);

    if (preferFull) {
      await ensureFullItem(hash);
      const reloaded = await tryReadFullItem(hash);
      if (reloaded) return buildDetail(table, hash, reloaded, false);
    }

    let entry =
      getIndexedEntry(INVENTORY_ITEM_TABLE, hash) ?? entryByHash.get(hash);
    if (!entry) {
      const liteTable = 'DestinyInventoryItemLiteDefinition';
      const liteInFlight = loadingPromises.get(liteTable);
      if (liteInFlight) {
        await liteInFlight;
      } else if (
        !indexedTables.has(INVENTORY_ITEM_TABLE) &&
        state.componentPaths[liteTable]
      ) {
        await loadTable(liteTable);
      }
      entry =
        getIndexedEntry(INVENTORY_ITEM_TABLE, hash) ?? entryByHash.get(hash);
    }
    if (!entry) {
      await ensureFullItem(hash);
      const reloaded = await tryReadFullItem(hash);
      if (reloaded) return buildDetail(table, hash, reloaded, false);
      throw new Error(`Unknown item hash ${hash}`);
    }
    maybeLoadFullTableInBackground();
    return buildDetail(table, hash, buildLiteData(entry), true);
  }

  let data = (await getRawTableFromCache(table))?.[String(hash)];
  if (!data) {
    if (!getOrCreateTableStatus(table).hasFullData) await loadTable(table);
    data = (await getRawTableFromCache(table))?.[String(hash)];
  }
  if (!data) throw new Error(`Definition ${hash} not found in ${table}`);
  return buildDetail(table, hash, data, false);
}

async function buildDetail(
  table: string,
  hash: number,
  data: Record<string, unknown>,
  isLite: boolean,
): Promise<DefinitionDetailPayload> {
  const payload: DefinitionDetailPayload = {
    table,
    hash,
    data,
    coTables: computeCoTables(hash, table),
    resolvedRefs: collectResolvedRefs(data),
  };
  if (isLite) {
    payload.isLite = true;
    if (table === INVENTORY_ITEM_TABLE) {
      const entry = getIndexedEntry(INVENTORY_ITEM_TABLE, hash);
      if (entry?.isArtifactPerk && entry.parentArtifactHash && entry.parentArtifactName) {
        payload.overview = {
          parentArtifact: {
            hash: entry.parentArtifactHash,
            name: entry.parentArtifactName,
            ...(entry.parentArtifactIcon ? { icon: entry.parentArtifactIcon } : {}),
          },
        };
      }
    }
  } else if (table === INVENTORY_ITEM_TABLE) {
    payload.overview = await buildInventoryItemOverview(hash, data);
  }
  return payload;
}

function computeCoTables(hash: number, currentTable: string): string[] {
  const tables = coTablesByHash.get(hash);
  if (tables) return [...tables].filter((table) => table !== currentTable);
  const firstTable = firstTableByHash.get(hash);
  return firstTable !== undefined && firstTable !== currentTable ? [firstTable] : [];
}

function toSummary(entry: SearchIndexEntry): ResolvedHashSummary {
  const summary: ResolvedHashSummary = {
    table: entry.table,
    hash: entry.hash,
    name: entry.name,
    subtitle: entry.subtitle,
  };
  if (entry.icon) summary.icon = entry.icon;
  if (entry.tierType !== undefined) summary.tierType = entry.tierType;
  return summary;
}

function resolveHash(hash: number, targetTables: string[]): ResolvedHashSummary | undefined {
  if (targetTables.length > 0) {
    for (const table of targetTables) {
      const entry = getIndexedEntry(table, hash);
      if (entry) return toSummary(entry);
    }
    // Fall back to the cross-table index only when every target table is
    // already indexed. If a target table isn't indexed yet its entries are
    // absent from the index, so a cross-table hit would mislabel the hash
    // until that table loads and triggers a refresh.
    const allTargetsIndexed = targetTables.every(
      (table) => tableStatuses.get(table)?.indexed === true,
    );
    if (allTargetsIndexed) {
      const fallback = entryByHash.get(hash);
      if (fallback) return toSummary(fallback);
    }
    return undefined;
  }
  const fallback = entryByHash.get(hash);
  if (fallback) return toSummary(fallback);
  return undefined;
}

function recordResolvedRef(
  refs: Record<string, ResolvedHashSummary>,
  summary: ResolvedHashSummary,
): void {
  refs[`${summary.table}:${summary.hash}`] = summary;
  // Bare-hash fallback so the JSON inspector can resolve every hash even when
  // the target table is unknown. Keep the first/primary match under the bare key.
  if (refs[String(summary.hash)] === undefined) {
    refs[String(summary.hash)] = summary;
  }
}

function recordRef(
  refs: Record<string, ResolvedHashSummary>,
  fieldName: string,
  parentKey: string | undefined,
  hash: number,
): void {
  const targetTables = getTargetTablesForField(fieldName, parentKey);
  const summary = resolveHash(hash, targetTables);
  if (summary) recordResolvedRef(refs, summary);
}

function recordObjectKeyRef(
  refs: Record<string, ResolvedHashSummary>,
  parentKey: string | undefined,
  hash: number,
): void {
  const targetTables = getTargetTablesForObjectKey(parentKey);
  const summary = resolveHash(hash, targetTables);
  if (summary) recordResolvedRef(refs, summary);
}

function walkForRefs(
  value: unknown,
  parentKey: string | undefined,
  refs: Record<string, ResolvedHashSummary>,
  depth: number,
): void {
  if (depth > 24 || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (const item of value) walkForRefs(item, parentKey, refs, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    // Numeric object keys identify hash-keyed collections
    // (`stats.stats["..."], objectives, perks, items, nodes, ...`).
    if (/^\d+$/.test(key)) {
      const numericKey = Number(key);
      if (Number.isSafeInteger(numericKey) && numericKey > 0) {
        recordObjectKeyRef(refs, parentKey, toUnsignedHash(numericKey));
      }
      if (typeof child === 'object' && child !== null) {
        walkForRefs(child, parentKey, refs, depth + 1);
      }
      continue;
    }

    if (isTablelessField(key)) continue;

    // Resolve every numeric field that maps to a known target table — not just
    // fields ending in Hash/Hashes (covers `setItems`, hash arrays, ...).
    const targetTables = getTargetTablesForField(key, parentKey);
    if (targetTables.length > 0) {
      if (typeof child === 'number' && Number.isFinite(child)) {
        recordRef(refs, key, parentKey, toUnsignedHash(child));
        continue;
      }
      if (Array.isArray(child)) {
        for (const item of child) {
          const hash = asUnsigned(item);
          if (hash !== undefined) recordRef(refs, key, parentKey, hash);
        }
        continue;
      }
    }

    if (targetTables.length === 0) {
      const looksLikeHashContext =
        /hash(es)?$/i.test(key) ||
        (parentKey !== undefined && /hash(es)?$/i.test(parentKey)) ||
        (key === 'hash' && parentKey !== undefined);
      if (looksLikeHashContext && typeof child === 'number' && Number.isFinite(child)) {
        recordRef(refs, key, parentKey, toUnsignedHash(child));
        continue;
      }
      if (looksLikeHashContext && Array.isArray(child)) {
        for (const item of child) {
          const hash = asUnsigned(item);
          if (hash !== undefined) recordRef(refs, key, parentKey, hash);
        }
        continue;
      }
    }

    if (typeof child === 'object' && child !== null) {
      walkForRefs(child, key, refs, depth + 1);
    }
  }
}

function collectResolvedRefs(data: Record<string, unknown>): Record<string, ResolvedHashSummary> {
  const refs: Record<string, ResolvedHashSummary> = {};
  walkForRefs(data, undefined, refs, 0);
  return refs;
}

/** Read a definition from memory or IndexedDB without triggering a load. */
async function readDefinitionData(
  table: string,
  hash: number,
): Promise<Record<string, unknown> | undefined> {
  if (table === INVENTORY_ITEM_TABLE) {
    const cached = fullItemLru.get(hash);
    if (cached) return cached;
    const raw = await getFullItemRaw(state.locale, state.versionSignature, hash);
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      setLru(hash, parsed);
      return parsed;
    } catch {
      return undefined;
    }
  }
  return (await getRawTableFromCache(table))?.[String(hash)];
}

type DefinitionReader = (hash: number) => Promise<Record<string, unknown> | undefined>;

/**
 * Reader for many definitions of one table. The largest tables do not stay in
 * memory, so reading them entry by entry would load the whole table each time.
 */
async function openDefinitions(table: string): Promise<DefinitionReader> {
  if (table === INVENTORY_ITEM_TABLE) return (hash) => readDefinitionData(table, hash);
  const data = await getRawTableFromCache(table);
  return async (hash) => data?.[String(hash)];
}

function displayName(definition: Record<string, unknown> | undefined, fallback: string): string {
  return asString(asRecord(definition?.displayProperties)?.name) ?? fallback;
}

// ---------------------------------------------------------------------------
// Overview builders
// ---------------------------------------------------------------------------

async function buildInventoryItemOverview(
  hash: number,
  data: Record<string, unknown>,
): Promise<DefinitionOverview> {
  const overview: DefinitionOverview = {};

  const flavorText = asString(data.flavorText);
  if (flavorText) overview.flavorText = flavorText;
  const displaySource = asString(data.displaySource);
  if (displaySource) overview.displaySource = displaySource;
  const screenshot = asString(data.screenshot);
  if (screenshot) overview.screenshot = screenshot;

  // Damage type.
  const damageType = asUnsigned(data.defaultDamageTypeHash ?? data.defaultDamageType);
  if (damageType !== undefined) {
    const damageDef = await readDefinitionData('DestinyDamageTypeDefinition', damageType);
    const damageIcon = asString(asRecord(damageDef?.displayProperties)?.icon);
    overview.damageType = {
      hash: damageType,
      name: displayName(damageDef, String(damageType)),
      enumValue: asNumber(data.defaultDamageType) ?? asNumber(data.defaultDamageTypeHash) ?? 0,
      icon: damageIcon ? bungieAssetUrl(damageIcon) : undefined,
    };
  }

  const tierName = asString(data.itemTypeAndTierDisplayName);
  if (tierName) overview.tierName = tierName;

  // Class name (3 = Unknown / any class — omit for universal items).
  const classType = asNumber(data.classType);
  if (classType !== undefined && classType !== 3) {
    const classDef = await readDefinitionData('DestinyClassDefinition', classType);
    const className = asString(asRecord(classDef?.displayProperties)?.name);
    overview.className = className ?? annotate('classType', classType);
  }

  // Ammo type.
  const ammoType = asNumber(asRecord(data.equippingBlock)?.ammoType);
  if (ammoType !== undefined) {
    overview.ammoType = annotate('ammoType', ammoType);
  }

  // Categories.
  const categoryHashes = asNumberArray(data.itemCategoryHashes);
  if (categoryHashes.length > 0) {
    overview.categories = categoryHashes.map((hash) => ({
      hash,
      name: categoryNameMap.get(hash) ?? String(hash),
    }));
  }

  overview.stats = await buildStats(data);
  overview.socketCategories = await buildSocketCategories(data);
  overview.perks = await buildPerks(data);
  overview.lore = await buildLore(data);

  const collectibleHash = asUnsigned(data.collectibleHash);
  if (collectibleHash !== undefined) {
    const collectible = await readDefinitionData('DestinyCollectibleDefinition', collectibleHash);
    if (collectible) {
      overview.collectible = {
        hash: collectibleHash,
        name: displayName(collectible, String(collectibleHash)),
        sourceString: asString(collectible.sourceString) ?? '',
      };
    }
  }

  overview.linkedEntities = await buildLinkedEntities(data);

  const entry = getIndexedEntry(INVENTORY_ITEM_TABLE, hash);
  if (entry?.isArtifactPerk && entry.parentArtifactHash && entry.parentArtifactName) {
    overview.parentArtifact = {
      hash: entry.parentArtifactHash,
      name: entry.parentArtifactName,
      ...(entry.parentArtifactIcon ? { icon: entry.parentArtifactIcon } : {}),
    };
  }

  return overview;
}

function annotate(field: string, value: number): string | undefined {
  return annotateEnumField(field, value)?.label;
}

async function buildStats(
  data: Record<string, unknown>,
): Promise<OverviewStat[] | undefined> {
  const stats = asRecord(asRecord(data.stats)?.stats);
  if (!stats) return undefined;
  const out: OverviewStat[] = [];
  // The stat group lists the stats of the in-game panel in display order.
  // Everything else on the item (aim assist, recoil, zoom, ...) is hidden there.
  const statGroupHash = asUnsigned(asRecord(data.stats)?.statGroupHash);
  const statGroup = statGroupHash
    ? await readDefinitionData('DestinyStatGroupDefinition', statGroupHash)
    : undefined;
  const panel = new Map<number, { order: number; numeric: boolean }>();
  asRecordArray(statGroup?.scaledStats)?.forEach((scaled, order) => {
    const hash = asUnsigned(scaled.statHash);
    if (hash !== undefined) panel.set(hash, { order, numeric: scaled.displayAsNumeric === true });
  });
  const investments = new Map<number, number>();
  for (const { statHash, value, isConditional } of await readInvestmentStats(data)) {
    if (!isConditional) investments.set(statHash, (investments.get(statHash) ?? 0) + value);
  }
  for (const [key, raw] of Object.entries(stats)) {
    const stat = asRecord(raw);
    const hash = toUnsignedHash(Number(key));
    const value = asNumber(stat?.value) ?? 0;
    const rawMax = asNumber(stat?.displayMaximum) || asNumber(stat?.maximum) || 0;
    const statDef = await readDefinitionData('DestinyStatDefinition', hash);
    const name = asString(asRecord(statDef?.displayProperties)?.name)?.trim();
    if (!name) continue;
    const description = asString(asRecord(statDef?.displayProperties)?.description);
    const effectiveMax = rawMax > 0 ? rawMax : 100;
    const isBar =
      value > 0 && value <= effectiveMax && effectiveMax <= 100 && !panel.get(hash)?.numeric;
    const item: OverviewStat = {
      statHash: hash,
      name,
      value,
      maximumValue: effectiveMax,
      isBar,
    };
    if (description) item.description = description;
    if (panel.size > 0 && !panel.has(hash)) item.isHidden = true;
    if (panel.has(hash)) item.investment = investments.get(hash) ?? 0;
    out.push(item);
  }
  const order = (stat: OverviewStat): number =>
    panel.get(stat.statHash)?.order ?? Number.MAX_SAFE_INTEGER;
  out.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  return out.length > 0 ? out : undefined;
}

async function readInvestmentStats(
  data: Record<string, unknown> | undefined,
): Promise<OverviewPlugStat[]> {
  const out: OverviewPlugStat[] = [];
  for (const raw of asRecordArray(data?.investmentStats) ?? []) {
    const statHash = asUnsigned(raw.statTypeHash);
    const value = asNumber(raw.value);
    if (statHash === undefined || !value) continue;
    const isConditional = raw.isConditionallyActive === true;
    const known = out.find((stat) => stat.statHash === statHash && !stat.isConditional === !isConditional);
    if (known) {
      known.value += value;
      continue;
    }
    const name = displayName(await readDefinitionData('DestinyStatDefinition', statHash), '').trim();
    out.push({
      statHash,
      name,
      value,
      ...(isConditional ? { isConditional: true } : {}),
    });
  }
  return out;
}

async function buildSocketCategories(
  data: Record<string, unknown>,
): Promise<OverviewSocketCategory[] | undefined> {
  const sockets = asRecord(data.sockets);
  const socketEntries = asRecordArray(sockets?.socketEntries);
  const socketCategories = asRecordArray(sockets?.socketCategories);
  if (!socketEntries || socketEntries.length === 0) return undefined;

  const out: OverviewSocketCategory[] = [];
  const categorySource = socketCategories ?? [];
  for (const category of categorySource) {
    const categoryHash = asUnsigned(category.socketCategoryHash) ?? 0;
    const indexes = asNumberArray(category.socketIndexes);
    const categoryDef =
      categoryHash !== 0
        ? await readDefinitionData('DestinySocketCategoryDefinition', categoryHash)
        : undefined;
    const item: OverviewSocketCategory = {
      categoryHash,
      name: displayName(categoryDef, String(categoryHash)),
      sockets: [],
    };
    const description = asString(asRecord(categoryDef?.displayProperties)?.description);
    if (description) item.description = description;

    for (const index of indexes) {
      const entry = socketEntries[index];
      if (!entry) continue;
      item.sockets.push(await buildSocket(entry, index));
    }
    out.push(item);
  }

  // Include any sockets that were not captured by an explicit category.
  const covered = new Set<number>();
  for (const category of categorySource) {
    for (const index of asNumberArray(category.socketIndexes)) covered.add(index);
  }
  const uncategorized = socketEntries
    .map((_, index) => index)
    .filter((index) => !covered.has(index));
  if (uncategorized.length > 0) {
    const others: OverviewSocketCategory = {
      categoryHash: 0,
      name: 'Other Sockets',
      sockets: [],
    };
    for (const index of uncategorized) {
      const entry = socketEntries[index];
      if (!entry) continue;
      others.sockets.push(await buildSocket(entry, index));
    }
    out.push(others);
  }

  return out.length > 0 ? out : undefined;
}

async function buildSocket(
  entry: Record<string, unknown>,
  socketIndex: number,
): Promise<OverviewSocket> {
  const socketTypeHash = asUnsigned(entry.socketTypeHash);
  const socketTypeDef =
    socketTypeHash !== undefined
      ? await readDefinitionData('DestinySocketTypeDefinition', socketTypeHash)
      : undefined;
  const socketTypeName =
    displayName(socketTypeDef, socketTypeHash !== undefined ? String(socketTypeHash) : '') ||
    `Socket ${socketIndex}`;

  const plugs: OverviewSocketPlug[] = [];
  let singleInitialPlug: OverviewSocketPlug | undefined;

  const reusablePlugSetHash = asUnsigned(entry.reusablePlugSetHash);
  const randomizedPlugSetHash = asUnsigned(entry.randomizedPlugSetHash);
  const plugSetHashes: number[] = [];
  if (reusablePlugSetHash !== undefined) plugSetHashes.push(reusablePlugSetHash);
  if (randomizedPlugSetHash !== undefined) plugSetHashes.push(randomizedPlugSetHash);

  for (const plugSetHash of plugSetHashes) {
    const plugSet = await readDefinitionData('DestinyPlugSetDefinition', plugSetHash);
    const items = asRecordArray(plugSet?.reusablePlugItems);
    if (!items) continue;
    const isRandomizedSet = plugSetHash === randomizedPlugSetHash;
    for (const item of items) {
      const canRoll =
        isRandomizedSet && typeof item.currentlyCanRoll === 'boolean'
          ? item.currentlyCanRoll
          : undefined;
      const plug = await buildPlug(item.plugItemHash, {
        ...(canRoll !== undefined ? { currentlyCanRoll: canRoll } : {}),
      });
      if (plug) plugs.push(plug);
    }
  }

  const singleHash = asUnsigned(entry.singleInitialItemHash);
  // Zero means that nothing is in the socket.
  if (singleHash) {
    singleInitialPlug = await buildPlug(singleHash, { isDefault: true });
  }

  const inlineItems = asRecordArray(entry.reusablePlugItems);
  if (inlineItems) {
    for (const item of inlineItems) {
      const plug = await buildPlug(item.plugItemHash, { currentlyCanRoll: true });
      if (plug) plugs.push(plug);
    }
  }

  const socket: OverviewSocket = { socketIndex, socketTypeName, plugs };
  if (singleInitialPlug) socket.singleInitialPlug = singleInitialPlug;
  if (reusablePlugSetHash !== undefined) socket.plugSetHash = reusablePlugSetHash;
  if (randomizedPlugSetHash !== undefined) socket.isRandomized = true;
  return socket;
}

async function buildPlug(
  plugItemHash: unknown,
  options: { isDefault?: boolean; currentlyCanRoll?: boolean } = {},
): Promise<OverviewSocketPlug | undefined> {
  const hash = asUnsigned(plugItemHash);
  if (hash === undefined) return undefined;
  const definition = await readDefinitionData(INVENTORY_ITEM_TABLE, hash);
  const entry = getIndexedEntry(INVENTORY_ITEM_TABLE, hash);
  const displayProperties = asRecord(definition?.displayProperties);
  const icon = asString(displayProperties?.icon);
  const plug: OverviewSocketPlug = {
    hash,
    name: displayName(definition, entry?.name ?? String(hash)),
    itemTypeDisplayName:
      asString(definition?.itemTypeDisplayName) ?? entry?.subtitle ?? '',
    description: toPlainText(asString(displayProperties?.description) ?? ''),
  };
  if (icon) plug.icon = bungieAssetUrl(icon);
  else if (entry?.icon) plug.icon = entry.icon;
  const tierType = asNumber(asRecord(definition?.inventory)?.tierType) ?? entry?.tierType;
  if (tierType !== undefined) plug.tierType = tierType;
  if (entry?.isEnhanced !== undefined) plug.isEnhanced = entry.isEnhanced;
  if (options.isDefault !== undefined) plug.isDefault = options.isDefault;
  if (options.currentlyCanRoll !== undefined) plug.currentlyCanRoll = options.currentlyCanRoll;
  const category = asString(asRecord(definition?.plug)?.plugCategoryIdentifier);
  if (category) plug.category = category;
  const stats = (await readInvestmentStats(definition)).filter(({ name }) => name);
  if (stats.length > 0) plug.stats = stats;
  return plug;
}

async function collectReferencedPlugHashes(
  data: Record<string, unknown>,
): Promise<number[]> {
  const sockets = asRecord(data.sockets);
  const socketEntries = asRecordArray(sockets?.socketEntries);
  if (!socketEntries) return [];
  const result = new Set<number>();
  for (const entry of socketEntries) {
    const single = asUnsigned(entry.singleInitialItemHash);
    if (single !== undefined) result.add(single);

    const inlineItems = asRecordArray(entry.reusablePlugItems);
    if (inlineItems) {
      for (const item of inlineItems) {
        const hash = asUnsigned(item.plugItemHash);
        if (hash !== undefined) result.add(hash);
      }
    }

    const reusablePlugSetHash = asUnsigned(entry.reusablePlugSetHash);
    const randomizedPlugSetHash = asUnsigned(entry.randomizedPlugSetHash);
    for (const plugSetHash of [reusablePlugSetHash, randomizedPlugSetHash]) {
      if (plugSetHash === undefined) continue;
      const plugSet = await readDefinitionData('DestinyPlugSetDefinition', plugSetHash);
      const items = asRecordArray(plugSet?.reusablePlugItems);
      if (!items) continue;
      for (const item of items) {
        const hash = asUnsigned(item.plugItemHash);
        if (hash !== undefined) result.add(hash);
      }
    }
  }
  return [...result];
}

async function buildPerks(data: Record<string, unknown>): Promise<OverviewPerk[] | undefined> {
  const plugHashes = await collectReferencedPlugHashes(data);
  const perks: OverviewPerk[] = [];
  const seen = new Set<number>();
  for (const plugHash of plugHashes) {
    const plug = await readDefinitionData(INVENTORY_ITEM_TABLE, plugHash);
    const perkEntries = asRecordArray(plug?.perks);
    if (!perkEntries) continue;
    for (const perkEntry of perkEntries) {
      const perkHash = asUnsigned(perkEntry.perkHash);
      if (perkHash === undefined || seen.has(perkHash)) continue;
      seen.add(perkHash);
      const perkDef = await readDefinitionData('DestinySandboxPerkDefinition', perkHash);
      const displayProperties = asRecord(perkDef?.displayProperties);
      const perk: OverviewPerk = {
        perkHash,
        name: displayName(perkDef, String(perkHash)),
        description: asString(displayProperties?.description) ?? '',
      };
      const icon = asString(displayProperties?.icon);
      if (icon) perk.icon = bungieAssetUrl(icon);
      perks.push(perk);
      if (perks.length >= 64) break;
    }
    if (perks.length >= 64) break;
  }
  return perks.length > 0 ? perks : undefined;
}

async function buildLore(data: Record<string, unknown>): Promise<OverviewLore | undefined> {
  const loreHash = asUnsigned(data.loreHash);
  if (loreHash === undefined) return undefined;
  const lore = await readDefinitionData('DestinyLoreDefinition', loreHash);
  if (!lore) return undefined;
  const displayProperties = asRecord(lore.displayProperties);
  return {
    loreHash,
    name: displayName(lore, String(loreHash)),
    subtitle: asString(lore.subtitle) ?? '',
    description: asString(displayProperties?.description) ?? '',
  };
}

async function buildLinkedEntities(
  data: Record<string, unknown>,
): Promise<OverviewLinkedEntity[] | undefined> {
  const links: Array<[table: string, relation: string, raw: unknown]> = [
    ['DestinyPlugSetDefinition', 'plugSet', data.plugSetHash],
    ['DestinyCollectibleDefinition', 'collectible', data.collectibleHash],
    ['DestinyRecordDefinition', 'record', data.recordHash],
    ['DestinyPresentationNodeDefinition', 'presentationNode', data.presentationNodeHash],
    ['DestinyActivityDefinition', 'activity', data.activityHash],
    ['DestinyVendorDefinition', 'vendor', data.vendorHash],
    ['DestinyInventoryItemDefinition', 'item', data.itemHash],
    ['DestinySeasonDefinition', 'season', data.seasonHash],
  ];
  const linked: OverviewLinkedEntity[] = [];
  for (const [table, relation, raw] of links) {
    const hash = asUnsigned(raw);
    if (hash === undefined) continue;
    const definition = await readDefinitionData(table, hash);
    const entry = getIndexedEntry(table, hash);
    const icon = asString(asRecord(definition?.displayProperties)?.icon);
    linked.push({
      table,
      hash,
      name: displayName(definition, entry?.name ?? String(hash)),
      subtitle: entry?.subtitle ?? getFriendlyTableName(table),
      icon: icon ? bungieAssetUrl(icon) : entry?.icon,
      relation,
    });
  }
  return linked.length > 0 ? linked : undefined;
}

// ---------------------------------------------------------------------------
// Variants
// ---------------------------------------------------------------------------

const VARIANT_SUFFIXES = ['(Adept)', '(Timelost)', '(Harrowed)', '(Brave)', '(Enhanced)'];
const VARIANT_SUFFIXES_LOWER = VARIANT_SUFFIXES.map((suffix) => suffix.toLowerCase());

function normalizeBaseName(name: string): string {
  let out = name.trim();
  const lower = out.toLowerCase();
  for (let i = 0; i < VARIANT_SUFFIXES.length; i += 1) {
    const suffix = VARIANT_SUFFIXES[i]!;
    if (lower.endsWith(VARIANT_SUFFIXES_LOWER[i]!)) {
      out = out.slice(0, out.length - suffix.length).trim();
      break;
    }
  }
  return out.toLowerCase();
}

function toVariantItem(entry: SearchIndexEntry): VariantItem {
  const item: VariantItem = {
    hash: entry.hash,
    table: entry.table,
    name: entry.name,
    subtitle: entry.subtitle,
  };
  if (entry.icon) item.icon = entry.icon;
  if (entry.iconWatermark) item.iconWatermark = entry.iconWatermark;
  if (entry.tierType !== undefined) item.tierType = entry.tierType;
  if (entry.damageType !== undefined) item.damageType = entry.damageType;
  if (entry.isAdept !== undefined) item.isAdept = entry.isAdept;
  if (entry.isHolofoil !== undefined) item.isHolofoil = entry.isHolofoil;
  if (entry.isEnhanced !== undefined) item.isEnhanced = entry.isEnhanced;
  if (entry.isRedacted !== undefined) item.isRedacted = entry.isRedacted;
  if (entry.index !== undefined) item.index = entry.index;
  return item;
}

async function getVariants(table: string, hashInput: number): Promise<VariantItem[]> {
  const hash = toUnsignedHash(hashInput);
  const target = getIndexedEntry(table, hash) ?? entryByHash.get(hash);
  const baseName = target?.name ? normalizeBaseName(target.name) : undefined;
  if (!baseName) return [];

  if (variantIndexGeneration !== indexGeneration) {
    variantEntriesByName.clear();
    const firstVariantEntryByName = new Map<string, number>();
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      if (!entry.name) continue;
      const name = normalizeBaseName(entry.name);
      const key = `${entry.table}\u0000${name}`;
      const firstIndex = firstVariantEntryByName.get(key);
      if (firstIndex === undefined) {
        firstVariantEntryByName.set(key, index);
        continue;
      }
      const indices = variantEntriesByName.get(key);
      if (indices) indices.push(index);
      else variantEntriesByName.set(key, [firstIndex, index]);
    }
    firstVariantEntryByName.clear();
    variantIndexGeneration = indexGeneration;
  }

  const variants: VariantItem[] = [];
  const indices = variantEntriesByName.get(`${table}\u0000${baseName}`) ?? [];
  for (const index of indices) {
    variants.push(toVariantItem(entries[index]!));
  }
  variants.sort((a, b) => {
    if (a.hash === hash) return -1;
    if (b.hash === hash) return 1;
    return a.name.localeCompare(b.name);
  });
  return variants;
}

// ---------------------------------------------------------------------------
// Reverse references
// ---------------------------------------------------------------------------

const arrayPathSegments: string[] = [];

function arrayPathSegment(index: number): string {
  return (arrayPathSegments[index] ??= `\u0000${index}]`);
}

function formatReferencePath(pathStack: string[]): string {
  return pathStack.join('.').replace(/\.?\u0000/g, '[');
}

function scanForHash(
  value: unknown,
  target: number,
  sourceHash: number,
  pathStack: string[],
  paths: string[],
): void {
  if (value === null || value === undefined) return;
  if (typeof value === 'number') {
    if (Number.isInteger(value) && toUnsignedHash(value) === target) {
      paths.push(formatReferencePath(pathStack));
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const child = value[i];
      if (typeof child === 'number') {
        if (Number.isInteger(child) && toUnsignedHash(child) === target) {
          pathStack.push(arrayPathSegment(i));
          paths.push(formatReferencePath(pathStack));
          pathStack.pop();
        }
      } else if (Array.isArray(child) || (typeof child === 'object' && child !== null)) {
        pathStack.push(arrayPathSegment(i));
        scanForHash(child, target, sourceHash, pathStack, paths);
        pathStack.pop();
      }
    }
    return;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key in record) {
      // Display-only subtrees cannot contain definition references. Keep
      // `loreHash` on the normal path so references to lore are not lost.
      if (key === 'displayProperties' || key === 'flavorText') continue;
      // A definition's own root `hash` field must never count as a self-reference.
      if (pathStack.length === 0 && key === 'hash' && sourceHash === target) continue;
      const child = record[key];
      if (typeof child === 'number') {
        if (Number.isInteger(child) && toUnsignedHash(child) === target) {
          pathStack.push(key);
          paths.push(formatReferencePath(pathStack));
          pathStack.pop();
        }
      } else if (Array.isArray(child) || (typeof child === 'object' && child !== null)) {
        pathStack.push(key);
        scanForHash(child, target, sourceHash, pathStack, paths);
        pathStack.pop();
      }
    }
  }
}

function groupReference(
  groups: Map<string, ReverseReference>,
  sourceTable: string,
  sourceHash: number,
  paths: string[],
): void {
  const key = `${sourceTable}:${sourceHash}`;
  let group = groups.get(key);
  if (!group) {
    const entry = getIndexedEntry(sourceTable, sourceHash) ?? entryByHash.get(sourceHash);
    group = {
      sourceTable,
      sourceHash,
      sourceName: entry?.name ?? String(sourceHash),
      sourceSubtitle: entry?.subtitle ?? '',
      sourceIcon: entry?.icon,
      paths: [],
    };
    groups.set(key, group);
  }
  group.paths.push(...paths);
}

/** The saved index of the full items, or a new one if it is missing or from an older app version. */
function loadFullItemReferenceIndex(
  locale: string,
  version: string,
  itemCount: number,
): Promise<ReferenceIndex | undefined> {
  const key = fullInventoryKey(locale, version);
  if (fullItemReferenceIndex?.key === key) return fullItemReferenceIndex.promise;
  const generation = manifestGeneration;
  const promise = (async () => {
    const saved = await getFullItemReferenceIndex(locale, version);
    if (saved) return saved;
    const references = createReferencePostings();
    let scanned = 0;
    const complete = await iterateFullItems(locale, version, (hash, rawJson) => {
      scanned += 1;
      references.add(hash, parseFullItemJson(rawJson));
    });
    if (!complete || scanned !== itemCount || generation !== manifestGeneration) return undefined;
    const index = references.pack();
    void putFullItemReferenceIndex(locale, version, index);
    return index;
  })();
  const current = { key, promise };
  fullItemReferenceIndex = current;
  const forget = (): void => {
    if (fullItemReferenceIndex === current) fullItemReferenceIndex = undefined;
  };
  void promise.then((index) => {
    if (!index) forget();
  }, forget);
  return promise;
}

// Conventional JSON integers can be checked with their signed and unsigned
// spellings. Unusual numeric encodings still go through the exact matcher.
const NON_CANONICAL_REFERENCE_NUMBER = /-?(?:\d+(?:\.\d+)?[eE][+-]?\d+|\d+\.\d+|\d{10,})/g;
const MIN_REVERSE_REFERENCE_POINT_READ_LIMIT = 4_096;

function mayContainAlternateReferenceNumber(raw: string, target: number): boolean {
  NON_CANONICAL_REFERENCE_NUMBER.lastIndex = 0;
  for (let match = NON_CANONICAL_REFERENCE_NUMBER.exec(raw); match; match = NON_CANONICAL_REFERENCE_NUMBER.exec(raw)) {
    const value = Number(match[0]);
    if (Number.isInteger(value) && toUnsignedHash(value) === target) return true;
  }
  return false;
}

async function getReverseReferences(
  targetHashInput: number,
  targetTable?: string,
  tablesToScan?: string[],
): Promise<ReverseReferenceResponse> {
  const start = performance.now();
  const target = toUnsignedHash(targetHashInput);
  const canonicalTarget = targetTable === undefined ? undefined : canonicalTableName(targetTable);
  const locale = state.locale;
  const signature = state.versionSignature;
  const generation = manifestGeneration;
  const wantsFullItems = !tablesToScan?.length || tablesToScan.includes(INVENTORY_ITEM_TABLE);
  const fullCount = wantsFullItems ? await getFullItemCompletion(locale, signature) : undefined;
  const cacheKey = JSON.stringify([
    target,
    canonicalTarget ?? null,
    tablesToScan ?? null,
    !tablesToScan?.length ? [...tableDataMap.keys()].sort() : null,
    indexGeneration,
    rawCoverageGeneration,
    fullCount,
  ]);
  const cached = reverseReferenceCache.get(cacheKey);
  if (cached && (fullCount !== undefined || !loadingPromises.has(INVENTORY_ITEM_TABLE))) {
    reverseReferenceCache.delete(cacheKey);
    reverseReferenceCache.set(cacheKey, cached);
    return { ...cached, durationMs: performance.now() - start };
  }
  const scannedTables: string[] = [];
  const unloadedPriorityTables: string[] = [];
  const groups = new Map<string, ReverseReference>();
  const pathStack: string[] = [];
  const matchedPaths: string[] = [];

  const scanTableData = (
    table: string,
    data: Record<string, Record<string, unknown>>,
  ): void => {
    scannedTables.push(table);
    if (!hashBloomFilterMayContain(getTableReferenceBloom(table, data), target)) return;
    const isTargetTable = canonicalTableName(table) === canonicalTarget;
    for (const hashKey in data) {
      const raw = data[hashKey]!;
      const sourceHash = toUnsignedHash(Number(hashKey));
      // Skip the definition being inspected so it never lists itself.
      if (isTargetTable && sourceHash === target) continue;
      matchedPaths.length = 0;
      scanForHash(raw, target, sourceHash, pathStack, matchedPaths);
      if (matchedPaths.length > 0) groupReference(groups, table, sourceHash, matchedPaths);
    }
  };

  const scanFullItemBuckets = async (): Promise<void> => {
    const index =
      fullCount === undefined ? undefined : await loadFullItemReferenceIndex(locale, signature, fullCount);
    const candidates = new Set(findReferences(index, target).flatMap(({ sources }) => [...sources]));
    const useRangeScan = candidates.size > Math.max(
      MIN_REVERSE_REFERENCE_POINT_READ_LIMIT,
      (fullCount ?? 0) / 2,
    );
    const unsignedNeedle = String(target);
    const signedNeedle = String(target | 0);
    const scanCandidate = (sourceHash: number, rawJson: string): void => {
      if (INVENTORY_ITEM_TABLE === canonicalTarget && sourceHash === target) return;
      const parsed = parseFullItemJson(rawJson);
      if (!parsed) return;
      matchedPaths.length = 0;
      scanForHash(parsed, target, sourceHash, pathStack, matchedPaths);
      if (matchedPaths.length > 0) {
        groupReference(groups, INVENTORY_ITEM_TABLE, sourceHash, matchedPaths);
      }
    };

    let complete = Boolean(index);
    if (index && candidates.size > 0 && !useRangeScan) {
      // Match the lexicographic scan order of the existing IndexedDB keys.
      const ordered = Array.from(candidates, String).sort().map(Number);
      complete = await iterateFullItemHashes(locale, signature, ordered, scanCandidate);
    }
    if (!complete || useRangeScan) {
      // A missing candidate row invalidates any results from the point reads.
      for (const [key, reference] of groups) {
        if (reference.sourceTable === INVENTORY_ITEM_TABLE) groups.delete(key);
      }
      const candidateSet = index && complete ? candidates : undefined;
      let scannedCount = 0;
      complete = await iterateFullItems(locale, signature, (sourceHash, rawJson) => {
        scannedCount += 1;
        if (candidateSet ? candidateSet.has(sourceHash) : (
          rawJson.includes(unsignedNeedle) ||
          (unsignedNeedle !== signedNeedle && rawJson.includes(signedNeedle)) ||
          mayContainAlternateReferenceNumber(rawJson, target)
        )) {
          scanCandidate(sourceHash, rawJson);
        }
      });
      complete &&= scannedCount === fullCount;
    }
    if (complete) scannedTables.push(INVENTORY_ITEM_TABLE);
    else unloadedPriorityTables.push(INVENTORY_ITEM_TABLE);
  };

  if (tablesToScan && tablesToScan.length > 0) {
    for (const table of tablesToScan) {
      if (table === INVENTORY_ITEM_TABLE) {
        await scanFullItemBuckets();
        continue;
      }
      const data = await getRawTableFromCache(table);
      if (data) {
        const mem = data;
        scanTableData(table, mem);
      } else {
        unloadedPriorityTables.push(table);
      }
    }
  } else {
    for (const [table, data] of [...tableDataMap]) {
      scanTableData(table, data);
      getRetainedRawTable(table);
    }
    for (const table of REVERSE_REF_PRIORITY_TABLES) {
      if (table === INVENTORY_ITEM_TABLE) continue;
      if (scannedTables.includes(table)) continue;
      const data = await getRawTableFromCache(table);
      if (data) {
        scanTableData(table, data);
      } else {
        unloadedPriorityTables.push(table);
      }
    }
    await scanFullItemBuckets();
  }

  const response: ReverseReferenceResponse = {
    references: [...groups.values()],
    scannedTables,
    unloadedPriorityTables,
    durationMs: performance.now() - start,
  };
  if (generation === manifestGeneration && !loadingPromises.has(INVENTORY_ITEM_TABLE)) {
    reverseReferenceCache.set(cacheKey, response);
  }
  while (reverseReferenceCache.size > REVERSE_REFERENCE_CACHE_LIMIT) {
    const oldest = reverseReferenceCache.keys().next().value;
    if (oldest === undefined) break;
    reverseReferenceCache.delete(oldest);
  }
  return response;
}

// ---------------------------------------------------------------------------
// Overview context and usage
// ---------------------------------------------------------------------------

const PLUG_SET_TABLE = 'DestinyPlugSetDefinition';
const PRESENTATION_NODE_TABLE = 'DestinyPresentationNodeDefinition';
const OVERVIEW_NOTE_LIMIT = 800;
/** Items are point reads from IndexedDB, so they get a much lower limit. */
const OVERVIEW_ITEM_NOTE_LIMIT = 96;
const OVERVIEW_NOTE_LENGTH = 600;
const OVERVIEW_TRAIL_LIMIT = 4;
/** Shared parents multiply; this keeps the walk short. */
const OVERVIEW_TRAIL_SEARCH_LIMIT = 40;
/** Root of the badges in Collections. */
const BADGES_NODE_HASH = 498_211_331;
const OVERVIEW_TRAIL_DEPTH = 10;
/** Hashes below this could be any number, so only a field for their table counts. */
const MIN_DISTINCT_HASH = 65_536;
/** FNV-1 offset basis: what Bungie writes when a hash field has no target. */
const EMPTY_STRING_HASH = 2_166_136_261;
/** The index leaves `displayProperties` out, apart from this one hash. */
const ICON_HASH_FIELD = 'displayProperties.iconHash';
const USAGE_ENTRY_LIMIT = 500;
const FOUND_ON_ENTRY_LIMIT = 2_000;
const USAGE_PERK_SEED_LIMIT = 80;
const USAGE_TIME_SLICE_MS = 12;

async function getOverviewContext(tableInput: string, hashInput: number): Promise<OverviewContext> {
  const table = canonicalTableName(tableInput);
  const data = await readDefinitionData(table, toUnsignedHash(hashInput));
  if (!data) return { notes: {}, trails: [] };

  // Socket plugs already carry their text, and render data links to nothing readable.
  const { sockets: _sockets, translationBlock: _translationBlock, ...linked } = data;
  const byTable = new Map<string, number[]>();
  for (const [key, summary] of Object.entries(collectResolvedRefs(linked))) {
    if (!key.includes(':')) continue;
    const hashes = byTable.get(summary.table);
    if (hashes) hashes.push(summary.hash);
    else byTable.set(summary.table, [summary.hash]);
  }

  const notes: Record<string, OverviewRefNote> = {};
  let remaining = OVERVIEW_NOTE_LIMIT;
  for (const [refTable, hashes] of byTable) {
    const isItem = refTable === INVENTORY_ITEM_TABLE;
    if (isItem && hashes.length > OVERVIEW_ITEM_NOTE_LIMIT) continue;
    if (remaining <= 0) break;
    const read = await openDefinitions(refTable);
    for (const hash of hashes) {
      if (remaining <= 0) break;
      const definition = await read(hash);
      if (!definition) continue;
      const note: OverviewRefNote = {};
      const description = (
        asString(asRecord(definition.displayProperties)?.description) ||
        asString(definition.sourceString) ||
        ''
      ).trim();
      if (description) {
        note.description =
          description.length > OVERVIEW_NOTE_LENGTH && refTable !== 'DestinyLoreDefinition'
            ? `${description.slice(0, OVERVIEW_NOTE_LENGTH).replace(/\s+\S{0,30}$/, '')}…`
            : description;
      }
      if (refTable === 'DestinyObjectiveDefinition') {
        const goal = asNumber(definition.completionValue);
        if (goal !== undefined) note.goal = goal;
        const goalStyle = asNumber(definition.inProgressValueStyle) || asNumber(definition.valueStyle);
        if (goalStyle) note.goalStyle = goalStyle;
      }
      if (
        refTable === 'DestinyActivityModifierDefinition' &&
        definition.displayInActivitySelection === false
      ) {
        note.isHidden = true;
      }
      if (Object.keys(note).length === 0) continue;
      notes[`${refTable}:${hash}`] = note;
      remaining -= 1;
    }
  }

  let parents = asNumberArray(data.parentNodeHashes);
  const collectibleHash = asUnsigned(data.collectibleHash);
  if (parents.length === 0 && collectibleHash) {
    const collectible = await readDefinitionData('DestinyCollectibleDefinition', collectibleHash);
    parents = asNumberArray(collectible?.parentNodeHashes);
  }
  const context: OverviewContext = { notes, trails: await buildPresentationTrails(parents) };
  const setBonuses = await readSetBonuses(data);
  if (setBonuses.length > 0) context.setBonuses = setBonuses;
  return context;
}

/** Armor only links to its set, which in turn links to the perks. */
async function readSetBonuses(item: Record<string, unknown>): Promise<OverviewSetBonus[]> {
  const setHash = asUnsigned(asRecord(item.equippingBlock)?.equipableItemSetHash);
  const set = setHash ? await readDefinitionData('DestinyEquipableItemSetDefinition', setHash) : undefined;
  const bonuses: OverviewSetBonus[] = [];
  for (const raw of Array.isArray(set?.setPerks) ? set.setPerks : []) {
    const entry = asRecord(raw);
    const hash = asUnsigned(entry?.sandboxPerkHash);
    const pieces = asNumber(entry?.requiredSetCount);
    if (!hash || !pieces) continue;
    const indexed = getIndexedEntry('DestinySandboxPerkDefinition', hash);
    const perk = await readDefinitionData('DestinySandboxPerkDefinition', hash);
    if (!indexed || !perk) continue;
    bonuses.push({
      perk: toSummary(indexed),
      pieces,
      description: asString(asRecord(perk.displayProperties)?.description)?.trim() ?? '',
    });
  }
  return bonuses;
}

/**
 * Walk every parent chain up to its root, e.g. Items > Weapons > Kinetic. Badges
 * go last: they repeat, per class, what the other places already say.
 */
async function buildPresentationTrails(parents: number[]): Promise<ResolvedHashSummary[][]> {
  if (parents.length === 0) return [];
  const nodes = await getRawTableFromCache(PRESENTATION_NODE_TABLE);
  if (!nodes) return [];
  // Bungie lists some parents twice.
  const trails = new Map<string, ResolvedHashSummary[]>();
  const visit = (hash: number, below: ResolvedHashSummary[]): void => {
    if (trails.size >= OVERVIEW_TRAIL_SEARCH_LIMIT) return;
    const entry = getIndexedEntry(PRESENTATION_NODE_TABLE, hash);
    const isLoop = below.some((node) => node.hash === hash);
    const trail = entry && !isLoop ? [toSummary(entry), ...below] : below;
    const above =
      entry && !isLoop && trail.length < OVERVIEW_TRAIL_DEPTH
        ? asNumberArray(nodes[String(hash)]?.parentNodeHashes)
        : [];
    if (above.length === 0) {
      if (trail.length > 0) trails.set(trail.map((node) => node.hash).join('>'), trail);
      return;
    }
    for (const parent of above) visit(parent, trail);
  };
  for (const parent of parents) visit(parent, []);
  const isBadge = ([root]: ResolvedHashSummary[]): number => Number(root?.hash === BADGES_NODE_HASH);
  return [...trails.values()]
    .sort((a, b) => isBadge(a) - isBadge(b))
    .slice(0, OVERVIEW_TRAIL_LIMIT);
}

/** Building an index reads the whole table once, so each table keeps its own. */
function getTableReferenceIndex(table: string): Promise<ReferenceIndex | undefined> {
  const existing = tableReferenceIndexes.get(table);
  if (existing) return existing;
  const generation = manifestGeneration;
  const request = (async () => {
    const data = await getRawTableFromCache(table);
    if (!data || generation !== manifestGeneration) return undefined;
    const references = createReferencePostings({ linksOnly: true });
    let sliceStart = performance.now();
    for (const key in data) {
      // The largest tables take long enough to hold up a search.
      if (performance.now() - sliceStart > USAGE_TIME_SLICE_MS) {
        await yieldWorker();
        if (generation !== manifestGeneration) return undefined;
        sliceStart = performance.now();
      }
      const source = toUnsignedHash(Number(key));
      const definition = data[key]!;
      references.add(source, definition);
      const iconHash = asUnsigned(asRecord(definition.displayProperties)?.iconHash);
      if (iconHash) references.addField(source, ICON_HASH_FIELD, iconHash);
    }
    return references.pack();
  })();
  tableReferenceIndexes.set(table, request);
  const forget = (): void => {
    if (tableReferenceIndexes.get(table) === request) tableReferenceIndexes.delete(table);
  };
  void request.then((index) => {
    if (!index) forget();
  }, forget);
  return request;
}

/** Definitions that use another one, with the fields that hold the link. */
type Users = Map<number, FieldPath[]>;

function toUsageGroup(key: string, table: string, users: Users, limit: number): DefinitionUsageGroup {
  const totals = new Map<FieldPath, number>();
  for (const field of [...users.values()].flat()) totals.set(field, (totals.get(field) ?? 0) + 1);
  const ranked = [...totals]
    .map(([path, total]) => ({ path, total }))
    .sort((a, b) => b.total - a.total);
  const all: DefinitionUsageEntry[] = [];
  for (const [hash, fields] of users) {
    const entry = getIndexedEntry(table, hash);
    const field = ranked.find(({ path }) => fields.includes(path))?.path;
    all.push({
      ...(entry ? toSummary(entry) : { table, hash, name: '', subtitle: getFriendlyTableName(table) }),
      ...(field ? { field } : {}),
    });
  }
  all.sort(
    (a, b) =>
      Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name) || a.hash - b.hash,
  );
  return {
    key,
    total: all.length,
    fields: ranked,
    entries: all.slice(0, limit),
  };
}

/** Holds an asset outside the manifest, which reuses the hash of an item. */
const ART_FIELD = 'artArrangementHash';

/**
 * Whether a field that holds `target` means the inspected definition. Two tables
 * can hold different definitions under one hash, and a small hash can be
 * anything, so the name of the field has to settle it.
 */
function describeFieldTarget(
  field: FieldPath,
  table: string,
  target: number,
): 'inspected' | 'other' | 'unknown' {
  const names = field.replace(/\[\]|\{\}/g, '').split('.');
  const name = names.at(-1) ?? '';
  if (name === ART_FIELD || isTablelessField(name)) return 'other';
  const tables = getTargetTablesForField(name, names.at(-2));
  if (tables.includes(table)) return 'inspected';
  if (target < MIN_DISTINCT_HASH) return 'other';
  if (tables.length === 0) return 'unknown';
  return tables.some((other) => getIndexedEntry(other, target)) ? 'other' : 'inspected';
}

function findUsers(
  index: ReferenceIndex | undefined,
  source: string,
  table: string,
  target: number,
): Users {
  const users: Users = new Map();
  for (const { field, sources } of findReferences(index, target)) {
    const meaning = describeFieldTarget(field, table, target);
    if (meaning === 'other') continue;
    for (const hash of sources) {
      // An unknown field that repeats the hash of its own entry means that entry.
      if (hash === target && (source === table || meaning === 'unknown')) continue;
      const fields = users.get(hash);
      if (fields) fields.push(field);
      else users.set(hash, [field]);
    }
  }
  return users;
}

async function getDefinitionUsage(tableInput: string, hashInput: number): Promise<DefinitionUsage> {
  const table = canonicalTableName(tableInput);
  const target = toUnsignedHash(hashInput);
  const generation = manifestGeneration;
  const direct: DefinitionUsageGroup[] = [];
  if (target === EMPTY_STRING_HASH) return { direct, foundOn: [], itemsIncluded: true };

  let sliceStart = performance.now();
  for (const [source, status] of [...tableStatuses]) {
    if (!status.loaded || source === ARTIFACT_PERKS_TABLE) continue;
    if (canonicalTableName(source) === INVENTORY_ITEM_TABLE) continue;
    const users = findUsers(await getTableReferenceIndex(source), source, table, target);
    if (generation !== manifestGeneration) throw new DOMException('Manifest changed', 'AbortError');
    if (performance.now() - sliceStart > USAGE_TIME_SLICE_MS) {
      await yieldWorker();
      sliceStart = performance.now();
    }
    if (users.size > 0) direct.push(toUsageGroup(source, source, users, USAGE_ENTRY_LIMIT));
  }

  const itemCount = await getFullItemCompletion(state.locale, state.versionSignature);
  const itemIndex =
    itemCount === undefined
      ? undefined
      : await loadFullItemReferenceIndex(state.locale, state.versionSignature, itemCount);
  const items = findUsers(itemIndex, INVENTORY_ITEM_TABLE, table, target);
  let itemsIncluded = itemIndex !== undefined;
  if (table === 'DestinyIconDefinition') {
    const lite = await getRawTableFromCache(INVENTORY_ITEM_LITE_TABLE);
    for (const key in lite) {
      const iconHash = asUnsigned(asRecord(lite[key]!.displayProperties)?.iconHash);
      if (iconHash === target) items.set(toUnsignedHash(Number(key)), [ICON_HASH_FIELD]);
    }
  } else if (table === CATEGORY_TABLE && !itemIndex) {
    // The search index knows the categories before the full items arrive.
    for (const entry of entriesByTableAndHash.get(INVENTORY_ITEM_TABLE)?.values() ?? []) {
      if (entry.itemCategoryHashes?.includes(target)) items.set(entry.hash, ['itemCategoryHashes[]']);
    }
    itemsIncluded = true;
  }

  const carriers = await findSocketCarriers(table, target, items, itemIndex);
  for (const hash of carriers) items.delete(hash);
  if (items.size > 0) {
    direct.push(toUsageGroup(INVENTORY_ITEM_TABLE, INVENTORY_ITEM_TABLE, items, USAGE_ENTRY_LIMIT));
  }
  const foundOn = groupCarriers(carriers);
  for (const group of foundOn) await attachKinds(group);
  if (generation !== manifestGeneration) throw new DOMException('Manifest changed', 'AbortError');
  return { direct, foundOn, itemsIncluded };
}

/** Items whose sockets can hold this plug, or a plug that grants this perk. */
async function findSocketCarriers(
  table: string,
  target: number,
  users: Users,
  itemIndex: ReferenceIndex | undefined,
): Promise<Set<number>> {
  const carriers = new Set<number>();
  if (!itemIndex) return carriers;

  const seeds: number[] = [];
  const isPlug = async (hash: number): Promise<boolean> =>
    asRecord((await readDefinitionData(INVENTORY_ITEM_TABLE, hash))?.plug) !== undefined;
  if (table === INVENTORY_ITEM_TABLE) {
    if (await isPlug(target)) seeds.push(target);
  } else if (table === 'DestinySandboxPerkDefinition') {
    for (const hash of [...users.keys()].slice(0, USAGE_PERK_SEED_LIMIT)) {
      if (await isPlug(hash)) seeds.push(hash);
    }
  }
  if (seeds.length === 0) return carriers;

  const plugSetIndex = await getTableReferenceIndex(PLUG_SET_TABLE);
  for (const seed of seeds) {
    for (const plugSet of findReferences(plugSetIndex, seed).flatMap(({ sources }) => [...sources])) {
      for (const { field, sources } of findReferences(itemIndex, plugSet)) {
        if (/PlugSetHash$/.test(field)) sources.forEach((item) => carriers.add(item));
      }
    }
    for (const { field, sources } of findReferences(itemIndex, seed)) {
      if (field.startsWith('sockets.')) sources.forEach((item) => carriers.add(item));
    }
  }
  carriers.delete(target);
  for (const seed of seeds) carriers.delete(seed);
  return carriers;
}

/**
 * Name the kind of every item. The index only knows it together with the rarity
 * ("Legendary Hunter Cloak"), so one item per such text is looked up. Types and
 * subtypes are too coarse: cloaks, marks, and bonds share one.
 */
async function attachKinds(group: DefinitionUsageGroup): Promise<void> {
  const kinds = new Map<string, string>();
  for (const entry of group.entries) {
    let kind = kinds.get(entry.subtitle);
    if (kind === undefined) {
      const definition = await readDefinitionData(INVENTORY_ITEM_TABLE, entry.hash);
      kind = asString(definition?.itemTypeDisplayName)?.trim() ?? '';
      kinds.set(entry.subtitle, kind);
    }
    if (kind) entry.kind = kind;
  }
}

function groupCarriers(carriers: ReadonlySet<number>): DefinitionUsageGroup[] {
  const buckets: Record<'weapons' | 'armor' | 'gear', Users> = {
    weapons: new Map(),
    armor: new Map(),
    gear: new Map(),
  };
  for (const hash of carriers) {
    const itemType = getIndexedEntry(INVENTORY_ITEM_TABLE, hash)?.itemType;
    buckets[itemType === 3 ? 'weapons' : itemType === 2 ? 'armor' : 'gear'].set(hash, []);
  }
  return Object.entries(buckets)
    .filter(([, users]) => users.size > 0)
    .map(([key, users]) => toUsageGroup(key, INVENTORY_ITEM_TABLE, users, FOUND_ON_ENTRY_LIMIT));
}

// ---------------------------------------------------------------------------
// Clarity community descriptions
// ---------------------------------------------------------------------------

async function loadClarityMap(): Promise<Map<number, ClarityDescriptionEntry>> {
  if (!clarityPromise) {
    clarityPromise = (async () => {
      try {
        const res = await fetch(CLARITY_URL);
        if (!res.ok) return new Map<number, ClarityDescriptionEntry>();
        return parseClarityDatabase(await res.json());
      } catch {
        return new Map<number, ClarityDescriptionEntry>();
      }
    })();
  }
  return clarityPromise;
}

async function getClarityDescription(
  hashInput: number,
): Promise<ClarityDescriptionEntry | undefined> {
  const hash = toUnsignedHash(hashInput);
  const map = await loadClarityMap();
  return map.get(hash);
}

/** Clarity notes for many plugs at once, keyed by hash. */
async function getClarityDescriptions(
  hashes: readonly number[],
  itemHash?: number,
): Promise<Record<number, ClarityDescriptionEntry>> {
  const map = await loadClarityMap();
  const out: Record<number, ClarityDescriptionEntry> = {};
  for (const input of hashes) {
    const hash = toUnsignedHash(input);
    const entry = map.get(hash);
    if (entry) out[hash] = entry;
  }
  if (itemHash !== undefined) {
    for (const entry of map.values()) if (entry.itemHash === itemHash) out[entry.hash] = entry;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Cache management
// ---------------------------------------------------------------------------

async function checkForUpdates(): Promise<UpdateCheckResult> {
  if (state.sourceKind === 'archive') {
    // Archived manifests are immutable history snapshots: never compare them
    // against (or fetch) Bungie's live manifest.
    return {
      hasUpdate: false,
      currentVersion: state.version,
      latestVersion: state.version,
    };
  }
  try {
    const index = await fetchManifestIndex(state.locale, state.apiKey);
    const paths = index.Response.jsonWorldComponentContentPaths[state.locale] ?? {};
    const newSignature = computeVersionSignature(paths);
    state.lastCheckedAt = Date.now();
    emitStatus();
    if (newSignature && newSignature !== state.versionSignature) {
      return { hasUpdate: true, versionSignature: newSignature };
    }
    return { hasUpdate: false };
  } catch (error) {
    return { hasUpdate: false, error: toError(error).message };
  }
}

async function clearCache(): Promise<void> {
  resetEngineState();
  state.version = '';
  state.versionSignature = '';
  state.componentPaths = {};
  state.fromCache = false;
  state.phase = 'idle';
  state.initialized = false;
  state.sourceKind = 'live';
  state.versionIndex = undefined;
  state.versionId = undefined;
  state.versionDate = undefined;
  await clearAllCache();
  emitStatus(true);
  emitTables(true);
}

async function getCacheStats(): Promise<CacheStatsResult> {
  const idb = await getCacheStatsFromIdb();
  let loaded = 0;
  for (const status of tableStatuses.values()) {
    if (status.name === ARTIFACT_PERKS_TABLE) continue;
    if (status.loaded) loaded += 1;
  }
  return {
    available: idb.available,
    tableCount: idb.tableCount,
    fullItemBucketCount: idb.fullItemBucketCount,
    searchIndexCount: idb.searchIndexCount,
    metaCount: idb.metaCount,
    indexedEntries: entries.length,
    loadedTables: loaded,
    fullItemsInLru: fullItemLru.size,
  };
}

async function resolveSummaries(
  refs: Array<{ table: string; hash: number }>,
): Promise<Record<string, ResolvedSummaryEntry>> {
  const result: Record<string, ResolvedSummaryEntry> = {};

  for (const ref of refs) {
    const unsigned = toUnsignedHash(ref.hash);
    const key = `${ref.table}:${unsigned}`;
    const hasCoTables = coTablesByHash.has(unsigned);

    const indexed = getIndexedEntry(ref.table, unsigned);
    if (indexed) {
      result[key] = {
        name: indexed.name,
        ...(indexed.icon ? { icon: indexed.icon } : {}),
        ...(hasCoTables ? { hasCoTables: true } : {}),
      };
      continue;
    }

    if (ref.table === INVENTORY_ITEM_TABLE) {
      const cachedFull = fullItemLru.get(unsigned);
      if (cachedFull) {
        const summary = extractTableEntrySummary(ref.table, String(unsigned), cachedFull);
        result[key] = {
          name: summary.name,
          ...(summary.icon ? { icon: summary.icon } : {}),
          ...(hasCoTables ? { hasCoTables: true } : {}),
        };
        continue;
      }
    }

    const raw = (await getRawTableFromCache(ref.table))?.[String(unsigned)];
    if (raw) {
      const summary = extractTableEntrySummary(ref.table, String(unsigned), raw);
      result[key] = {
        name: summary.name,
        ...(summary.icon ? { icon: summary.icon } : {}),
        ...(hasCoTables ? { hasCoTables: true } : {}),
      };
    } else if (hasCoTables) {
      result[key] = { name: '', hasCoTables: true };
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// RPC dispatch
// ---------------------------------------------------------------------------

async function dispatch(message: WorkerRequest): Promise<unknown> {
  switch (message.type) {
    case 'init':
      return init(message.locale, message.apiKey, message.forceRefresh, message.source);
    case 'search':
      return search(
        message.query,
        message.filters,
        message.sort,
        message.maxResults,
        message.fuzzy,
        message.precedence,
        message.groupBy,
      );
    case 'deepSearch':
      return deepSearch(message.query, message.filters, message.maxResults);
    case 'cancelDeepSearch':
      activeDeepSearch?.abort();
      return;
    case 'getDefinition':
      return getDefinition(message.table, message.hash, message.preferFull);
    case 'loadTable':
      return loadTable(message.table, true);
    case 'loadAllTables':
      return loadAllTables();
    case 'getVariants':
      return getVariants(message.table, message.hash);
    case 'getReverseReferences':
      return getReverseReferences(message.targetHash, message.targetTable, message.tablesToScan);
    case 'getOverviewContext':
      return getOverviewContext(message.table, message.hash);
    case 'getDefinitionUsage':
      return getDefinitionUsage(message.table, message.hash);
    case 'getClarityDescription':
      return getClarityDescription(message.hash);
    case 'getClarityDescriptions':
      return getClarityDescriptions(message.hashes, message.itemHash);
    case 'checkForUpdates':
      return checkForUpdates();
    case 'clearCache':
      return clearCache();
    case 'getCacheStats':
      return getCacheStats();
    case 'getFilterCatalog':
      return getFilterCatalog();
    case 'resolveSummaries':
      return resolveSummaries(message.refs);
  }
}

function respond(message: WorkerResponse): void {
  scope.postMessage(message);
}

async function handleRequest(message: WorkerRequest): Promise<void> {
  try {
    const result = await dispatch(message);
    respond({ id: message.id, ok: true, result });
  } catch (error) {
    const failure = toError(error);
    respond({
      id: message.id,
      ok: false,
      error: failure.message,
      ...(failure.name === 'AbortError' ? { aborted: true } : {}),
    });
  }
}

scope.onmessage = (event: MessageEvent): void => {
  const message = event.data as WorkerRequest | undefined;
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') return;
  void handleRequest(message);
};
