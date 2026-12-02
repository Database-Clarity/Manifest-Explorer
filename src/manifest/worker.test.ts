import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DefinitionDetailPayload,
  ReverseReferenceResponse,
  SearchFilters,
  SearchIndexEntry,
  SearchResponse,
} from '../types/manifest';
import type { WorkerRequest, WorkerResponse } from './worker';
import { ARTIFACT_PERKS_TABLE } from './tables';

const cache = vi.hoisted(() => ({
  getMeta: vi.fn<typeof import('./idb').getMeta>(),
  getSearchIndex: vi.fn<typeof import('./idb').getSearchIndex>(),
  getTableData: vi.fn<typeof import('./idb').getTableData>(),
  getFullItemCompletion: vi.fn<typeof import('./idb').getFullItemCompletion>(),
  getCachedFullItemCount: vi.fn<typeof import('./idb').getCachedFullItemCount>(),
  getCachedFullItemHashes: vi.fn<typeof import('./idb').getCachedFullItemHashes>(),
  getFullItemReferenceIndex: vi.fn<typeof import('./idb').getFullItemReferenceIndex>(),
  getFullItemRaw: vi.fn<typeof import('./idb').getFullItemRaw>(),
  iterateFullItems: vi.fn<typeof import('./idb').iterateFullItems>(),
  iterateFullItemHashes: vi.fn<typeof import('./idb').iterateFullItemHashes>(),
  putFullItemEntries: vi.fn<typeof import('./idb').putFullItemEntries>(),
  markFullItemsComplete: vi.fn<typeof import('./idb').markFullItemsComplete>(),
  putFullItemReferenceIndex: vi.fn<typeof import('./idb').putFullItemReferenceIndex>(),
}));
vi.mock('./idb', async (original) => ({ ...await original<typeof import('./idb')>(), ...cache }));
vi.mock('./d2ai', async (original) => ({
  ...await original<typeof import('./d2ai')>(),
  refreshD2aiMappingsFromRemote: async () => false,
}));

const ITEMS = 'DestinyInventoryItemDefinition';
const LITE = 'DestinyInventoryItemLiteDefinition';
const PERKS = 'DestinySandboxPerkDefinition';
const inventoryFilters: SearchFilters = {
  table: ITEMS, tierTypes: [], damageTypes: [], classTypes: [], itemTypes: [],
  itemCategoryHashes: [], includeUnnamed: false, onlyRedacted: false,
};
const rawItems = new Map([
  [1, { displayProperties: { name: 'First' }, payload: 'find common' }],
  [11, { displayProperties: { name: 'Second' }, payload: 'find common' }],
  [2, { displayProperties: { name: 'Third' }, payload: 'find other' }],
]);
const rawPerk = { displayProperties: { name: 'Perk' }, field: 'find' };
const paths = { [ITEMS]: '/full.json', [LITE]: '/lite.json', [PERKS]: '/perk.json' };

type WithoutId<T> = T extends { id: number } ? Omit<T, 'id'> : never;
const pending = new Map<number, (response: WorkerResponse) => void>();
let id = 0;
const workerScope = globalThis as unknown as { onmessage: (event: MessageEvent) => void };

function request(message: WithoutId<WorkerRequest>): Promise<WorkerResponse> {
  const requestId = ++id;
  return new Promise((resolve) => {
    pending.set(requestId, resolve);
    workerScope.onmessage(new MessageEvent('message', { data: { ...message, id: requestId } }));
  });
}

async function result<T>(message: WithoutId<WorkerRequest>): Promise<T> {
  const response = await request(message);
  if (!response.ok) throw new Error(response.error);
  return response.result as T;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function iterateRows(
  rows: ReadonlyMap<number, unknown>,
  visit: (hash: number, raw: string) => void,
): void {
  for (const [hash, row] of rows) visit(hash, JSON.stringify(row));
}

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubGlobal('postMessage', (response: WorkerResponse) => {
    if (!('id' in response)) return;
    const resolve = pending.get(response.id);
    pending.delete(response.id);
    resolve?.(response);
  });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })));
  const { SEARCH_INDEX_SCHEMA_VERSION } = await import('./idb');
  await import('./worker');
  cache.getMeta.mockResolvedValue({
    componentPaths: paths, fetchedAt: 0, version: 'v1', versionSignature: 'fixture',
  });
  cache.getSearchIndex.mockResolvedValue({
    entries: [], indexedTables: [LITE, PERKS], schemaVersion: SEARCH_INDEX_SCHEMA_VERSION,
  });
  cache.getTableData.mockImplementation(async (_locale, _version, table) =>
    table === PERKS ? { '8': rawPerk } : undefined,
  );
  cache.getFullItemCompletion.mockResolvedValue(undefined);
  cache.getCachedFullItemCount.mockResolvedValue(0);
  cache.getCachedFullItemHashes.mockResolvedValue(new Set());
  cache.getFullItemRaw.mockImplementation(async (_locale, _version, hash) => JSON.stringify(rawItems.get(hash)));
  cache.iterateFullItems.mockImplementation(async (_locale, _version, visit) => {
    iterateRows(rawItems, visit);
    return true;
  });
  cache.iterateFullItemHashes.mockImplementation(async (_locale, _version, hashes, visit) => {
    for (const hash of hashes) visit(hash, JSON.stringify(rawItems.get(hash)));
    return true;
  });
  cache.putFullItemEntries.mockResolvedValue(true);
  cache.markFullItemsComplete.mockResolvedValue(true);
  await result({ type: 'init', locale: 'en' });
  cache.getFullItemCompletion.mockResolvedValue(rawItems.size);
});

afterEach(() => {
  vi.unstubAllGlobals();
  pending.clear();
});

it('serves structured and expanded pages through the worker’s real entry lookups', async () => {
  const hash = 0xffff_fffe;
  const makeEntry = (table: string, name: string, isArtifactPerk = false): SearchIndexEntry => ({
    hash, table, name, nameLower: name.toLowerCase(), subtitle: '', subtitleLower: '', descLower: '', isArtifactPerk,
  });
  const cached = await cache.getSearchIndex('en', 'fixture');
  cache.getSearchIndex.mockResolvedValue({
    ...cached!,
    entries: [makeEntry(PERKS, 'Shared'), makeEntry(ITEMS, 'Shared', true), makeEntry(ITEMS, '')]
      .map((entry, i) => i === 2 ? { ...entry, hash: 8 } : entry),
  });
  await result({ type: 'init', locale: 'en' });
  const search = {
    type: 'search', query: 'hash:-2', filters: { ...inventoryFilters, table: 'all' },
    sort: 'hash-asc', maxResults: 1,
  } as const;
  const initial = await result<SearchResponse>(search);
  const expanded = await result<SearchResponse>({ ...search, maxResults: 2 });
  expect(initial.items.map((row) => row.table)).toEqual([PERKS]);
  expect(expanded.items.map((row) => row.table)).toEqual([PERKS, ITEMS]);
  expect(expanded.totalMatches).toBe(2);
  expect(expanded.hiddenUnnamedMatchCount).toBe(0);
  const artifact = await result<SearchResponse>({
    ...search, query: 'hash:0xfffffffe', filters: { ...search.filters, table: ARTIFACT_PERKS_TABLE },
  });
  expect(artifact.items.map((row) => row.table)).toEqual([ITEMS]);
  expect(artifact.scopeEntryCount).toBe(1);
});

describe('Deep Search RPC', () => {
  it('lets definition requests finish before a scan and explicitly cancels between batches', async () => {
    const firstBatch = deferred();
    const resume = deferred();
    cache.iterateFullItems.mockImplementationOnce(async (_locale, _version, visit, signal) => {
      visit(1, JSON.stringify(rawItems.get(1)));
      firstBatch.resolve();
      await resume.promise;
      expect(signal?.aborted).toBe(true);
      return false;
    });

    const ongoing = request({ type: 'deepSearch', query: 'find', filters: inventoryFilters });
    await firstBatch.promise;
    const definition = await result<DefinitionDetailPayload>({ type: 'getDefinition', table: PERKS, hash: 8 });
    expect(definition.data).toEqual(rawPerk);
    await result({ type: 'cancelDeepSearch' });
    resume.resolve();
    expect(await ongoing).toMatchObject({ ok: false, aborted: true });

    const retry = await result<SearchResponse>({ type: 'deepSearch', query: 'find', filters: inventoryFilters });
    expect(retry.totalMatches).toBe(3);
    expect(cache.iterateFullItems).toHaveBeenCalledTimes(2);
  });

  it('supersedes the previous scan and reuses the completed scan when expanding', async () => {
    const firstBatch = deferred();
    const resume = deferred();
    cache.iterateFullItems.mockImplementationOnce(async (_locale, _version, visit, signal) => {
      visit(1, JSON.stringify(rawItems.get(1)));
      firstBatch.resolve();
      await resume.promise;
      expect(signal?.aborted).toBe(true);
      return false;
    });
    const old = request({ type: 'deepSearch', query: 'common', filters: inventoryFilters });
    await firstBatch.promise;
    const query = { type: 'deepSearch', query: 'find', filters: inventoryFilters } as const;
    const page = await result<SearchResponse>({ ...query, maxResults: 1 });
    resume.resolve();
    expect(await old).toMatchObject({ ok: false, aborted: true });
    expect(page).toMatchObject({
      items: [{ hash: 1, deepMatch: { path: 'payload', preview: 'find common' } }],
      totalMatches: 3,
      deepSearchCoverage: { scannedTables: 1, totalTables: 1, usedLiteFallback: false },
    });

    const expanded = await result<SearchResponse>({ ...query, maxResults: 99 });
    expect(expanded.items.map(({ hash }) => hash)).toEqual([1, 11, 2]);
    expect(cache.iterateFullItems).toHaveBeenCalledTimes(2);
    expect(cache.iterateFullItemHashes.mock.calls.map((call) => call[2])).toEqual([[11, 2]]);
  });

  it('includes legacy full rows and fills uncovered inventory with Lite without duplicates', async () => {
    cache.getFullItemCompletion.mockResolvedValue(undefined);
    cache.getCachedFullItemCount.mockResolvedValue(1);
    cache.getTableData.mockResolvedValueOnce({
      '1': { payload: 'find fallback duplicate' }, '12': { payload: 'find fallback' },
    });
    cache.iterateFullItems.mockImplementationOnce(async (_locale, _version, visit) => {
      visit(1, JSON.stringify(rawItems.get(1)));
      return true;
    });
    const query = { type: 'deepSearch', query: 'find', filters: inventoryFilters } as const;
    const legacy = await result<SearchResponse>(query);
    expect(legacy.items.map(({ hash }) => hash)).toEqual([1, 12]);
    expect(legacy.deepSearchCoverage).toEqual({
      scannedTables: 1, totalTables: 1, usedLiteFallback: true,
    });
    cache.getFullItemCompletion.mockResolvedValue(rawItems.size);
    const full = await result<SearchResponse>(query);
    expect(full.items.map(({ hash }) => hash)).toEqual([1, 11, 2]);
    expect(full.deepSearchCoverage?.usedLiteFallback).toBe(false);
    expect(cache.iterateFullItems).toHaveBeenCalledTimes(2);
  });
});

describe('inventory reverse-reference candidates', () => {
  it('preserves exact signed and unsigned paths, self-exclusion, and partial-table status', async () => {
    const { addFullItemReferenceCandidates, packFullItemReferenceIndex } = await import('./worker');
    const target = 0xffff_fffe;
    const data = new Map<number, unknown>([
      [10, { hash: 10, objectives: [{ hash: -2 }, { hash: target }], numString: String(target) }],
      [20, { hash: 20, displayProperties: { ignored: target }, flavorText: { ignored: -2 } }],
      [3, { hash: 3, values: [-2, 0, target], distractor: 4_294_967_291 }],
      [40, { hash: 40, exponent: target }],
      [target, { hash: target, hiddenSelf: -2 }],
    ]);
    const index = new Map<number, number | number[]>();
    for (const [hash, raw] of data) addFullItemReferenceCandidates(index, hash, raw);
    expect(index.get(target)).toEqual([10, 3, 40, target]);
    cache.getFullItemCompletion.mockResolvedValue(undefined);
    cache.iterateFullItems.mockImplementation(async (_locale, _version, visit) => {
      for (const [hash, raw] of data) {
        visit(hash, hash === 40 ? '{"hash":40,"exponent":4.294967294e9}' : JSON.stringify(raw));
      }
      return true;
    });
    const query = {
      type: 'getReverseReferences', targetHash: -2, targetTable: ITEMS, tablesToScan: [ITEMS],
    } as const;
    const legacy = await result<ReverseReferenceResponse>({ ...query, tablesToScan: [ITEMS] });
    expect(legacy.unloadedPriorityTables).toEqual([ITEMS]);
    expect(legacy.references.map(({ sourceHash, paths }) => [sourceHash, paths])).toEqual([
      [10, ['objectives[0].hash', 'objectives[1].hash']],
      [3, ['values[0]', 'values[2]']],
      [40, ['exponent']],
    ]);

    cache.getFullItemCompletion.mockResolvedValue(data.size);
    cache.getFullItemReferenceIndex.mockResolvedValue(packFullItemReferenceIndex(index));
    cache.iterateFullItemHashes.mockImplementation(async (_locale, _version, hashes, visit) => {
      for (const hash of hashes) visit(hash, JSON.stringify(data.get(hash)));
      return true;
    });
    const indexed = await result<ReverseReferenceResponse>({
      ...query, targetHash: target, tablesToScan: [ITEMS],
    });
    expect(indexed.references).toEqual(legacy.references);
    expect(indexed.scannedTables).toEqual([ITEMS]);
    expect(indexed.unloadedPriorityTables).toEqual([]);
    expect(cache.iterateFullItems).toHaveBeenCalledOnce();
    expect(cache.iterateFullItemHashes.mock.calls[0]?.[2]).toEqual([10, 3, 40, target]);
  });
});

describe('full inventory checkpoint', () => {
  it('rejects a stream cut after a complete entry and never writes a completion marker', async () => {
    cache.getFullItemCompletion.mockResolvedValue(undefined);
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{"1":{"hash":1}'));
    expect(await request({ type: 'loadTable', table: ITEMS })).toMatchObject({
      ok: false, error: 'Incomplete full inventory data',
    });
    expect(cache.markFullItemsComplete).not.toHaveBeenCalled();
  });

  it('keeps already cached rows and marks completion only after successful writes', async () => {
    cache.getFullItemCompletion.mockResolvedValue(undefined);
    cache.getCachedFullItemHashes.mockResolvedValue(new Set([1]));
    cache.putFullItemEntries.mockResolvedValueOnce(false);
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response('{"1":{"hash":1},"2":{"hash":2}}'))
      .mockResolvedValueOnce(new Response('{"1":{"hash":1},"2":{"hash":2}}'));

    await result({ type: 'loadTable', table: ITEMS });
    expect(cache.markFullItemsComplete).not.toHaveBeenCalled();
    await result({ type: 'loadTable', table: ITEMS });
    expect(cache.putFullItemEntries.mock.calls.map((call) => call[2])).toEqual([
      [[2, '{"hash":2}']], [[2, '{"hash":2}']],
    ]);
    expect(cache.markFullItemsComplete).toHaveBeenCalledExactlyOnceWith('en', 'fixture', 2);
  });
});
