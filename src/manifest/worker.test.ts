import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DefinitionDetailPayload,
  ManifestStatus,
  ReverseReferenceResponse,
  SearchFilters,
  SearchIndexEntry,
  SearchResponse,
} from '../types/manifest';
import type {
  CacheStatsResult,
  UpdateCheckResult,
  WorkerRequest,
  WorkerResponse,
} from './worker';
import { ARTIFACT_PERKS_TABLE } from './tables';

const cache = vi.hoisted(() => ({
  getMeta: vi.fn<typeof import('./idb').getMeta>(),
  putMeta: vi.fn<typeof import('./idb').putMeta>(),
  purgeOldVersions: vi.fn<typeof import('./idb').purgeOldVersions>(),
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
  putSearchIndex: vi.fn<typeof import('./idb').putSearchIndex>(),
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
  cache.getMeta.mockImplementation(async (_locale, metaKey) =>
    metaKey
      ? undefined
      : {
          componentPaths: paths, fetchedAt: 0, version: 'v1', versionSignature: 'fixture',
        },
  );
  cache.putMeta.mockResolvedValue(undefined);
  cache.purgeOldVersions.mockResolvedValue(undefined);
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
  cache.putSearchIndex.mockResolvedValue(true);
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

describe('archive manifests', () => {
  const versionId = '2024.06.04';
  const signature = `hist:${versionId}`;
  const metaKey = `manifest:en:hist:${versionId}`;
  const manifestUrl = `https://storage.manifest.report/manifest-archive/versions/${encodeURIComponent(versionId)}/enhanced-manifest.json`;
  const archivePaths = {
    [LITE]: `/manifest-archive/versions/${versionId}/lite.json`,
    [PERKS]: `https://storage.manifest.report/manifest-archive/versions/${versionId}/perks.json`,
    [ITEMS]: `/manifest-archive/versions/${versionId}/full.json`,
  };
  const resolvedArchivePaths = {
    [LITE]: `https://storage.manifest.report${archivePaths[LITE]}`,
    [PERKS]: archivePaths[PERKS],
    [ITEMS]: `https://storage.manifest.report${archivePaths[ITEMS]}`,
  };
  const archiveSource = {
    kind: 'archive' as const,
    versionIndex: 42,
    versionId,
    version: '9.0.0.1',
    date: '2024-06-04T17:00:00.000Z',
  };
  const archiveMeta = {
    componentPaths: resolvedArchivePaths,
    fetchedAt: 1,
    version: '9.0.0.1',
    versionSignature: signature,
  };

  interface RecordedFetch {
    url: string;
    init?: RequestInit;
  }

  function urlOf(input: RequestInfo | URL): string {
    if (typeof input === 'string') return input;
    if (input instanceof URL) return input.href;
    return input.url;
  }

  function installArchiveFetch(
    manifestStatus?: number,
    failingUrl?: string,
    emptyCore = false,
  ): RecordedFetch[] {
    const calls: RecordedFetch[] = [];
    // The cached live boot in `beforeEach` performs one background update check;
    // discard it so assertions only see archive traffic.
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockReset();
    cache.getTableData.mockResolvedValue(undefined);
    fetchMock.mockImplementation(async (input, init) => {
      const url = urlOf(input);
      calls.push({ url, init: init ?? undefined });
      if (url === manifestUrl) {
        if (manifestStatus !== undefined) {
          return new Response('unavailable', { status: manifestStatus });
        }
        return new Response(JSON.stringify({
          version: archiveSource.version,
          jsonWorldComponentContentPaths: { en: archivePaths },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === failingUrl) {
        return new Response('unavailable', { status: 500 });
      }
      if (url === resolvedArchivePaths[LITE]) {
        return new Response(JSON.stringify(emptyCore ? {} : {
          '1': { displayProperties: { name: 'Old Item', icon: '/common/old.png' } },
        }), { status: 200 });
      }
      if (url === resolvedArchivePaths[PERKS]) {
        return new Response(JSON.stringify(emptyCore ? {} : {
          '2': { displayProperties: { name: 'Old Perk' } },
        }), { status: 200 });
      }
      if (url === resolvedArchivePaths[ITEMS]) {
        return new Response(JSON.stringify({
          '1': { displayProperties: { name: 'Full Old Item' } },
        }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    });
    return calls;
  }

  function keepSignaturesFromLastPurge(): string[] {
    const keep = cache.purgeOldVersions.mock.calls.at(-1)?.[1];
    if (keep === undefined) throw new Error('purgeOldVersions was not called');
    return typeof keep === 'string' ? [keep] : [...keep];
  }

  it('boots an archived version without newer tables, full inventory, or API key leaks', async () => {
    const calls = installArchiveFetch();

    const status = await result<ManifestStatus>({
      type: 'init',
      locale: 'en',
      apiKey: 'live-api-key',
      source: archiveSource,
    });

    expect(status).toMatchObject({
      source: 'archive',
      versionIndex: 42,
      versionId,
      versionDate: archiveSource.date,
      version: archiveSource.version,
      versionSignature: signature,
      locale: 'en',
      totalTableCount: 3,
      fromCache: false,
    });
    expect(status.versionSignature).not.toBe('fixture');
    expect(status.version).not.toBe('v1');

    const fetchedUrls = calls.map((call) => call.url);
    expect(fetchedUrls).toContain(manifestUrl);
    expect(fetchedUrls).toContain(resolvedArchivePaths[LITE]);
    expect(fetchedUrls).toContain(resolvedArchivePaths[PERKS]);
    // The ~199 MB full inventory table stays lazy for archive versions.
    expect(fetchedUrls).not.toContain(resolvedArchivePaths[ITEMS]);
    expect(fetchedUrls.some((url) => url.includes('bungie.net'))).toBe(false);
    // Archive requests must never carry (or trigger preflight for) an API key.
    for (const call of calls) expect(call.init).toBeUndefined();

    expect(cache.putMeta).toHaveBeenCalledTimes(1);
    expect(cache.putMeta).toHaveBeenCalledWith(
      'en',
      expect.objectContaining({
        version: archiveSource.version,
        versionSignature: signature,
        componentPaths: resolvedArchivePaths,
      }),
      metaKey,
    );
    // The live meta key is never touched by an archive boot.
    expect(cache.putMeta.mock.calls.every((call) => call[2] === metaKey)).toBe(true);
    expect(cache.getMeta).toHaveBeenCalledWith('en', metaKey);

    const keep = keepSignaturesFromLastPurge();
    expect(keep).toContain('fixture');
    expect(keep).toContain(signature);
    expect(keep).not.toContain('hist:some-other-version');

    // update checks are guard-railed: no Bungie request for archive manifests.
    vi.mocked(fetch).mockClear();
    const update = await result<UpdateCheckResult>({ type: 'checkForUpdates' });
    expect(update).toEqual({
      hasUpdate: false,
      currentVersion: archiveSource.version,
      latestVersion: archiveSource.version,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the active live engine untouched when the archive descriptor fails', async () => {
    installArchiveFetch(503);
    const before = await result<CacheStatsResult>({ type: 'getCacheStats' });

    const response = await request({
      type: 'init',
      locale: 'en',
      apiKey: 'live-api-key',
      source: archiveSource,
    });

    expect(response).toMatchObject({
      ok: false,
      error: expect.stringContaining('HTTP 503'),
    });
    expect(cache.putMeta).not.toHaveBeenCalled();
    const after = await result<CacheStatsResult>({ type: 'getCacheStats' });
    expect(after.loadedTables).toBe(before.loadedTables);
    expect(after.indexedEntries).toBe(before.indexedEntries);
  });

  it('rejects an archive boot when a core table download fails', async () => {
    installArchiveFetch(undefined, resolvedArchivePaths[LITE]);

    const response = await request({
      type: 'init',
      locale: 'en',
      source: archiveSource,
    });

    expect(response).toMatchObject({
      ok: false,
      error: expect.stringContaining('core tables failed to load'),
    });
  });

  it('rejects an archive boot whose core tables contain no definitions', async () => {
    installArchiveFetch(undefined, undefined, true);

    const response = await request({
      type: 'init',
      locale: 'en',
      source: archiveSource,
    });

    expect(response).toMatchObject({
      ok: false,
      error: expect.stringContaining('no core definitions'),
    });
  });

  it('keeps the active live engine untouched when the archive payload is invalid', async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ version: '9.0.0.1' }), { status: 200 }),
    );
    const before = await result<CacheStatsResult>({ type: 'getCacheStats' });

    const response = await request({
      type: 'init',
      locale: 'en',
      source: archiveSource,
    });

    expect(response).toMatchObject({
      ok: false,
      error: expect.stringContaining('missing English component paths'),
    });
    expect(cache.putMeta).not.toHaveBeenCalled();
    const after = await result<CacheStatsResult>({ type: 'getCacheStats' });
    expect(after).toEqual(before);
  });

  it('rejects non-English archive boots before doing any work', async () => {
    vi.mocked(fetch).mockClear();
    const before = await result<CacheStatsResult>({ type: 'getCacheStats' });

    const response = await request({
      type: 'init',
      locale: 'fr',
      apiKey: 'live-api-key',
      source: archiveSource,
    });

    expect(response).toMatchObject({
      ok: false,
      error: 'Archived manifests are only available in English.',
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(cache.putMeta).not.toHaveBeenCalled();
    expect(await result<CacheStatsResult>({ type: 'getCacheStats' })).toEqual(before);
  });

  it('restores a cached archive index without fetching or running live updates', async () => {
    vi.mocked(fetch).mockClear();
    const { SEARCH_INDEX_SCHEMA_VERSION } = await import('./idb');
    cache.getMeta.mockImplementation(async (_locale, key) =>
      key === metaKey
        ? archiveMeta
        : {
            componentPaths: paths, fetchedAt: 0, version: 'v1', versionSignature: 'fixture',
          },
    );
    cache.getSearchIndex.mockImplementation(async (_locale, key) =>
      key === signature
        ? {
            entries: [{
              hash: 1,
              table: ITEMS,
              name: 'Old Item',
              nameLower: 'old item',
              subtitle: '',
              subtitleLower: '',
              descLower: '',
            }],
            indexedTables: [ITEMS, PERKS],
            schemaVersion: SEARCH_INDEX_SCHEMA_VERSION,
          }
        : undefined,
    );

    const status = await result<ManifestStatus>({
      type: 'init',
      locale: 'en',
      source: archiveSource,
    });

    expect(status).toMatchObject({
      source: 'archive',
      fromCache: true,
      phase: 'ready',
      version: archiveSource.version,
      versionSignature: signature,
      versionIndex: 42,
      versionId,
      versionDate: archiveSource.date,
      indexedEntryCount: 1,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(cache.putMeta).toHaveBeenCalledWith(
      'en',
      expect.objectContaining({ versionSignature: signature, fetchedAt: expect.any(Number) }),
      metaKey,
    );
    expect(keepSignaturesFromLastPurge()).toEqual(
      expect.arrayContaining(['fixture', signature]),
    );
  });
});
