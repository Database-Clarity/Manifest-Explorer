/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Node exposes its own localStorage accessor; install an in-memory storage before stores load. */
vi.hoisted(() => {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key) {
      return values.get(key) ?? null;
    },
    key(index) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key) {
      values.delete(key);
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
    writable: true,
  });
});

import { COLLECTOR_STORAGE_KEY, useCollectorStore } from '../collector';
import {
  OVERVIEW_PREFS_STORAGE_KEY,
  moveSection,
  orderSections,
  sanitizeOverviewPrefs,
  useOverviewPrefsStore,
} from '../overviewPrefs';

const ITEMS = 'DestinyInventoryItemDefinition';

beforeEach(() => {
  localStorage.clear();
  useOverviewPrefsStore.setState({
    showTableInfo: true,
    showDescriptions: true,
    showHashes: true,
    tables: {},
  });
  useCollectorStore.setState({ collectMode: false, items: [] });
});

describe('sanitizeOverviewPrefs', () => {
  it('returns defaults for anything that is not a record', () => {
    const defaults = {
      showTableInfo: true,
      showDescriptions: true,
      showHashes: true,
      tables: {},
    };
    for (const raw of [null, undefined, 'tiles', 42, true, []]) {
      expect(sanitizeOverviewPrefs(raw)).toEqual(defaults);
    }
  });

  it('keeps valid fields and drops malformed table preferences', () => {
    const sanitized = sanitizeOverviewPrefs({
      layout: 'tiles',
      showTableInfo: false,
      showDescriptions: false,
      showHashes: true,
      showPerkNotes: true,
      tables: {
        InventoryItem: {
          order: ['a', 1, null, 'b'],
          hidden: 'nope',
          collapsed: { a: true, b: false, c: 'yes', d: 1 },
        },
        Bad: 'not a record',
        AlsoBad: null,
        Empty: { order: [], hidden: ['x', 2, 'y'], collapsed: null },
      },
      extra: 42,
    });

    expect(sanitized).toEqual({
      showTableInfo: false,
      showDescriptions: false,
      showHashes: true,
      tables: {
        InventoryItem: {
          order: ['a', 'b'],
          hidden: [],
          collapsed: { a: true, b: false },
        },
        Empty: { order: [], hidden: ['x', 'y'], collapsed: {} },
      },
    });
    expect(sanitized).not.toHaveProperty('layout');
    expect(sanitized).not.toHaveProperty('showPerkNotes');
  });

  it('falls back on non-boolean flags and ignores removed preferences', () => {
    expect(sanitizeOverviewPrefs({
      layout: 'grid',
      showTableInfo: 'true',
      showDescriptions: undefined,
      showHashes: 'true',
      showPerkNotes: 'true',
      tables: [],
    })).toEqual({
      showTableInfo: true,
      showDescriptions: true,
      showHashes: true,
      tables: {},
    });
  });
});

describe('orderSections', () => {
  const sections = ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id }));

  it('returns the sections unchanged when no order was saved', () => {
    expect(orderSections(sections, [])).toBe(sections);
  });

  it('keeps saved order and slots unseen sections behind their default predecessor', () => {
    expect(orderSections(sections, ['c', 'a']).map((entry) => entry.id)).toEqual([
      'c', 'd', 'a', 'b',
    ]);
    expect(orderSections(sections, ['c', 'a', 'unknown', 'b', 'd']).map((entry) => entry.id))
      .toEqual(['c', 'a', 'b', 'd']);

    const withNewSection = [...sections, { id: 'new', title: 'new' }];
    expect(orderSections(withNewSection, ['b', 'c', 'a']).map((entry) => entry.id)).toEqual([
      'b', 'c', 'd', 'new', 'a',
    ]);
  });
});

describe('moveSection', () => {
  it('moves a section among the visible ones and leaves invisible saved entries in place', () => {
    expect(moveSection(['a', 'b', 'c'], [], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(moveSection(['a', 'b', 'c'], [], 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(moveSection(['a', 'b', 'c'], ['c', 'a', 'b', 'd'], 'a', 1)).toEqual([
      'c', 'b', 'a', 'd',
    ]);
    expect(moveSection(['a', 'b', 'c'], ['b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c']);
    expect(moveSection(['a', 'b', 'c', 'd'], ['d', 'b'], 'b', -1)).toEqual([
      'b', 'a', 'd', 'c',
    ]);
  });

  it('returns the merged order unchanged at boundaries or for an unknown section', () => {
    expect(moveSection(['a', 'b', 'c'], [], 'a', -1)).toEqual(['a', 'b', 'c']);
    expect(moveSection(['a', 'b', 'c'], [], 'c', 1)).toEqual(['a', 'b', 'c']);
    expect(moveSection(['a', 'b', 'c'], ['b', 'c'], 'missing', 1)).toEqual(['a', 'b', 'c']);
  });
});

describe('overview preferences store', () => {
  it('stores table preferences per table and resets one table', () => {
    const store = useOverviewPrefsStore.getState();
    store.setShowTableInfo(false);
    store.setShowDescriptions(false);
    store.setShowHashes(false);
    store.setOrder('InventoryItem', ['b', 'a']);
    store.toggleHidden('InventoryItem', 'stats');
    store.setCollapsed('InventoryItem', { stats: true });
    store.setOrder('Vendor', ['items']);

    expect(useOverviewPrefsStore.getState()).toMatchObject({
      showTableInfo: false,
      showDescriptions: false,
      showHashes: false,
      tables: {
        InventoryItem: {
          order: ['b', 'a'],
          hidden: ['stats'],
          collapsed: { stats: true },
        },
        Vendor: { order: ['items'], hidden: [], collapsed: {} },
      },
    });

    useOverviewPrefsStore.getState().toggleHidden('InventoryItem', 'stats');
    expect(useOverviewPrefsStore.getState().tables.InventoryItem?.hidden).toEqual([]);

    useOverviewPrefsStore.getState().resetTable('InventoryItem');
    expect(useOverviewPrefsStore.getState().tables).toEqual({
      Vendor: { order: ['items'], hidden: [], collapsed: {} },
    });
    expect(OVERVIEW_PREFS_STORAGE_KEY).toBe('clarity-manifest-overview');
  });

  it('sanitizes persisted state when the store merges storage', () => {
    const options = useOverviewPrefsStore.persist.getOptions();
    const merged = options.merge?.(
      {
        layout: 'grid',
        showTableInfo: false,
        showDescriptions: 'no',
        showHashes: true,
        showPerkNotes: true,
        tables: {
          InventoryItem: {
            order: ['b', 1, 'a'],
            hidden: ['stats', false],
            collapsed: { a: true, b: 'yes' },
          },
          Broken: 7,
        },
      },
      useOverviewPrefsStore.getState(),
    );

    expect(merged).toMatchObject({
      showTableInfo: false,
      showDescriptions: true,
      showHashes: true,
      tables: {
        InventoryItem: {
          order: ['b', 'a'],
          hidden: ['stats'],
          collapsed: { a: true },
        },
      },
    });
    expect((merged as { tables: Record<string, unknown> }).tables).not.toHaveProperty('Broken');
  });

  it('loads old stored preferences that still have layout and showPerkNotes', async () => {
    localStorage.setItem(OVERVIEW_PREFS_STORAGE_KEY, JSON.stringify({
      version: 1,
      state: {
        layout: 'tiles',
        showDescriptions: false,
        showHashes: false,
        showPerkNotes: true,
        tables: {
          InventoryItem: {
            order: ['b', 'a'],
            hidden: ['stats'],
            collapsed: { stats: true },
          },
        },
      },
    }));

    await useOverviewPrefsStore.persist.rehydrate();

    expect(useOverviewPrefsStore.getState()).toMatchObject({
      showTableInfo: true,
      showDescriptions: false,
      showHashes: false,
      tables: {
        InventoryItem: {
          order: ['b', 'a'],
          hidden: ['stats'],
          collapsed: { stats: true },
        },
      },
    });
    expect(useOverviewPrefsStore.getState()).not.toHaveProperty('layout');
    expect(useOverviewPrefsStore.getState()).not.toHaveProperty('showPerkNotes');
  });
});

describe('collector addItems', () => {
  it('adds only unseen entries, preserves existing ones, and keeps input order', () => {
    useCollectorStore.getState().addItem({
      table: ITEMS,
      hash: 1,
      name: 'One',
      subtitle: 'Existing',
      addedAt: 10,
    });

    const added = useCollectorStore.getState().addItems([
      { table: ITEMS, hash: 1, name: 'Changed', subtitle: 'Existing', addedAt: 20 },
      { table: ITEMS, hash: 2, name: 'Two', subtitle: 'First copy', addedAt: 0 },
      { table: ITEMS, hash: 2, name: 'Two again', subtitle: 'Duplicate in batch' },
      { table: 'DestinyActivityDefinition', hash: 1, name: 'Activity', subtitle: 'Same hash' },
    ]);

    expect(added).toBe(2);
    expect(useCollectorStore.getState().items).toEqual([
      { table: ITEMS, hash: 1, name: 'One', subtitle: 'Existing', addedAt: 10 },
      { table: ITEMS, hash: 2, name: 'Two', subtitle: 'First copy', addedAt: 0 },
      {
        table: 'DestinyActivityDefinition',
        hash: 1,
        name: 'Activity',
        subtitle: 'Same hash',
        addedAt: expect.any(Number),
      },
    ]);
    expect(COLLECTOR_STORAGE_KEY).toBe('clarity-manifest-collector');
  });

  it('returns zero and leaves the list untouched for an empty or fully duplicate batch', () => {
    const store = useCollectorStore.getState();
    store.addItems([{ table: ITEMS, hash: 5, name: 'Five', subtitle: '' }]);
    const before = useCollectorStore.getState().items;

    expect(useCollectorStore.getState().addItems([])).toBe(0);
    expect(useCollectorStore.getState().addItems([
      { table: ITEMS, hash: 5, name: 'Other name', subtitle: '' },
    ])).toBe(0);
    expect(useCollectorStore.getState().items).toBe(before);
  });
});
