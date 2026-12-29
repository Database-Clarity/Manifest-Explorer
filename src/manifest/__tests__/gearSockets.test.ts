import { describe, expect, it } from 'vitest';
import type {
  OverviewSocket,
  OverviewSocketCategory,
  OverviewSocketPlug,
} from '../../types/manifest';
import {
  buildGearSockets,
  filterCategories,
  isPlaceholder,
  plugEffects,
  roleOf,
  type PerkOption,
  type SocketCategoryView,
  type SocketGroup,
} from '../gearSockets';

const plug = (
  hash: number,
  name: string,
  extra: Partial<OverviewSocketPlug> = {},
): OverviewSocketPlug => ({
  hash,
  name,
  itemTypeDisplayName: '',
  description: '',
  ...extra,
});

const socket = (
  socketIndex: number,
  plugs: OverviewSocketPlug[],
  extra: Partial<OverviewSocket> = {},
): OverviewSocket => ({ socketIndex, socketTypeName: 'Socket', plugs, ...extra });

const category = (sockets: OverviewSocket[], name = 'Category'): OverviewSocketCategory => ({
  categoryHash: 1,
  name,
  sockets,
});

function build(
  categories: OverviewSocketCategory[],
  socketEntries: unknown[] = [],
  isWeapon = false,
) {
  return buildGearSockets(categories, socketEntries, { isWeapon });
}

const option = (
  hash: number,
  name: string,
  extra: Partial<OverviewSocketPlug> = {},
): PerkOption => ({
  plug: plug(hash, name, extra),
  enhanced: [],
  twins: [],
  isDefault: false,
  isRetired: false,
});

const group = (key: string, label: string, options: PerkOption[]): SocketGroup => ({
  key,
  label,
  role: 'perk',
  indexes: [Number(key)],
  options,
  plugSetHashes: [],
  socketTypeHashes: [],
  isRandomized: false,
});

describe('socket roles and placeholders', () => {
  it.each([
    ['barrels', 'perk'],
    ['frames', 'perk'],
    ['armor_stats', 'roll'],
    ['armor_archetypes', 'roll'],
    ['enhancements.v2_head', 'mod'],
    ['v460.mods', 'mod'],
    ['damage_type', 'mod'],
    ['foo_perk', 'mod'],
    ['masterwork', 'upgrade'],
    ['v460.trackers', 'upgrade'],
    ['crafting.plugs', 'upgrade'],
    ['weapon_tiering', 'upgrade'],
    ['shaders', 'cosmetic'],
    ['armor_skins', 'cosmetic'],
    ['memento', 'cosmetic'],
    ['catalysts', 'catalyst'],
    ['exotic.masterwork', 'catalyst'],
    ['exotic.weapons.masterwork', 'catalyst'],
    [undefined, 'upgrade'],
  ] as const)('classifies %s as %s', (categoryName, role) => {
    expect(roleOf(categoryName)).toBe(role);
  });

  it.each([
    ['empty_socket', true],
    ['v460.mod_empty', true],
    ['foo.empty.socket', true],
    ['barrel_empty', true],
    ['frames', false],
    ['', false],
    [undefined, false],
  ] as const)('identifies placeholder category %s: %s', (categoryName, expected) => {
    expect(isPlaceholder(plug(1, 'Plug', { category: categoryName }))).toBe(expected);
  });
});

describe('buildGearSockets', () => {
  it('merges each enhanced perk into its base option', () => {
    const barrel = socket(0, [
      plug(1, 'Rampage', { category: 'frames', itemTypeDisplayName: 'Perk' }),
      plug(2, 'Rampage', {
        category: 'frames',
        itemTypeDisplayName: 'Perk',
        isEnhanced: true,
      }),
      plug(3, 'Kill Clip', { category: 'frames', itemTypeDisplayName: 'Perk' }),
    ]);
    const gear = build([category([barrel])], [{ randomizedPlugSetHash: 60 }], true);

    expect(gear.categories).toHaveLength(1);
    expect(gear.categories[0]).toMatchObject({ categoryHash: 1, name: 'Category' });
    const columns = gear.categories[0]!.columns;
    expect(columns).toHaveLength(1);
    const [column] = columns;
    expect(column!.options.map((entry) => [
      entry.plug.hash,
      entry.enhanced.map((version) => version.hash),
    ])).toEqual([[1, [2]], [3, []]]);
    expect(column!.plugSetHashes).toEqual([60]);
  });

  it('finds enhanced perks in languages that do not say "Enhanced"', () => {
    const trait = socket(0, [
      plug(1, 'Harmonie', { category: 'frames', itemTypeDisplayName: 'Eigenschaft', tierType: 2 }),
      plug(2, 'Harmonie', { category: 'frames', itemTypeDisplayName: 'Verbessertes Attribut', tierType: 3 }),
      plug(3, 'Siegesserie', { category: 'frames', itemTypeDisplayName: 'Eigenschaft', tierType: 3 }),
    ]);
    const [column] = build([category([trait])], [], true).categories[0]!.columns;

    expect(column!.options.map((entry) => [
      entry.plug.hash,
      entry.enhanced.map(({ hash, isEnhanced }) => [hash, isEnhanced]),
    ])).toEqual([[1, [[2, true]]], [3, []]]);
  });

  it('collapses identical plugs into twins with one option', () => {
    const stats = [{ statHash: 1, name: 'Range', value: 5 }];
    const mods = socket(0, [
      plug(10, 'Targeting', {
        category: 'enhancements.v2_head',
        itemTypeDisplayName: 'Armor Mod',
        description: 'Better aim',
        stats,
      }),
      plug(11, 'Targeting', {
        category: 'enhancements.v2_head',
        itemTypeDisplayName: 'Armor Mod',
        description: 'Better aim',
        stats,
      }),
      plug(12, 'Targeting', {
        category: 'enhancements.v2_head',
        itemTypeDisplayName: 'Armor Mod',
        description: 'Different text',
        stats,
      }),
    ]);
    const gear = build([category([mods])]);
    const options = gear.categories[0]!.pools[0]!.options;

    expect(options.map((entry) => entry.plug.hash)).toEqual([10, 12]);
    expect(options[0]!.twins).toEqual([11]);
    expect(options[1]!.twins).toEqual([]);
  });

  it('merges identical sockets and keeps how many there are', () => {
    const mods = [
      plug(20, 'Targeting', { category: 'enhancements.v2_head', itemTypeDisplayName: 'Armor Mod' }),
      plug(21, 'Recovery', { category: 'enhancements.v2_head', itemTypeDisplayName: 'Armor Mod' }),
    ];
    const gear = build([category([
      socket(0, mods),
      socket(1, [...mods]),
    ])]);
    const pools = gear.categories[0]!.pools;

    expect(pools).toHaveLength(1);
    expect(pools[0]!.indexes).toEqual([0, 1]);
    expect(pools[0]!.options.map((entry) => entry.plug.hash)).toEqual([20, 21]);
  });

  it('drops placeholder-only sockets and hides an empty initial mod when real mods exist', () => {
    const emptyMod = plug(40, 'Empty Mod', {
      category: 'enhancements.v2_generic',
      itemTypeDisplayName: 'Armor Mod',
    });
    const gear = build([category([
      socket(0, [plug(30, 'Empty Socket', { category: 'empty_socket' })]),
      socket(1, [
        emptyMod,
        plug(41, 'Targeting', {
          category: 'enhancements.v2_head',
          itemTypeDisplayName: 'Armor Mod',
        }),
      ], { singleInitialPlug: emptyMod }),
    ])]);

    expect(gear.categories).toHaveLength(1);
    const [group] = gear.categories[0]!.pools;
    expect(group!.options.map((entry) => entry.plug.hash)).toEqual([41]);
    expect(group!.options.some((entry) => entry.plug.hash === 40)).toBe(false);
  });

  it('reports empty socket indexes and skips categories left with no sockets', () => {
    const gear = build([
      category([socket(2, [plug(30, 'Rifled', { category: 'frames' })])], 'Second'),
      category([
        socket(0, []),
        socket(1, [plug(10, 'Empty', { category: 'empty_socket' })]),
      ], 'First'),
    ]);

    expect(gear.emptyIndexes).toEqual([0, 1]);
    expect(gear.categories.map((view) => view.name)).toEqual(['Second']);
  });

  it('joins the plug sets and socket types of merged sockets', () => {
    const mods = [
      plug(20, 'Targeting', { category: 'enhancements.v2_head', itemTypeDisplayName: 'Armor Mod' }),
      plug(21, 'Recovery', { category: 'enhancements.v2_head', itemTypeDisplayName: 'Armor Mod' }),
    ];
    const gear = build(
      [category([
        socket(0, mods),
        socket(1, [...mods]),
        socket(2, [...mods], { plugSetHash: 902 }),
      ])],
      [
        { randomizedPlugSetHash: 900, socketTypeHash: 70 },
        { reusablePlugSetHash: 901, socketTypeHash: 71 },
        { socketTypeHash: 70 },
      ],
    );
    const [group] = gear.categories[0]!.pools;

    expect(group!.indexes).toEqual([0, 1, 2]);
    expect(group!.plugSetHashes).toEqual([900, 901, 902]);
    expect(group!.socketTypeHashes).toEqual([70, 71]);
  });

  it('hides an initial plug without a type when most choices have one', () => {
    const empty = plug(50, 'Empty Aspect Socket', { category: 'hunter.arc.aspects' });
    const aspects = [
      plug(51, 'Flow State', { category: 'hunter.arc.aspects', itemTypeDisplayName: 'Arc Aspect' }),
      plug(52, 'Lethal Current', { category: 'hunter.arc.aspects', itemTypeDisplayName: 'Arc Aspect' }),
    ];
    const hashesOf = (plugs: OverviewSocketPlug[]) =>
      build([category([socket(0, plugs, { singleInitialPlug: empty })])])
        .categories[0]!.pools[0]!.options.map((entry) => entry.plug.hash);

    expect(hashesOf([empty, ...aspects])).toEqual([51, 52]);
    // Where no choice names its type, the initial plug is a choice like the rest.
    expect(hashesOf([empty, plug(53, 'Super A'), plug(54, 'Super B')])).toEqual([50, 53, 54]);
  });

  it('names the three stat sockets of armor by how much they give', () => {
    const statPlug = (hash: number, value: number): OverviewSocketPlug =>
      plug(hash, `+${value}`, {
        category: 'armor_stats',
        stats: [{ statHash: 1, name: 'Weapons', value }],
      });
    const pool = (socketIndex: number, low: number, high: number): OverviewSocket =>
      socket(socketIndex, [
        statPlug(socketIndex * 10 + 60, low),
        statPlug(socketIndex * 10 + 61, high),
      ]);
    const labelsOf = (sockets: OverviewSocket[]) =>
      build([category(sockets)]).categories[0]!.pools.map(({ label, range }) => [label, range]);

    expect(labelsOf([pool(0, 5, 20), pool(1, 20, 30), pool(2, 5, 25)])).toEqual([
      ['Tertiary stat', [5, 20]],
      ['Primary stat', [20, 30]],
      ['Secondary stat', [5, 25]],
    ]);
    const pair = labelsOf([pool(0, 5, 20), pool(1, 20, 30)]);
    expect(pair[0]![0]).toBe(pair[1]![0]);
  });

  it('keeps a perk listed as both retired and current rollable', () => {
    const current = plug(50, 'Rampage', {
      category: 'frames',
      currentlyCanRoll: true,
    });
    const retired = plug(50, 'Rampage', {
      category: 'frames',
      currentlyCanRoll: false,
    });
    const gear = build([category([socket(0, [retired, current])])], [], true);

    expect(gear.categories[0]!.fixed).toHaveLength(1);
    expect(gear.categories[0]!.fixed[0]!.options).toHaveLength(1);
    expect(gear.categories[0]!.fixed[0]!.options[0]).toMatchObject({
      isRetired: false,
      plug: { hash: 50, currentlyCanRoll: true },
    });
  });
});

describe('plugEffects', () => {
  it('returns raw investment points, marking conditionals and cost stats', () => {
    const mod = plug(1, 'Mod', {
      stats: [
        { statHash: 1, name: 'Range', value: 10 },
        { statHash: 2, name: 'Draw Time', value: -10, isConditional: true },
        { statHash: 3_578_062_600, name: 'Any Energy Type Cost', value: 3 },
      ],
    });

    expect(plugEffects(mod)).toEqual([
      { statHash: 1, name: 'Range', value: 10, isConditional: false, isCost: false },
      { statHash: 2, name: 'Draw Time', value: -10, isConditional: true, isCost: false },
      { statHash: 3_578_062_600, name: 'Any Energy Type Cost', value: 3, isConditional: false, isCost: true },
    ]);
    expect(plugEffects(plug(2, 'Empty'))).toEqual([]);
  });
});

describe('filterCategories', () => {
  it('filters categories and their sockets by name, text, and enhanced perks', () => {
    const enhanced = plug(5, 'Rifled Barrel', {
      description: 'Enhanced long range',
      isEnhanced: true,
    });
    const barrel = group('0', 'Barrel', [
      option(1, 'Rifled Barrel', { description: 'Long range' }),
      option(2, 'Corkscrew', { itemTypeDisplayName: 'Barrel' }),
    ]);
    const magazine = group('1', 'Magazine', [
      { ...option(3, 'Appended Mag', { description: 'More rounds' }), enhanced: [enhanced] },
      option(4, 'Tactical', { description: 'Stability' }),
    ]);
    const intrinsic = group('2', 'Intrinsic', [
      option(6, 'Sunburn', { description: 'Explosive rounds' }),
    ]);
    const mod = group('3', 'Armor Mod', [
      option(7, 'Targeting', { description: 'Better aim' }),
    ]);
    const categories: SocketCategoryView[] = [
      { categoryHash: 10, name: 'Weapon Perks', fixed: [intrinsic], columns: [barrel, magazine], pools: [] },
      { categoryHash: 11, name: 'Armor Mods', fixed: [], columns: [], pools: [mod] },
    ];

    expect(filterCategories(categories, '')).toEqual(categories);

    const byCategory = filterCategories(categories, 'armor');
    expect(byCategory.map((entry) => entry.name)).toEqual(['Armor Mods']);
    expect(byCategory[0]!.pools).toHaveLength(1);

    const byLabel = filterCategories(categories, 'magazine');
    expect(byLabel).toHaveLength(1);
    expect(byLabel[0]!.columns.map((entry) => [entry.label, entry.options.length])).toEqual([
      ['Magazine', 2],
    ]);

    const byText = filterCategories(categories, 'long range');
    expect(byText).toHaveLength(1);
    expect(byText[0]!.fixed).toEqual([]);
    expect(byText[0]!.columns.map((entry) => [
      entry.label,
      entry.options.map((candidate) => candidate.plug.hash),
    ])).toEqual([['Barrel', [1]], ['Magazine', [3]]]);

    const byFixed = filterCategories(categories, 'sunburn');
    expect(byFixed.map((entry) => [entry.name, entry.fixed.map((item) => item.label)])).toEqual([
      ['Weapon Perks', ['Intrinsic']],
    ]);

    expect(filterCategories(categories, 'nothing here')).toEqual([]);
  });
});
