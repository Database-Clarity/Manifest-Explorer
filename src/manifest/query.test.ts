import { describe, expect, it, vi } from 'vitest';
import type { SearchFilters, SearchIndexEntry } from '../types/manifest';
import { groupSearchResults, parseSearchQuery, rankSearchEntries, scoreAndFilterEntries } from './query';
import { ARTIFACT_PERKS_TABLE } from './tables';

const ITEMS = 'DestinyInventoryItemDefinition';
const LITE = 'DestinyInventoryItemLiteDefinition';
const PERKS = 'DestinySandboxPerkDefinition';
const HIGH_HASH = 0xffff_fffe;
const filters: SearchFilters = {
  table: 'all', tierTypes: [], damageTypes: [], classTypes: [], itemTypes: [],
  itemCategoryHashes: [], includeUnnamed: false, unnamedMode: 'never', onlyRedacted: false,
};

function entry(hash: number, table: string, name: string, extra?: Partial<SearchIndexEntry>): SearchIndexEntry {
  return {
    hash, table, name, nameLower: name.toLowerCase(), subtitle: '', subtitleLower: '', descLower: '',
    ...extra,
  };
}

describe('ranked search pages', () => {
  it('only reads DTO fields for the requested page and preserves fair group expansion', () => {
    const entries = Array.from({ length: 1_003 }, (_, i) =>
      entry((i * 919) % 1_003, i % 13 === 0 ? PERKS : LITE, `Entry ${i % 7}`),
    );
    const parsed = parseSearchQuery('', [LITE, PERKS]);
    const categoryMap = new Map<number, string>();
    const all = scoreAndFilterEntries(entries, parsed, filters, 'relevance', categoryMap).items;
    const reads = vi.fn(() => undefined);
    for (const candidate of entries) Object.defineProperty(candidate, 'icon', { get: reads });

    const ranked = rankSearchEntries(entries, parsed, filters, 'relevance', categoryMap, undefined, true);
    expect(reads).not.toHaveBeenCalled();
    const materialized = new Set<number>();
    for (const limit of [0, 1, 23, 215, 8, 661, entries.length]) {
      reads.mockClear();
      const expected = groupSearchResults(all, limit);
      const page = ranked.page(limit);
      expect(page).toMatchObject({ ...expected, totalMatches: entries.length });
      expect(reads).toHaveBeenCalledTimes(expected.items.filter((item) => !materialized.has(item.hash)).length);
      for (const item of page.items) materialized.add(item.hash);
    }

    const flat = rankSearchEntries(entries, parsed, filters, 'relevance', categoryMap);
    for (const limit of [1, 110, 53, 400, entries.length]) {
      expect(flat.page(limit).items).toEqual(all.slice(0, limit));
    }
  });
});

describe('structured query candidates', () => {
  const entries = [
    entry(HIGH_HASH, PERKS, 'Shared'),
    entry(HIGH_HASH, ITEMS, 'Shared', { isArtifactPerk: true }),
    entry(42, ITEMS, '', { descLower: 'contains a needle', tierType: 5 }),
    entry(43, PERKS, ''),
    entry(44, ITEMS, 'Needle', { tierType: 5 }),
  ];
  const hashLookup = vi.fn((hash: number) => entries.filter((row) => row.hash === hash));
  const tableLookup = vi.fn((key: string) => {
    const rows = entries.filter((row) =>
      key === 'artifact perks' ? row.isArtifactPerk : key === 'inventoryitem'
        ? row.table === ITEMS
        : row.table === PERKS,
    );
    return { entries: rows, count: rows.length, unnamedCount: rows.filter((row) => !row.name).length };
  });
  const entryLookup = { byHash: hashLookup, byTable: tableLookup, unnamedCount: 2 };

  it.each(['dim', 'standard'] as const)('matches a full scan under %s precedence', (precedence) => {
    for (const query of [
      'hash:-2',
      'hash:0xfffffffe',
      'hash:0xfffffffe table:"Artifact Perks"',
      'table:item needle',
      'table:item',
      'hash:42',
      'zzzauditnonsense',
      'hash:-2 or needle and table:item',
      '-hash:0xfffffffe',
      'table:perk or table:item',
    ]) {
      const parsed = parseSearchQuery(query, [ITEMS, PERKS, ARTIFACT_PERKS_TABLE], precedence);
      hashLookup.mockClear();
      tableLookup.mockClear();
      const baseline = rankSearchEntries(entries, parsed, filters, 'hash-asc', new Map()).page();
      const fast = rankSearchEntries(entries, parsed, filters, 'hash-asc', new Map(), { entryLookup }).page();
      expect(fast).toEqual(baseline);
      if (query.startsWith('hash:') && !query.includes(' or ')) expect(hashLookup).toHaveBeenCalledOnce();
      if (query.startsWith('table:') && !query.includes(' or ')) expect(tableLookup).toHaveBeenCalledOnce();
      if (query.includes(' or ') || query.startsWith('-')) {
        expect(hashLookup).not.toHaveBeenCalled();
        expect(tableLookup).not.toHaveBeenCalled();
      }
    }
  });

  it('returns actual hidden matches while retaining the legacy table-scope count', () => {
    const run = (query: string, uiFilters = filters) => rankSearchEntries(
      entries, parseSearchQuery(query, [ITEMS, PERKS]), uiFilters, 'hash-asc', new Map(), { entryLookup },
    ).page();
    expect(run('zzzauditnonsense')).toMatchObject({
      scopeEntryCount: 5, hiddenUnnamedCount: 2, hiddenUnnamedMatchCount: 0, totalMatches: 0,
    });
    expect(run('hash:42')).toMatchObject({
      scopeEntryCount: 5, hiddenUnnamedCount: 2, hiddenUnnamedMatchCount: 1, totalMatches: 0,
    });
    expect(run('needle', { ...filters, table: ITEMS, tierTypes: [6] })).toMatchObject({
      scopeEntryCount: 3, hiddenUnnamedCount: 1, hiddenUnnamedMatchCount: 0, totalMatches: 0,
    });
    expect(run('').hiddenUnnamedMatchCount).toBeUndefined();
  });
});
