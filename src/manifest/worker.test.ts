import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DefinitionDetailPayload,
  DefinitionUsage,
  ManifestStatus,
  OverviewContext,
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
import { createReferencePostings } from './referenceIndex';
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
    const target = 0xffff_fffe;
    const data = new Map<number, unknown>([
      [10, { hash: 10, objectives: [{ hash: -2 }, { hash: target }], numString: String(target) }],
      [20, { hash: 20, displayProperties: { ignored: target }, flavorText: { ignored: -2 } }],
      [3, { hash: 3, values: [-2, 0, target], distractor: 4_294_967_291 }],
      [40, { hash: 40, exponent: target }],
      [target, { hash: target, hiddenSelf: -2 }],
    ]);
    const references = createReferencePostings();
    for (const [hash, raw] of data) references.add(hash, raw);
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
    cache.getFullItemReferenceIndex.mockResolvedValue(references.pack());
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

describe('overview context, usage, and stat RPCs', () => {
  const ACTIVITY = 'DestinyActivityDefinition';
  const PRESENTATION = 'DestinyPresentationNodeDefinition';
  const COLLECTIBLE = 'DestinyCollectibleDefinition';
  const OBJECTIVE = 'DestinyObjectiveDefinition';
  const VENDOR = 'DestinyVendorDefinition';
  const RECORD = 'DestinyRecordDefinition';
  const PLUG_SET = 'DestinyPlugSetDefinition';
  const PERK = 'DestinySandboxPerkDefinition';
  const STAT = 'DestinyStatDefinition';
  const STAT_GROUP = 'DestinyStatGroupDefinition';
  const CATEGORY = 'DestinyItemCategoryDefinition';
  const LORE = 'DestinyLoreDefinition';
  const ICON = 'DestinyIconDefinition';

  function entry(
    table: string,
    hash: number,
    name: string,
    extra: Partial<SearchIndexEntry> = {},
  ): SearchIndexEntry {
    const subtitle = extra.subtitle ?? '';
    return {
      table,
      hash,
      name,
      nameLower: name.toLowerCase(),
      subtitle,
      subtitleLower: subtitle.toLowerCase(),
      descLower: '',
      ...extra,
    };
  }

  interface FixtureOptions {
    tables?: Record<string, Record<string, Record<string, unknown>>>;
    items?: Map<number, Record<string, unknown>>;
    entries?: SearchIndexEntry[];
    indexedTables?: string[];
  }

  async function installFixtures(options: FixtureOptions = {}): Promise<void> {
    const tables = options.tables ?? {};
    const items = options.items ?? new Map<number, Record<string, unknown>>();
    const { SEARCH_INDEX_SCHEMA_VERSION } = await import('./idb');
    cache.getMeta.mockImplementation(async (_locale, metaKey) =>
      metaKey
        ? undefined
        : {
            componentPaths: {
              ...paths,
              ...Object.fromEntries(
                Object.keys(tables).map((table) => [table, `/${table}.json`]),
              ),
            },
            fetchedAt: 0,
            version: 'v1',
            versionSignature: 'fixture',
          },
    );
    cache.getSearchIndex.mockResolvedValue({
      entries: options.entries ?? [],
      indexedTables: options.indexedTables ?? [ITEMS, LITE, PERK, ...Object.keys(tables)],
      schemaVersion: SEARCH_INDEX_SCHEMA_VERSION,
    });
    cache.getTableData.mockImplementation(async (_locale, _version, table) => tables[table]);
    cache.getFullItemCompletion.mockResolvedValue(items.size);
    cache.getFullItemRaw.mockImplementation(async (_locale, _version, hash) => {
      const raw = items.get(hash);
      return raw === undefined ? undefined : JSON.stringify(raw);
    });
    const references = createReferencePostings();
    for (const [hash, raw] of items) references.add(hash, raw);
    cache.getFullItemReferenceIndex.mockResolvedValue(references.pack());
    await result({ type: 'init', locale: 'en' });
  }

  it('collects linked notes and presentation-node trails, skipping sockets and translation blocks', async () => {
    const target = 0x900001;
    const rewardHash = 0xa00001;
    const objectiveHash = 0xa00002;
    const longObjectiveHash = 0xa00003;
    const sourceObjectiveHash = 0xa00004;
    const hiddenPlugHash = 0xa00005;
    const hiddenLoreHash = 0xa00006;
    const rootNode = 0xb00001;
    const midNode = 0xb00002;
    const leafNode = 0xb00003;

    await installFixtures({
      tables: {
        [ACTIVITY]: {
          [String(target)]: {
            displayProperties: { name: 'Nightfall' },
            rewards: [{ rewardItems: [{ itemHash: rewardHash }] }],
            objectives: [
              { objectiveHash },
              { objectiveHash: longObjectiveHash },
              { objectiveHash: sourceObjectiveHash },
            ],
            sockets: { socketEntries: [{ plugItemHash: hiddenPlugHash }] },
            translationBlock: { loreHash: hiddenLoreHash },
            parentNodeHashes: [leafNode],
          },
        },
        [OBJECTIVE]: {
          [String(objectiveHash)]: {
            displayProperties: { description: 'Kill enemies' },
            completionValue: 25,
            inProgressValueStyle: 12,
          },
          [String(longObjectiveHash)]: {
            displayProperties: { description: 'x'.repeat(610) },
            completionValue: 1,
            valueStyle: 2,
          },
          [String(sourceObjectiveHash)]: {
            sourceString: 'Source text',
            completionValue: 3,
          },
        },
        [PRESENTATION]: {
          [String(rootNode)]: { displayProperties: { name: 'Collections' } },
          [String(midNode)]: {
            displayProperties: { name: 'Weapons' },
            parentNodeHashes: [rootNode],
          },
          [String(leafNode)]: {
            displayProperties: { name: 'Kinetic' },
            parentNodeHashes: [midNode],
          },
        },
        [LORE]: {
          [String(hiddenLoreHash)]: { displayProperties: { description: 'Hidden lore' } },
        },
      },
      items: new Map([
        [rewardHash, { displayProperties: { name: 'Reward', description: 'A reward' } }],
        [hiddenPlugHash, { displayProperties: { name: 'Plug', description: 'Hidden plug' } }],
      ]),
      entries: [
        entry(ACTIVITY, target, 'Nightfall'),
        entry(ITEMS, rewardHash, 'Reward'),
        entry(OBJECTIVE, objectiveHash, 'Kill'),
        entry(OBJECTIVE, longObjectiveHash, 'Long'),
        entry(OBJECTIVE, sourceObjectiveHash, 'Source'),
        entry(ITEMS, hiddenPlugHash, 'Plug'),
        entry(LORE, hiddenLoreHash, 'Lore'),
        entry(PRESENTATION, rootNode, 'Collections'),
        entry(PRESENTATION, midNode, 'Weapons'),
        entry(PRESENTATION, leafNode, 'Kinetic'),
      ],
    });

    const context = await result<OverviewContext>({
      type: 'getOverviewContext', table: ACTIVITY, hash: target,
    });

    expect(context.notes).toEqual({
      [`${ITEMS}:${rewardHash}`]: { description: 'A reward' },
      [`${OBJECTIVE}:${objectiveHash}`]: {
        description: 'Kill enemies', goal: 25, goalStyle: 12,
      },
      [`${OBJECTIVE}:${longObjectiveHash}`]: {
        description: `${'x'.repeat(600)}…`, goal: 1, goalStyle: 2,
      },
      [`${OBJECTIVE}:${sourceObjectiveHash}`]: {
        description: 'Source text', goal: 3,
      },
    });
    expect(context.notes).not.toHaveProperty(`${ITEMS}:${hiddenPlugHash}`);
    expect(context.notes).not.toHaveProperty(`${LORE}:${hiddenLoreHash}`);
    expect(context.trails.map((trail) => trail.map((node) => [
      node.table, node.hash, node.name,
    ]))).toEqual([
      [
        [PRESENTATION, rootNode, 'Collections'],
        [PRESENTATION, midNode, 'Weapons'],
        [PRESENTATION, leafNode, 'Kinetic'],
      ],
    ]);

    const missing = await result<OverviewContext>({
      type: 'getOverviewContext', table: ACTIVITY, hash: 0xdeadbeef,
    });
    expect(missing).toEqual({ notes: {}, trails: [] });
  });

  it('lists every place in the presentation tree once, with badges last', async () => {
    const target = 0x900011;
    const badges = 498_211_331;
    const badge = 0xb00011;
    const itemsRoot = 0xb00012;
    const weapons = 0xb00013;
    await installFixtures({
      tables: {
        [ACTIVITY]: { [String(target)]: { parentNodeHashes: [badge, weapons, weapons] } },
        [PRESENTATION]: {
          [String(badges)]: { displayProperties: { name: 'Badges' } },
          [String(badge)]: { displayProperties: { name: 'Exotics' }, parentNodeHashes: [badges] },
          [String(itemsRoot)]: { displayProperties: { name: 'Items' } },
          [String(weapons)]: { displayProperties: { name: 'Weapons' }, parentNodeHashes: [itemsRoot] },
        },
      },
      items: new Map(),
      entries: [
        entry(ACTIVITY, target, 'Target'),
        entry(PRESENTATION, badges, 'Badges'),
        entry(PRESENTATION, badge, 'Exotics'),
        entry(PRESENTATION, itemsRoot, 'Items'),
        entry(PRESENTATION, weapons, 'Weapons'),
      ],
    });
    const { trails } = await result<OverviewContext>({
      type: 'getOverviewContext', table: ACTIVITY, hash: target,
    });
    expect(trails.map((trail) => trail.map(({ name }) => name))).toEqual([
      ['Items', 'Weapons'],
      ['Badges', 'Exotics'],
    ]);
  });

  it('reads the set bonuses that armor links to through its set', async () => {
    const SET = 'DestinyEquipableItemSetDefinition';
    const armor = 0x910001;
    const setHash = 0x910002;
    const twoPiece = 0x910003;
    const fourPiece = 0x910004;
    const unindexed = 0x910005;

    await installFixtures({
      tables: {
        [SET]: {
          [String(setHash)]: {
            displayProperties: { name: 'Set' },
            setPerks: [
              { requiredSetCount: 2, sandboxPerkHash: twoPiece },
              { requiredSetCount: 4, sandboxPerkHash: fourPiece },
              { requiredSetCount: 4, sandboxPerkHash: unindexed },
              { requiredSetCount: 0, sandboxPerkHash: twoPiece },
            ],
          },
        },
        [PERK]: {
          [String(twoPiece)]: {
            displayProperties: { name: 'Tension', description: ' Faster reloads. ' },
          },
          [String(fourPiece)]: { displayProperties: { name: 'Release' } },
          [String(unindexed)]: { displayProperties: { name: 'Hidden' } },
        },
      },
      items: new Map([[armor, {
        displayProperties: { name: 'Greaves' },
        equippingBlock: { equipableItemSetHash: setHash },
      }]]),
      entries: [
        entry(ITEMS, armor, 'Greaves'),
        entry(SET, setHash, 'Set'),
        entry(PERK, twoPiece, 'Tension'),
        entry(PERK, fourPiece, 'Release'),
      ],
    });

    const context = await result<OverviewContext>({
      type: 'getOverviewContext', table: ITEMS, hash: armor,
    });
    expect(context.setBonuses).toEqual([
      {
        perk: expect.objectContaining({ table: PERK, hash: twoPiece, name: 'Tension' }),
        pieces: 2,
        description: 'Faster reloads.',
      },
      {
        perk: expect.objectContaining({ table: PERK, hash: fourPiece, name: 'Release' }),
        pieces: 4,
        description: '',
      },
    ]);
  });

  it('falls back to collectible parents and terminates presentation node cycles', async () => {
    const recordHash = 0xc00010;
    const collectibleHash = 0xc00011;
    const cycleA = 0xd00001;
    const cycleB = 0xd00002;
    const selfNode = 0xd00003;

    await installFixtures({
      tables: {
        [RECORD]: {
          [String(recordHash)]: {
            displayProperties: { name: 'Record' },
            collectibleHash,
          },
        },
        [COLLECTIBLE]: {
          [String(collectibleHash)]: {
            displayProperties: { name: 'Collectible' },
            parentNodeHashes: [cycleA],
          },
        },
        [PRESENTATION]: {
          [String(cycleA)]: {
            displayProperties: { name: 'Cycle A' },
            parentNodeHashes: [cycleB],
          },
          [String(cycleB)]: {
            displayProperties: { name: 'Cycle B' },
            parentNodeHashes: [cycleA],
          },
          [String(selfNode)]: {
            displayProperties: { name: 'Self' },
            parentNodeHashes: [selfNode],
          },
        },
      },
      entries: [
        entry(RECORD, recordHash, 'Record'),
        entry(COLLECTIBLE, collectibleHash, 'Collectible'),
        entry(PRESENTATION, cycleA, 'Cycle A'),
        entry(PRESENTATION, cycleB, 'Cycle B'),
        entry(PRESENTATION, selfNode, 'Self'),
      ],
    });

    const context = await result<OverviewContext>({
      type: 'getOverviewContext', table: RECORD, hash: recordHash,
    });
    expect(context.trails).toHaveLength(1);
    expect(context.trails[0]!.map((node) => node.hash)).toEqual([cycleB, cycleA]);
    expect(context.trails[0]!.map((node) => node.name)).toEqual(['Cycle B', 'Cycle A']);

    const self = await result<OverviewContext>({
      type: 'getOverviewContext', table: PRESENTATION, hash: selfNode,
    });
    expect(self.trails).toHaveLength(1);
    expect(self.trails[0]!.map((node) => node.hash)).toEqual([selfNode]);
  });

  it('reports direct usage by table with the field of each link and excludes self and duplicates', async () => {
    const target = 0x400001;
    const gear = 0x400002;
    const unindexedGear = 0x400004;
    const otherItem = 0x400005;
    const raid = 0x500001;
    const strike = 0x500002;
    const vendor = 0x500003;

    const items = new Map<number, Record<string, unknown>>([
      [target, {
        displayProperties: { name: 'Reward Item' },
        itemType: 3,
        relatedItemHash: target,
      }],
      [gear, {
        displayProperties: { name: 'Gear One' },
        itemType: 3,
        value: { itemValue: [{ itemHash: target }] },
      }],
      [unindexedGear, {
        displayProperties: { name: 'Unindexed Gear' },
        itemType: 9,
        preview: { previewItemHash: target },
      }],
    ]);
    const tables = {
      [ACTIVITY]: {
        [String(raid)]: {
          displayProperties: { name: 'Raid' },
          rewards: [{
            rewardItems: [
              { itemHash: target, quantity: 1 },
              { itemHash: target, quantity: 2 },
            ],
          }],
        },
        [String(strike)]: {
          displayProperties: { name: 'Strike' },
          rewards: [{
            rewardItems: [{ itemHash: otherItem }, { itemHash: target }],
          }],
        },
      },
      [VENDOR]: {
        [String(vendor)]: {
          displayProperties: { name: 'Vendor' },
          itemList: [{ itemHash: target, currencies: [] }],
        },
      },
    };

    await installFixtures({
      tables,
      items,
      entries: [
        entry(ITEMS, target, 'Reward Item'),
        entry(ITEMS, gear, 'Gear One', { itemType: 3 }),
        entry(ACTIVITY, raid, 'Raid'),
        entry(ACTIVITY, strike, 'Strike'),
        entry(VENDOR, vendor, 'Vendor'),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ITEMS, hash: target,
    });
    expect(usage.itemsIncluded).toBe(true);
    expect(usage.foundOn).toEqual([]);
    const groups = new Map(usage.direct.map((group) => [group.key, group]));
    expect([...groups.keys()].sort()).toEqual([ACTIVITY, ITEMS, VENDOR].sort());

    const activityGroup = groups.get(ACTIVITY)!;
    expect(activityGroup.total).toBe(2);
    expect(activityGroup.entries.map((item) => [item.hash, item.name, item.field])).toEqual([
      [raid, 'Raid', 'rewards[].rewardItems[].itemHash'],
      [strike, 'Strike', 'rewards[].rewardItems[].itemHash'],
    ]);

    const vendorGroup = groups.get(VENDOR)!;
    expect(vendorGroup.entries.map((item) => [item.hash, item.name, item.field])).toEqual([
      [vendor, 'Vendor', 'itemList[].itemHash'],
    ]);

    const itemGroup = groups.get(ITEMS)!;
    expect(itemGroup.total).toBe(2);
    expect(itemGroup.entries.map((item) => [
      item.hash, item.name, item.subtitle, item.field,
    ])).toEqual([
      [gear, 'Gear One', '', 'value.itemValue[].itemHash'],
      [unindexedGear, '', 'Inventory Item', 'preview.previewItemHash'],
    ]);
    expect(itemGroup.fields).toEqual([
      { path: 'value.itemValue[].itemHash', total: 1 },
      { path: 'preview.previewItemHash', total: 1 },
    ]);
    expect(itemGroup.entries.some((item) => item.hash === target)).toBe(false);
  });

  it('excludes a definition that references itself in its own table', async () => {
    const target = 0x510001;
    const other = 0x510002;

    await installFixtures({
      tables: {
        [ACTIVITY]: {
          [String(target)]: {
            displayProperties: { name: 'Loop' },
            relatedActivityHashes: [target, other],
          },
          [String(other)]: {
            displayProperties: { name: 'Other' },
            relatedActivityHashes: [target],
          },
        },
      },
      entries: [
        entry(ACTIVITY, target, 'Loop'),
        entry(ACTIVITY, other, 'Other'),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: target,
    });
    expect(usage.direct).toHaveLength(1);
    expect(usage.direct[0]).toMatchObject({ key: ACTIVITY, total: 1 });
    expect(usage.direct[0]!.entries.map((item) => [item.hash, item.name, item.field]))
      .toEqual([[other, 'Other', 'relatedActivityHashes[]']]);
    expect(usage.foundOn).toEqual([]);
  });

  it('does not report usage that only shares a hash with a twin definition in another table', async () => {
    const target = 0x730001;
    const twinOnly = 0x730002;
    const realUser = 0x730003;

    await installFixtures({
      tables: {
        [VENDOR]: {
          [String(twinOnly)]: {
            displayProperties: { name: 'Twin Only' },
            tierTypeHash: target,
          },
          [String(realUser)]: {
            displayProperties: { name: 'Real User' },
            activityHash: target,
          },
        },
      },
      entries: [
        entry(ACTIVITY, target, 'Activity'),
        entry('DestinyItemTierTypeDefinition', target, 'Twin Tier'),
        entry(VENDOR, twinOnly, 'Twin Only'),
        entry(VENDOR, realUser, 'Real User'),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: target,
    });
    const vendor = usage.direct.find((group) => group.key === VENDOR);
    expect(vendor?.total).toBe(1);
    expect(vendor?.entries.map((item) => [item.hash, item.field])).toEqual([
      [realUser, 'activityHash'],
    ]);
    expect(usage.direct.flatMap((group) => group.entries).some((item) => item.hash === twinOnly))
      .toBe(false);
  });

  it('never counts the hash of a vendor or plug category as a use', async () => {
    const target = 0x740001;
    const assetOnly = 0x740002;
    const realUser = 0x740003;

    await installFixtures({
      tables: {
        [VENDOR]: {
          [String(assetOnly)]: {
            displayProperties: { name: 'Hash Holder' },
            artArrangementHash: target,
            categories: [{ categoryHash: target }],
            plug: { plugCategoryHash: target },
          },
          [String(realUser)]: {
            displayProperties: { name: 'Real User' },
            activityHash: target,
          },
        },
      },
      entries: [
        entry(ACTIVITY, target, 'Activity'),
        entry(VENDOR, assetOnly, 'Hash Holder'),
        entry(VENDOR, realUser, 'Real User'),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: target,
    });
    const vendor = usage.direct.find((group) => group.key === VENDOR);
    expect(vendor?.total).toBe(1);
    expect(vendor?.entries.map((item) => [item.hash, item.field])).toEqual([
      [realUser, 'activityHash'],
    ]);
  });

  it('does not take an entry that repeats its own hash for a user of its twin', async () => {
    const shared = 0x750001;
    const realUser = 0x750002;

    await installFixtures({
      tables: {
        [VENDOR]: {
          [String(shared)]: { displayProperties: { name: 'Twin' }, hash: shared, patternHash: shared },
          [String(realUser)]: { displayProperties: { name: 'Real User' }, activityHash: shared },
        },
      },
      entries: [
        entry(ACTIVITY, shared, 'Activity'),
        entry(VENDOR, shared, 'Twin'),
        entry(VENDOR, realUser, 'Real User'),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: shared,
    });
    expect(usage.direct.flatMap((group) => group.entries).map((item) => item.hash)).toEqual([realUser]);
  });

  it('takes categories from the search index before the full items arrive, and no plain small number', async () => {
    const helmet = 0x10001;
    const boots = 0x10002;
    const gun = 0x10003;
    const boundary = 0x620001;
    const small = 0x620002;
    const emptyMarker = 0x620003;

    await installFixtures({
      tables: {
        [ACTIVITY]: {
          [String(boundary)]: {
            displayProperties: { name: 'Boundary' },
            boundaryRef: 65536,
            smallRef: 65535,
          },
          [String(small)]: {
            displayProperties: { name: 'Small' },
            smallRef: 65535,
            enumValue: 42,
          },
          [String(emptyMarker)]: {
            displayProperties: { name: 'Empty Marker' },
            emptyRef: 2166136261,
          },
        },
      },
      entries: [
        entry(ITEMS, helmet, 'Helmet', { itemType: 2, itemCategoryHashes: [10, 20] }),
        entry(ITEMS, boots, 'Boots', { itemType: 2, itemCategoryHashes: [10] }),
        entry(ITEMS, gun, 'Gun', { itemType: 3, itemCategoryHashes: [20] }),
        entry(ACTIVITY, boundary, 'Boundary'),
        entry(ACTIVITY, small, 'Small'),
        entry(ACTIVITY, emptyMarker, 'Empty Marker'),
      ],
    });
    cache.getFullItemCompletion.mockResolvedValue(undefined);

    const category = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: CATEGORY, hash: 10,
    });
    expect(category.itemsIncluded).toBe(true);
    expect(category.foundOn).toEqual([]);
    expect(category.direct).toHaveLength(1);
    expect(category.direct[0]).toMatchObject({ key: ITEMS, total: 2 });
    expect(category.direct[0]!.entries.map((item) => [item.hash, item.name, item.field]))
      .toEqual([
        [boots, 'Boots', 'itemCategoryHashes[]'],
        [helmet, 'Helmet', 'itemCategoryHashes[]'],
      ]);

    const missingCategory = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: CATEGORY, hash: 30,
    });
    expect(missingCategory.direct).toEqual([]);

    const smallNonCategory = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: 10,
    });
    expect(smallNonCategory.direct).toEqual([]);
    expect(smallNonCategory.foundOn).toEqual([]);
    expect(smallNonCategory.itemsIncluded).toBe(false);

    const boundaryUsage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: 65536,
    });
    expect(boundaryUsage.direct).toHaveLength(1);
    expect(boundaryUsage.direct[0]).toMatchObject({ key: ACTIVITY, total: 1 });
    expect(boundaryUsage.direct[0]!.entries.map((item) => [item.hash, item.field]))
      .toEqual([[boundary, 'boundaryRef']]);

    const smallUsage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: 65535,
    });
    expect(smallUsage.direct).toEqual([]);

    const emptyUsage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: 2166136261,
    });
    expect(emptyUsage.direct).toEqual([]);
  });

  it('tells a small plug set hash from equal numbers by the field that holds it', async () => {
    const plug = 0x93000001;
    const gun = 0x93000002;
    const bystander = 0x93000003;
    const smallSet = 669;

    await installFixtures({
      tables: {
        [PLUG_SET]: { [String(smallSet)]: { hash: smallSet, reusablePlugItems: [{ plugItemHash: plug }] } },
      },
      items: new Map<number, Record<string, unknown>>([
        [plug, { displayProperties: { name: 'Kill Clip' }, plug: {} }],
        [gun, {
          displayProperties: { name: 'Gun' },
          index: 4,
          sockets: { socketEntries: [{ reusablePlugSetHash: smallSet }] },
        }],
        [bystander, {
          displayProperties: { name: 'Bystander' },
          index: smallSet,
          itemCategoryHashes: [smallSet],
          sockets: { socketEntries: [] },
        }],
      ]),
      entries: [
        entry(ITEMS, plug, 'Kill Clip', { itemType: 19 }),
        entry(ITEMS, gun, 'Gun', { itemType: 3 }),
        entry(ITEMS, bystander, 'Bystander', { itemType: 3 }),
        entry(PLUG_SET, smallSet, ''),
      ],
    });

    const plugSet = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: PLUG_SET, hash: smallSet,
    });
    expect(plugSet.direct.map(({ key, total, fields }) => ({ key, total, fields }))).toEqual([{
      key: ITEMS,
      total: 1,
      fields: [{ path: 'sockets.socketEntries[].reusablePlugSetHash', total: 1 }],
    }]);
    expect(plugSet.direct[0]!.entries[0]!.hash).toBe(gun);

    const perk = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ITEMS, hash: plug,
    });
    expect(perk.foundOn.flatMap(({ entries }) => entries).map(({ name }) => name)).toEqual(['Gun']);
  });

  it('counts every field of a long group, not only those of the entries it sends', async () => {
    const stat = 0x94000001;
    const items = new Map<number, Record<string, unknown>>();
    for (let index = 0; index < 600; index += 1) {
      items.set(0x95000000 + index, {
        investmentStats: [{ statTypeHash: stat, value: 1 }],
        ...(index < 550 ? { stats: { stats: { [String(stat)]: { statHash: stat, value: 1 } } } } : {}),
      });
    }
    await installFixtures({ items });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: 'DestinyStatDefinition', hash: stat,
    });
    expect(usage.direct[0]!.entries).toHaveLength(500);
    expect(usage.direct[0]).toMatchObject({
      total: 600,
      fields: [
        { path: 'investmentStats[].statTypeHash', total: 600 },
        { path: 'stats.stats{}.statHash', total: 550 },
      ],
    });
  });

  it('builds the item index from the saved items when there is none in the current format', async () => {
    const target = 0x96000001;
    const user = 0x96000002;
    const items = new Map<number, Record<string, unknown>>([
      [user, { displayProperties: { name: 'User' }, preview: { previewItemHash: target } }],
    ]);
    await installFixtures({ items, entries: [entry(ITEMS, user, 'User')] });
    cache.getFullItemReferenceIndex.mockResolvedValue(undefined);
    cache.iterateFullItems.mockClear();
    cache.iterateFullItems.mockImplementation(async (_locale, _version, visit) => {
      for (const [hash, raw] of items) visit(hash, JSON.stringify(raw));
      return true;
    });

    const query = { type: 'getDefinitionUsage', table: ITEMS, hash: target } as const;
    const [first, second] = await Promise.all([
      result<DefinitionUsage>({ ...query }),
      result<DefinitionUsage>({ ...query }),
    ]);
    expect(first.direct[0]).toMatchObject({ key: ITEMS, total: 1 });
    expect(second).toEqual(first);
    expect(cache.iterateFullItems).toHaveBeenCalledOnce();
    expect(cache.putFullItemReferenceIndex).toHaveBeenCalledOnce();
  });

  it('finds gear carrying a plug through plug sets and direct sockets, grouped by item type', async () => {
    const plug = 0x90000001;
    const signedPlug = plug | 0;
    expect(signedPlug).toBeLessThan(0);
    const plugSet = 0x90000002;
    const gun = 0x90000003;
    const sidearm = 0x90000004;
    const helmet = 0x90000005;
    const gauntlets = 0x90000006;
    const ghost = 0x90000007;
    const consumable = 0x90000008;
    const banner = 0x90000009;

    const items = new Map<number, Record<string, unknown>>([
      [plug, {
        displayProperties: { name: 'Barrel' },
        itemType: 19,
        plug: { plugCategoryIdentifier: 'barrels' },
      }],
      [gun, {
        displayProperties: { name: 'Gun' },
        itemType: 3,
        sockets: { socketEntries: [{ reusablePlugSetHash: plugSet }] },
      }],
      [sidearm, {
        displayProperties: { name: 'Sidearm' },
        itemType: 3,
        sockets: { socketEntries: [{ plugItemHash: plug }] },
      }],
      [helmet, {
        displayProperties: { name: 'Helmet' },
        itemType: 2,
        sockets: { socketEntries: [{ reusablePlugSetHash: plugSet }] },
      }],
      [gauntlets, {
        displayProperties: { name: 'Gauntlets' },
        itemType: 2,
        preview: { previewItemHash: plug },
      }],
      [ghost, {
        displayProperties: { name: 'Ghost' },
        itemType: 24,
        sockets: { socketEntries: [{ reusablePlugSetHash: plugSet }] },
      }],
      [consumable, {
        displayProperties: { name: 'Consumable' },
        itemType: 9,
        preview: { previewItemHash: plug },
      }],
      [banner, {
        displayProperties: { name: 'Clan Banner' },
        itemType: 17,
        sockets: { socketEntries: [{ singleInitialItemHash: plug }] },
      }],
    ]);

    await installFixtures({
      tables: {
        [PLUG_SET]: {
          [String(plugSet)]: {
            displayProperties: { name: 'Barrel Set' },
            reusablePlugItems: [{ plugItemHash: signedPlug }],
          },
        },
      },
      items,
      entries: [
        entry(ITEMS, plug, 'Barrel', { itemType: 19 }),
        entry(ITEMS, gun, 'Gun', { itemType: 3 }),
        entry(ITEMS, sidearm, 'Sidearm', { itemType: 3 }),
        entry(ITEMS, helmet, 'Helmet', { itemType: 2 }),
        entry(ITEMS, gauntlets, 'Gauntlets', { itemType: 2 }),
        entry(ITEMS, ghost, 'Ghost', { itemType: 24 }),
        entry(ITEMS, consumable, 'Consumable', { itemType: 9 }),
        entry(ITEMS, banner, 'Clan Banner', { itemType: 17 }),
        entry(PLUG_SET, plugSet, 'Barrel Set'),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ITEMS, hash: plug,
    });
    expect(usage.itemsIncluded).toBe(true);
    const direct = new Map(usage.direct.map((group) => [group.key, group]));
    expect(direct.get(PLUG_SET)?.entries.map((item) => [item.hash, item.name, item.field]))
      .toEqual([[plugSet, 'Barrel Set', 'reusablePlugItems[].plugItemHash']]);
    expect(direct.get(ITEMS)?.entries.map((item) => [item.hash, item.name, item.field]))
      .toEqual([
        [consumable, 'Consumable', 'preview.previewItemHash'],
        [gauntlets, 'Gauntlets', 'preview.previewItemHash'],
      ]);

    expect(usage.foundOn.map((group) => [group.key, group.total])).toEqual([
      ['weapons', 2],
      ['armor', 1],
      ['gear', 2],
    ]);
    expect(usage.foundOn.map((group) => [
      group.key,
      group.entries.map((item) => [item.name, item.field]),
    ])).toEqual([
      ['weapons', [['Gun', undefined], ['Sidearm', undefined]]],
      ['armor', [['Helmet', undefined]]],
      ['gear', [['Clan Banner', undefined], ['Ghost', undefined]]],
    ]);
  });

  it('finds gear carrying a perk through its plug and plug set', async () => {
    const perk = 0x91000001;
    const plug = 0x91000002;
    const plugSet = 0x91000003;
    const gun = 0x91000004;

    await installFixtures({
      tables: {
        [PERK]: {
          [String(perk)]: { displayProperties: { name: 'Rampage' } },
        },
        [PLUG_SET]: {
          [String(plugSet)]: {
            reusablePlugItems: [{ plugItemHash: plug }],
          },
        },
      },
      items: new Map([
        [plug, {
          displayProperties: { name: 'Rampage Plug' },
          plug: { plugCategoryIdentifier: 'perks' },
          perks: [{ perkHash: perk }],
        }],
        [gun, {
          displayProperties: { name: 'Gun' },
          itemType: 3,
          sockets: { socketEntries: [{ reusablePlugSetHash: plugSet }] },
        }],
      ]),
      entries: [
        entry(PERK, perk, 'Rampage'),
        entry(ITEMS, plug, 'Rampage Plug', { itemType: 19 }),
        entry(ITEMS, gun, 'Gun', { itemType: 3 }),
        entry(PLUG_SET, plugSet, 'Rampage Set'),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: PERK, hash: perk,
    });
    expect(usage.itemsIncluded).toBe(true);
    const direct = new Map(usage.direct.map((group) => [group.key, group]));
    expect(direct.get(ITEMS)?.entries.map((item) => [item.hash, item.name, item.field]))
      .toEqual([[plug, 'Rampage Plug', 'perks[].perkHash']]);
    expect(usage.foundOn.map((group) => [
      group.key,
      group.entries.map((item) => [item.hash, item.name]),
    ])).toEqual([['weapons', [[gun, 'Gun']]]]);
  });

  it('names every kind of gear that can hold a mod, also where kinds share a type', async () => {
    const mod = 0x93000001;
    const gear = [
      [0x93000002, 'Cloak', 'Hunter Cloak', 'Legendary'],
      [0x93000003, 'Mark', 'Titan Mark', 'Legendary'],
      [0x93000004, 'Bond', 'Warlock Bond', 'Legendary'],
      [0x93000005, 'Exotic Cloak', 'Hunter Cloak', 'Exotic'],
    ] as const;

    await installFixtures({
      tables: {},
      items: new Map<number, Record<string, unknown>>([
        [mod, { displayProperties: { name: 'Bomber' }, plug: { plugCategoryIdentifier: 'mods' } }],
        ...gear.map(([hash, name, itemTypeDisplayName]) => [hash, {
          displayProperties: { name },
          itemType: 2,
          itemSubType: 30,
          itemTypeDisplayName,
          sockets: { socketEntries: [{ singleInitialItemHash: mod }] },
        }] as const),
      ]),
      entries: [
        entry(ITEMS, mod, 'Bomber', { itemType: 19 }),
        ...gear.map(([hash, name, kind, tier]) =>
          entry(ITEMS, hash, name, { itemType: 2, itemSubType: 30, subtitle: `${tier} ${kind}` })),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ITEMS, hash: mod,
    });
    expect(usage.foundOn.flatMap(({ entries }) => entries).map(({ name, kind }) => [name, kind])).toEqual([
      ['Bond', 'Warlock Bond'],
      ['Cloak', 'Hunter Cloak'],
      ['Exotic Cloak', 'Hunter Cloak'],
      ['Mark', 'Titan Mark'],
    ]);
  });

  it('reports icon usage for table icon hashes and lite item icons', async () => {
    const icon = 0x92000001;
    const activity = 0x92000002;
    const item = 0x92000003;

    await installFixtures({
      tables: {
        [ACTIVITY]: {
          [String(activity)]: {
            displayProperties: { name: 'Styled Activity', iconHash: icon },
          },
        },
        [LITE]: {
          [String(item)]: {
            displayProperties: { name: 'Icon Item', iconHash: icon },
          },
        },
      },
      items: new Map([
        [item, {
          displayProperties: { name: 'Icon Item', iconHash: icon },
        }],
      ]),
      entries: [
        entry(ACTIVITY, activity, 'Styled Activity'),
        entry(ITEMS, item, 'Icon Item'),
      ],
    });

    const usage = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ICON, hash: icon,
    });
    expect(usage.itemsIncluded).toBe(true);
    const direct = new Map(usage.direct.map((group) => [group.key, group]));
    expect(direct.get(ACTIVITY)?.entries.map((item) => [item.hash, item.field]))
      .toEqual([[activity, 'displayProperties.iconHash']]);
    expect(direct.get(ITEMS)?.entries.map((item) => [item.hash, item.field]))
      .toEqual([[item, 'displayProperties.iconHash']]);
  });

  it('invalidates the per-table index after a table reload and after a manifest reset', async () => {
    const target = 0x710000;
    const activityHash = 0xa10001;
    const tables: Record<string, Record<string, Record<string, unknown>>> = {
      [ACTIVITY]: {
        [String(activityHash)]: {
          displayProperties: { name: 'Activity' },
          relatedActivityHashes: [target],
        },
      },
    };

    await installFixtures({
      tables,
      entries: [entry(ACTIVITY, activityHash, 'Activity')],
    });

    const first = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: target,
    });
    expect(first.direct).toHaveLength(1);
    expect(first.direct[0]!.entries[0]).toMatchObject({
      hash: activityHash, name: 'Activity', field: 'relatedActivityHashes[]',
    });

    tables[ACTIVITY] = {
      [String(activityHash)]: {
        displayProperties: { name: 'Activity' },
        playlistItems: [{ activityHash: target }],
      },
    };
    await result({ type: 'loadTable', table: ACTIVITY });
    const reloaded = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: target,
    });
    expect(reloaded.direct).toHaveLength(1);
    expect(reloaded.direct[0]!.entries[0]).toMatchObject({
      hash: activityHash, field: 'playlistItems[].activityHash',
    });

    tables[ACTIVITY] = {
      [String(activityHash)]: {
        displayProperties: { name: 'Activity' },
        defaultFreeroamActivityHash: target,
      },
    };
    await result({ type: 'init', locale: 'en' });
    const reset = await result<DefinitionUsage>({
      type: 'getDefinitionUsage', table: ACTIVITY, hash: target,
    });
    expect(reset.direct).toHaveLength(1);
    expect(reset.direct[0]!.entries[0]).toMatchObject({
      hash: activityHash, field: 'defaultFreeroamActivityHash',
    });
  });

  it('orders overview stats by the stat group, hides off-panel stats, and records investment for panel stats', async () => {
    const item = 0x200001;
    const plainItem = 0x200002;
    const statGroup = 0x300001;

    await installFixtures({
      tables: {
        [STAT_GROUP]: {
          [String(statGroup)]: {
            scaledStats: [
              { statHash: 7002, displayAsNumeric: true },
              { statHash: 7001 },
              { statHash: 7004 },
              { statHash: 7003 },
              { statHash: 7005 },
            ],
          },
        },
        [STAT]: {
          '7001': { displayProperties: { name: 'Impact', description: 'Damage per shot' } },
          '7002': { displayProperties: { name: 'Range' } },
          '7003': { displayProperties: { name: 'Stability' } },
          '7004': { displayProperties: { name: 'Reload Speed' } },
          '7005': { displayProperties: { name: 'Unlisted stat' } },
          '7006': { displayProperties: { name: '' } },
          '7009': { displayProperties: { name: 'Aim assist' } },
          '7010': { displayProperties: { name: 'Recoil' } },
        },
      },
      items: new Map([
        [item, {
          displayProperties: { name: 'Test Weapon' },
          stats: {
            statGroupHash: statGroup,
            stats: {
              '7001': { value: 50, displayMaximum: 80 },
              '7002': { value: 20, displayMaximum: 50 },
              '7003': { value: 7, displayMaximum: 0, maximum: 10 },
              '7004': { value: 0, displayMaximum: 30 },
              '7006': { value: 9 },
              '7009': { value: 3, displayMaximum: 100 },
              '7010': { value: 4, displayMaximum: 50 },
            },
          },
          investmentStats: [
            { statTypeHash: 7001, value: 12 },
            { statTypeHash: 7001, value: 3 },
            { statTypeHash: 7002, value: 5, isConditionallyActive: true },
            { statTypeHash: 7009, value: 9 },
          ],
        }],
        [plainItem, {
          displayProperties: { name: 'Plain' },
          stats: { stats: { '7001': { value: 15, displayMaximum: 100 } } },
        }],
      ]),
      entries: [
        entry(ITEMS, item, 'Test Weapon'),
        entry(ITEMS, plainItem, 'Plain'),
      ],
    });

    const detail = await result<DefinitionDetailPayload>({
      type: 'getDefinition', table: ITEMS, hash: item,
    });
    expect(detail.overview?.stats).toEqual([
      {
        statHash: 7002,
        name: 'Range',
        value: 20,
        maximumValue: 50,
        isBar: false,
        investment: 0,
      },
      {
        statHash: 7001,
        name: 'Impact',
        description: 'Damage per shot',
        value: 50,
        maximumValue: 80,
        isBar: true,
        investment: 15,
      },
      {
        statHash: 7004,
        name: 'Reload Speed',
        value: 0,
        maximumValue: 30,
        isBar: false,
        investment: 0,
      },
      {
        statHash: 7003,
        name: 'Stability',
        value: 7,
        maximumValue: 10,
        isBar: true,
        investment: 0,
      },
      {
        statHash: 7009,
        name: 'Aim assist',
        value: 3,
        maximumValue: 100,
        isBar: true,
        isHidden: true,
      },
      {
        statHash: 7010,
        name: 'Recoil',
        value: 4,
        maximumValue: 50,
        isBar: true,
        isHidden: true,
      },
    ]);

    const plain = await result<DefinitionDetailPayload>({
      type: 'getDefinition', table: ITEMS, hash: plainItem,
    });
    expect(plain.overview?.stats).toEqual([
      {
        statHash: 7001,
        name: 'Impact',
        description: 'Damage per shot',
        value: 15,
        maximumValue: 100,
        isBar: true,
      },
    ]);
    expect(plain.overview?.stats?.[0]).not.toHaveProperty('isHidden');
  });
});
