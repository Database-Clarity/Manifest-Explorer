import { describe, expect, it } from 'vitest';
import { describeTable, loadManifestDocs } from '../docs';
import { TABLE_SUMMARIES } from '../tableSummaries';

const ITEM_TABLE = 'DestinyInventoryItemDefinition';

describe('manifest docs loading and tables', () => {
  it('memoizes the lazy docs load', async () => {
    const first = loadManifestDocs();
    const second = loadManifestDocs();
    expect(second).toBe(first);
    const docs = await first;
    expect(await loadManifestDocs()).toBe(docs);
  });

  it('returns summaries, Bungie descriptions, and docs URLs', async () => {
    const docs = await loadManifestDocs();
    const table = docs.table('DestinySocketTypeDefinition');
    expect(table?.summary).toBe(describeTable('DestinySocketTypeDefinition'));
    expect(table?.summary).toBeTruthy();
    expect(table?.description).toContain('All Sockets have a "Type"');
    expect(table?.url).toBe(
      'https://bungie-net.github.io/multi/schema_Destiny-Definitions-Sockets-DestinySocketTypeDefinition.html',
    );
  });

  it('keeps summary-only docs for tables missing from the spec', async () => {
    const docs = await loadManifestDocs();
    const table = docs.table('DestinyArtDyeChannelDefinition');
    expect(table?.summary).toBe(describeTable('DestinyArtDyeChannelDefinition'));
    expect(table?.description).toBeUndefined();
    expect(table?.url).toBeUndefined();
    expect(docs.table('DestinyNotARealTableDefinition')).toBeUndefined();
  });

  it('describes tables synchronously and covers every live table', () => {
    const keys = Object.keys(TABLE_SUMMARIES);
    expect(keys.length).toBe(98);
    for (const key of keys) {
      expect(key).toMatch(/^Destiny[A-Za-z0-9]+Definition$/);
      const summary = TABLE_SUMMARIES[key]!;
      expect(summary.length).toBeGreaterThan(0);
      expect(summary.length).toBeLessThan(110);
      expect(summary).toBe(summary.trim());
      expect(describeTable(key)).toBe(summary);
    }
    expect(describeTable('NotATable')).toBeUndefined();
  });
});

describe('manifest field docs', () => {
  it('normalizes concrete and template array paths', async () => {
    const docs = await loadManifestDocs();
    const concrete = docs.field(ITEM_TABLE, 'sockets.socketEntries[3].plugSources');
    const template = docs.field(ITEM_TABLE, 'sockets.socketEntries[].plugSources');
    expect(concrete).toEqual(template);
    expect(concrete?.path).toBe('sockets.socketEntries[].plugSources');
    expect(concrete?.type).toBe('SocketPlugSources flags');
    expect(concrete?.description).toContain('Indicates where you should go');
    expect(concrete?.table).toBeUndefined();
  });

  it('normalizes concrete and template map paths', async () => {
    const docs = await loadManifestDocs();
    const dotKey = docs.field(ITEM_TABLE, 'stats.stats.155624089.value');
    const bracketKey = docs.field(ITEM_TABLE, 'stats.stats[155624089].value');
    const template = docs.field(ITEM_TABLE, 'stats.stats{}.value');
    expect(dotKey).toEqual(bracketKey);
    expect(dotKey).toEqual(template);
    expect(dotKey?.path).toBe('stats.stats{}.value');
    expect(dotKey?.type).toBe('int32');
    expect(dotKey?.description).toContain('minimum possible roll');
    expect(dotKey?.table).toBeUndefined();
  });

  it('describes maps, mapped hashes, and array types', async () => {
    const docs = await loadManifestDocs();
    const stats = docs.field(ITEM_TABLE, 'stats.stats');
    expect(stats?.path).toBe('stats.stats');
    expect(stats?.type).toBe('object map');
    expect(stats?.table).toBe('DestinyStatDefinition');
    expect(stats?.description).toContain('precomputed values');

    const categories = docs.field(ITEM_TABLE, 'itemCategoryHashes');
    expect(categories?.type).toBe('ItemCategory hash list');
    expect(categories?.table).toBe('DestinyItemCategoryDefinition');

    const socketEntries = docs.field(ITEM_TABLE, 'sockets.socketEntries');
    expect(socketEntries?.type).toBe('object list');
    expect(socketEntries?.path).toBe('sockets.socketEntries');

    const mapped = docs.field(ITEM_TABLE, 'sockets.socketEntries[0].socketTypeHash');
    expect(mapped?.path).toBe('sockets.socketEntries[].socketTypeHash');
    expect(mapped?.type).toBe('SocketType hash');
    expect(mapped?.table).toBe('DestinySocketTypeDefinition');
  });

  it('inherits a nested schema description when the property has none', async () => {
    const docs = await loadManifestDocs();
    const displayProperties = docs.field(ITEM_TABLE, 'displayProperties');
    expect(displayProperties?.type).toBe('object');
    expect(displayProperties?.description).toContain(
      'This is the base class for that display information.',
    );

    const icon = docs.field(ITEM_TABLE, 'displayProperties.icon');
    expect(icon?.path).toBe('displayProperties.icon');
    expect(icon?.type).toBe('string');
    expect(icon?.description).toContain('sometimes misleading');
  });

  it('hand-writes docs for fields every table has', async () => {
    const docs = await loadManifestDocs();
    const hash = docs.field('DestinySocketTypeDefinition', 'hash');
    expect(hash?.type).toBe('uint32');
    expect(hash?.description).toContain('Unique ID');

    const index = docs.field('DestinySocketTypeDefinition', 'index');
    expect(index?.type).toBe('int32');
    expect(index?.description).toContain('source table');

    expect(docs.field('DestinySocketTypeDefinition', 'redacted')?.type).toBe('boolean');
    expect(docs.field('DestinySocketTypeDefinition', 'blacklisted')?.type).toBe('boolean');
    expect(docs.field('DestinyArtDyeChannelDefinition', 'blacklisted')?.description).toContain(
      'excludes this entry',
    );
  });

  it('returns undefined for unknown tables, paths, and malformed input', async () => {
    const docs = await loadManifestDocs();
    const unknownPaths = [
      '',
      '   ',
      '.',
      'hash..value',
      'displayProperties..name',
      'displayProperties.nope',
      'displayProperties.icon.extra',
      'sockets.socketEntries[abc].plugSources',
      'sockets.socketEntries[3.plugSources',
      'sockets.socketEntries{}.plugSources',
      'stats.stats{}.value.extra',
      'constructor',
      '__proto__',
      'hash[0]',
    ];
    for (const path of unknownPaths) {
      expect(() => docs.field(ITEM_TABLE, path)).not.toThrow();
      expect(docs.field(ITEM_TABLE, path)).toBeUndefined();
    }
    expect(docs.field('DestinyNotARealTableDefinition', 'hash')).toBeUndefined();
    expect(docs.field('DestinyArtDyeChannelDefinition', 'channelHash')).toBeUndefined();
  });
});
