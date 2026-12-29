import type { OverviewSocket, OverviewSocketCategory, OverviewSocketPlug } from '../types/manifest';

/**
 * What a socket is for. The manifest only says it through the category of the
 * plugs that fit, so the same roles that in-game screens use are read from there.
 */
export type SocketRole = 'perk' | 'catalyst' | 'mod' | 'roll' | 'cosmetic' | 'upgrade';

/** One perk of a socket. Enhanced versions share its name and count as one. */
export interface PerkOption {
  plug: OverviewSocketPlug;
  enhanced: OverviewSocketPlug[];
  /** Other plugs with the same name, text, and stats. */
  twins: number[];
  /** In the socket from the start, before any random roll. */
  isDefault: boolean;
  isRetired: boolean;
}

export interface SocketGroup {
  key: string;
  label: string;
  role: SocketRole;
  /** Sockets that accept exactly the same plugs. */
  indexes: number[];
  options: PerkOption[];
  plugSetHashes: number[];
  socketTypeHashes: number[];
  isRandomized: boolean;
  /** Lowest and highest stat that a plug of this socket gives. */
  range?: readonly [number, number];
}

export interface SocketCategoryView {
  /** 0 for sockets that no category of the item claims. */
  categoryHash: number;
  name: string;
  /** Sockets with one perk, and catalysts: few enough to show with their text. */
  fixed: SocketGroup[];
  /** Perk sockets with a choice, in socket order. */
  columns: SocketGroup[];
  pools: SocketGroup[];
}

export interface GearSockets {
  /** The socket categories of the manifest. */
  categories: SocketCategoryView[];
  /** Positions in `socketEntries` of sockets that take nothing but a placeholder. */
  emptyIndexes: number[];
}

const COSMETIC_PATTERN =
  /shader|skins|cosmetic|ornament|memento|confetti|kill_vfx|template_interface|spawnfx|transmat|emote|social|hologram/i;
const CATALYST_PATTERN = /^catalysts$|(^|\.)exotic\.(.*\.)?masterwork/i;
const UPGRADE_PATTERN =
  /masterwork|trackers?$|crafting\.plugs|enhancers|transfusers|frame_identifiers|weapon_tiering|rework/i;
const ROLL_PATTERN = /^armor_(stats|archetypes)$/i;
const MOD_PATTERN = /^enhancements|[._]mods?([._]|$)|damage_type|_perk$|^mods$/i;
const WEAPON_PERK_PATTERN =
  /^(barrels|tubes|magazines(_gl)?|batteries|arrows|bowstrings|blades|guards|hafts|scopes|stocks|grips|rails|bolts|frames|origins)$/i;
const PLACEHOLDER_PATTERN = /empty_socket$|\.mod_empty$|\.empty\.|_empty$/i;
const VERSION_PREFIX_PATTERN = /^(v\d+[._]?)+/i;

const ARMOR_STATS_LABEL = 'Armor stats';
/** Labels for sockets whose plugs carry no usable type name. */
const CATEGORY_LABELS: readonly [RegExp, string][] = [
  [/trackers?$/i, 'Kill tracker'],
  [/masterwork/i, 'Masterwork'],
  [/transfusers/i, 'Weapon level'],
  [/enhancers/i, 'Enhancement'],
  [/tuning/i, 'Tuning'],
  [/^armor_archetypes$/i, 'Archetype'],
  [/^armor_stats$/i, ARMOR_STATS_LABEL],
  [/^armor_skins|_skins/i, 'Ornament'],
];

export function roleOf(category: string | undefined): SocketRole {
  if (!category) return 'upgrade';
  if (COSMETIC_PATTERN.test(category)) return 'cosmetic';
  if (CATALYST_PATTERN.test(category)) return 'catalyst';
  if (UPGRADE_PATTERN.test(category)) return 'upgrade';
  if (ROLL_PATTERN.test(category)) return 'roll';
  return MOD_PATTERN.test(category) ? 'mod' : 'perk';
}

export function isPlaceholder(plug: OverviewSocketPlug): boolean {
  return plug.category !== undefined && PLACEHOLDER_PATTERN.test(plug.category);
}

function mostCommon(values: Iterable<string | undefined>): string | undefined {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | undefined;
  for (const [value, count] of counts) {
    if (best === undefined || count > counts.get(best)!) best = value;
  }
  return best;
}

/** `v460.plugs.armor_archetypes` reads as "Armor archetypes". */
function humanizeCategory(category: string): string {
  const words = category
    .replace(VERSION_PREFIX_PATTERN, '')
    .split('.')
    .at(-1)!
    .replace(/_/g, ' ')
    .replace(/\s*\d+$/, '')
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `tierType` of basic weapon parts. */
const BASIC_TIER = 2;

/** Merge copies of a plug and pair each perk with its enhanced versions. */
function toOptions(socket: OverviewSocket): PerkOption[] {
  const byHash = new Map<number, OverviewSocketPlug>();
  for (const plug of socket.plugs) {
    const known = byHash.get(plug.hash);
    if (!known) byHash.set(plug.hash, plug);
    // One pool can list a perk as retired and current; it can still drop then.
    else if (known.currentlyCanRoll === false && plug.currentlyCanRoll) byHash.set(plug.hash, plug);
  }
  const initial = socket.singleInitialPlug;
  if (initial && !byHash.has(initial.hash) && !isPlaceholder(initial)) byHash.set(initial.hash, initial);

  // An empty socket is itself a plug, filed next to the real choices. Unlike
  // them it says no kind, except among mods.
  const typed = [...byHash.values()].filter((plug) => plug.itemTypeDisplayName).length;
  const isEmptySocket = (plug: OverviewSocketPlug): boolean =>
    plug.hash === initial?.hash &&
    byHash.size > 1 &&
    (roleOf(plug.category) === 'mod' || (!plug.itemTypeDisplayName && typed > byHash.size / 2));
  const choices = [...byHash.values()].filter((plug) => !isPlaceholder(plug) && !isEmptySocket(plug));
  // Only English calls them "Enhanced". In every language, the enhanced version
  // of a weapon part has the name of the basic one and sits one tier above it.
  const basicNames = new Set(choices.filter(({ tierType }) => tierType === BASIC_TIER).map(({ name }) => name));
  const plugs = choices.map((plug) =>
    plug.name && plug.tierType === BASIC_TIER + 1 && basicNames.has(plug.name)
      ? { ...plug, isEnhanced: true }
      : plug,
  );
  const options: PerkOption[] = [];
  const byName = new Map<string, PerkOption>();
  const byLook = new Map<string, PerkOption>();
  const add = (plug: OverviewSocketPlug): void => {
    const look = JSON.stringify([plug.name, plug.itemTypeDisplayName, plug.description, plug.stats]);
    const twin = plug.name ? byLook.get(look) : undefined;
    if (twin) {
      twin.twins.push(plug.hash);
      twin.isDefault ||= plug.hash === initial?.hash;
      twin.isRetired &&= plug.currentlyCanRoll === false;
      return;
    }
    const option: PerkOption = {
      plug,
      enhanced: [],
      twins: [],
      isDefault: plug.hash === initial?.hash,
      isRetired: plug.currentlyCanRoll === false,
    };
    options.push(option);
    byLook.set(look, option);
    if (plug.name && !byName.has(plug.name)) byName.set(plug.name, option);
  };
  for (const plug of plugs) if (!plug.isEnhanced) add(plug);
  for (const plug of plugs) {
    if (!plug.isEnhanced) continue;
    const base = byName.get(plug.name);
    if (!base) add(plug);
    else {
      base.enhanced.push(plug);
      base.isDefault ||= plug.hash === initial?.hash;
      base.isRetired &&= plug.currentlyCanRoll === false;
    }
  }
  return options;
}

function labelOf(
  socket: OverviewSocket,
  options: PerkOption[],
  role: SocketRole,
  category: string | undefined,
): string {
  if (role === 'catalyst') return 'Catalyst';
  if (role === 'roll' && category === 'intrinsics') return 'Stat rolls';
  const known = CATEGORY_LABELS.find(([pattern]) => pattern.test(category ?? ''));
  if (known) return known[1];
  const plugs = options.map(({ plug }) => plug);
  return (
    mostCommon(plugs.filter((plug) => !plug.isEnhanced).map((plug) => plug.itemTypeDisplayName)) ||
    mostCommon(plugs.map((plug) => plug.itemTypeDisplayName)) ||
    (plugs.length === 1 ? plugs[0]!.name : '') ||
    socket.singleInitialPlug?.itemTypeDisplayName ||
    (category ? humanizeCategory(category) : '') ||
    socket.singleInitialPlug?.name ||
    socket.socketTypeName
  );
}

const ARMOR_STAT_LABELS = ['Primary stat', 'Secondary stat', 'Tertiary stat'];

/** Smallest and largest value of a pool whose plugs each give one stat. */
function rangeOf(options: readonly PerkOption[]): [number, number] | undefined {
  const values = options.map(({ plug }) => (plug.stats?.length === 1 ? plug.stats[0]!.value : Number.NaN));
  const range: [number, number] = [Math.min(...values), Math.max(...values)];
  return range[0] < range[1] ? range : undefined;
}

/** The game names the three stat sockets of armor by how much they give. */
function nameArmorStats(groups: readonly SocketGroup[]): void {
  const stats = groups.filter(({ label, range }) => label === ARMOR_STATS_LABEL && range);
  if (stats.length !== ARMOR_STAT_LABELS.length) return;
  stats
    .sort((a, b) => b.range![1] - a.range![1])
    .forEach((group, index) => {
      group.label = ARMOR_STAT_LABELS[index]!;
    });
}

/** Work out what the plugs of a socket are for. */
function roleOfSocket(
  socket: OverviewSocket,
  options: PerkOption[],
  category: string | undefined,
): SocketRole {
  // An exotic starts with an empty catalyst socket, whatever its catalyst is filed under.
  if (CATALYST_PATTERN.test(socket.singleInitialPlug?.category ?? '')) return 'catalyst';
  const role = roleOf(category);
  // Armor 2.0 rolls its stats through nameless "intrinsic" plugs.
  if (role === 'perk' && options.every(({ plug }) => !plug.name && plug.stats)) return 'roll';
  return role;
}

/** Where the socket gets its plugs and its rules from. */
function sourcesOf(
  socket: OverviewSocket,
  socketEntries: readonly unknown[],
): Pick<SocketGroup, 'plugSetHashes' | 'socketTypeHashes'> {
  const raw = socketEntries[socket.socketIndex];
  const entry = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const toHashes = (...values: unknown[]): number[] => [
    ...new Set(values.filter((value): value is number => Number.isSafeInteger(value) && Number(value) > 0)),
  ];
  return {
    plugSetHashes: toHashes(entry.randomizedPlugSetHash, entry.reusablePlugSetHash || socket.plugSetHash),
    socketTypeHashes: toHashes(entry.socketTypeHash),
  };
}

/** Group the sockets of an item the way its socket categories do. */
export function buildGearSockets(
  categories: readonly OverviewSocketCategory[],
  socketEntries: readonly unknown[],
  { isWeapon }: { isWeapon: boolean },
): GearSockets {
  const views: SocketCategoryView[] = [];
  const emptyIndexes: number[] = [];

  for (const category of categories) {
    const fixed: SocketGroup[] = [];
    const columns: SocketGroup[] = [];
    const pools = new Map<string, SocketGroup>();
    for (const socket of category.sockets) {
      const options = toOptions(socket);
      if (options.length === 0) {
        emptyIndexes.push(socket.socketIndex);
        continue;
      }
      const plugCategory = mostCommon(options.map(({ plug }) => plug.category));
      const role = roleOfSocket(socket, options, plugCategory);
      const group: SocketGroup = {
        key: String(socket.socketIndex),
        label: labelOf(socket, options, role, plugCategory),
        role,
        indexes: [socket.socketIndex],
        options,
        ...sourcesOf(socket, socketEntries),
        isRandomized: socket.isRandomized === true,
      };
      const range = role === 'roll' ? rangeOf(options) : undefined;
      if (range) group.range = range;
      if (role === 'catalyst' || (role === 'perk' && options.length === 1)) {
        fixed.push(group);
        continue;
      }
      if (role === 'perk' && (isWeapon || WEAPON_PERK_PATTERN.test(plugCategory ?? ''))) {
        columns.push(group);
        continue;
      }
      const identity = `${group.label}|${options.map(({ plug }) => plug.hash).join()}`;
      const twin = pools.get(identity);
      if (twin) {
        twin.indexes.push(socket.socketIndex);
        twin.plugSetHashes = [...new Set([...twin.plugSetHashes, ...group.plugSetHashes])];
        twin.socketTypeHashes = [...new Set([...twin.socketTypeHashes, ...group.socketTypeHashes])];
      } else pools.set(identity, group);
    }
    if (fixed.length + columns.length + pools.size === 0) continue;
    nameArmorStats([...pools.values()]);
    const { categoryHash, name } = category;
    views.push({ categoryHash, name, fixed, columns, pools: [...pools.values()] });
  }
  return { categories: views, emptyIndexes: emptyIndexes.sort((a, b) => a - b) };
}

export interface PlugEffect {
  statHash: number;
  name: string;
  /** Points as the plug lists them, before a stat group turns them into a shown number. */
  value: number;
  isConditional: boolean;
  /** Energy that the plug takes up, which is neither a gain nor a loss. */
  isCost: boolean;
}

/** Arc, Solar, Void, Stasis, Any Energy Type, Fragment and Mod Cost. */
const COST_STATS: ReadonlySet<number> = new Set([
  3_779_394_102, 3_344_745_325, 2_399_985_800, 998_798_867, 3_578_062_600, 119_204_074, 514_071_887,
]);

/** The `investmentStats` of a plug. */
export function plugEffects(plug: OverviewSocketPlug): PlugEffect[] {
  return (plug.stats ?? []).map(({ statHash, name, value, isConditional }) => ({
    statHash,
    name,
    value,
    isConditional: isConditional === true,
    isCost: COST_STATS.has(statHash),
  }));
}

/** Stat plugs of armor have no name, so their stats stand in for it. */
export function plugTitle(plug: OverviewSocketPlug): string {
  if (plug.name) return plug.name;
  const effects = (plug.stats ?? []).map(({ name, value }) => `${value > 0 ? '+' : ''}${value} ${name}`);
  return effects.length > 0 ? effects.join(', ') : `Item ${plug.hash}`;
}

/** Keep the options that match a filter; a matching label, plug set or socket type keeps the whole pool. */
function filterGroups(groups: readonly SocketGroup[], needle: string): SocketGroup[] {
  if (!needle) return [...groups];
  const matches = (plug: OverviewSocketPlug): boolean =>
    `${plugTitle(plug)}\n${plug.itemTypeDisplayName}\n${plug.description}\n${plug.hash}`
      .toLowerCase()
      .includes(needle);
  return groups.flatMap((group) => {
    const own = [group.label, ...group.plugSetHashes, ...group.socketTypeHashes];
    if (own.some((part) => String(part).toLowerCase().includes(needle))) return [group];
    const options = group.options.filter(
      ({ plug, enhanced }) => matches(plug) || enhanced.some(matches),
    );
    return options.length > 0 ? [{ ...group, options }] : [];
  });
}

/** `filterGroups` for whole categories; a matching category name keeps all of its sockets. */
export function filterCategories(
  categories: readonly SocketCategoryView[],
  needle: string,
): SocketCategoryView[] {
  if (!needle) return [...categories];
  return categories.flatMap((category) => {
    if (category.name.toLowerCase().includes(needle)) return [category];
    const fixed = filterGroups(category.fixed, needle);
    const columns = filterGroups(category.columns, needle);
    const pools = filterGroups(category.pools, needle);
    return fixed.length + columns.length + pools.length > 0
      ? [{ ...category, fixed, columns, pools }]
      : [];
  });
}
