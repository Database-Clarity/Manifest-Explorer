/// <reference types="vite/client" />
import { memo, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { FilterOption, TableStatus } from '../types/manifest';
import { getShortTableName } from '../manifest/tables';
import { ClockIcon, StarFilledIcon } from '../ui/Icons';
import type { SearchHistoryEntry } from '../stores/searchHistory';
import styles from './SearchAutocomplete.module.scss';

/**
 * A single row in the search-bar autocomplete. It is deliberately a plain data
 * shape so the Header can build suggestions for keyboard handling and hand the
 * exact same list to the listbox renderer.
 */
export interface SearchSuggestion {
  /** Stable React key. */
  id: string;
  /** Full text inserted in place of the active token, without a trailing space. */
  insert: string;
  /** Monospace text shown on the row. */
  token: string;
  /** Human label or short description. */
  label: string;
  /** Matching items, when the manifest gives us a live count. */
  count?: number;
  /** Element-dot colour for element values. */
  dot?: string;
  /** True when accepting should append a space (completed `key:value` tokens). */
  completesValue: boolean;
}

/**
 * Defensive view of the live source catalog. `FilterCatalog.sources` lands from
 * a parallel change, so every field is validated before use.
 */
export interface SearchAutocompleteSource {
  key: string;
  label: string;
  count?: number;
  aliases?: readonly string[];
}

/**
 * The slice of the filter catalog this component consumes. `FilterOption`
 * covers categories/seasons; sources use the richer key/label count shape.
 */
export interface SearchAutocompleteCatalog {
  categories: ReadonlyArray<FilterOption>;
  seasons?: ReadonlyArray<FilterOption>;
  sources?: ReadonlyArray<SearchAutocompleteSource>;
}

export interface SearchAutocompleteProps {
  /** Base id from `useId`; option ids derive from it for aria-activedescendant. */
  id: string;
  items: readonly SearchMenuItem[];
  /** Index of the highlighted row, or -1 when nothing is highlighted yet. */
  highlightIndex: number;
  onHighlight: (index: number) => void;
  onAccept: (item: SearchMenuItem) => void;
  onDeleteRecent: (entry: SearchHistoryEntry) => void;
  historyCount: number;
  maxHeight?: number;
}

export type SearchMenuItem =
  | { kind: 'filter'; suggestion: SearchSuggestion }
  | { kind: 'saved' | 'recent'; entry: SearchHistoryEntry }
  | { kind: 'history' }
  | { kind: 'help' };

export interface SearchSuggestionResult {
  query: string;
  caret: number;
}

const NUMBER_FORMAT = new Intl.NumberFormat('en-US');

interface NormalizedSuggestionCatalog {
  categories: FilterOption[];
  seasons: FilterOption[];
  sources: readonly SearchAutocompleteSource[];
  tables: TableStatus[];
}

const normalizedCatalogCache = new WeakMap<
  object,
  WeakMap<object, NormalizedSuggestionCatalog>
>();

interface ValueOption {
  value: string;
  label: string;
  dot?: string;
}

type StaticValueGroup =
  | 'is'
  | 'has'
  | 'tier'
  | 'damage'
  | 'ammo'
  | 'slot'
  | 'class'
  | 'type'
  | 'subtype';

type ValueGroup = StaticValueGroup | 'season' | 'source' | 'table' | 'category';

interface OperatorSpec {
  key: string;
  description: string;
}

const IS_OPTIONS: readonly ValueOption[] = [
  { value: 'enhanced', label: 'Enhanced trait' },
  { value: 'adept', label: 'Adept' },
  { value: 'craftable', label: 'Craftable' },
  { value: 'catalyst', label: 'Catalyst' },
  { value: 'ornament', label: 'Ornament' },
  { value: 'artifactperk', label: 'Artifact perk' },
  { value: 'redacted', label: 'Redacted' },
];

const HAS_OPTIONS: readonly ValueOption[] = [
  { value: 'lore', label: 'Has lore' },
  { value: 'watermark', label: 'Has watermark' },
  { value: 'flavor', label: 'Has flavor text' },
  { value: 'collectible', label: 'Has collectible' },
  { value: 'screenshot', label: 'Has screenshot' },
  { value: 'icon', label: 'Has icon' },
];

const TIER_OPTIONS: readonly ValueOption[] = [
  { value: 'exotic', label: 'Exotic' },
  { value: 'legendary', label: 'Legendary' },
  { value: 'rare', label: 'Rare' },
  { value: 'uncommon', label: 'Uncommon' },
  { value: 'common', label: 'Common' },
];

const ELEMENT_OPTIONS: readonly ValueOption[] = [
  { value: 'kinetic', label: 'Kinetic', dot: 'var(--el-kinetic)' },
  { value: 'arc', label: 'Arc', dot: 'var(--el-arc)' },
  { value: 'solar', label: 'Solar', dot: 'var(--el-solar)' },
  { value: 'void', label: 'Void', dot: 'var(--el-void)' },
  { value: 'stasis', label: 'Stasis', dot: 'var(--el-stasis)' },
  { value: 'strand', label: 'Strand', dot: 'var(--el-strand)' },
];

const AMMO_OPTIONS: readonly ValueOption[] = [
  { value: 'primary', label: 'Primary' },
  { value: 'special', label: 'Special' },
  { value: 'heavy', label: 'Heavy' },
];

const SLOT_OPTIONS: readonly ValueOption[] = [
  { value: 'kinetic', label: 'Kinetic' },
  { value: 'energy', label: 'Energy' },
  { value: 'power', label: 'Power' },
  { value: 'helmet', label: 'Helmet' },
  { value: 'gauntlets', label: 'Gauntlets' },
  { value: 'chest', label: 'Chest' },
  { value: 'legs', label: 'Legs' },
  { value: 'classitem', label: 'Class Item' },
  { value: 'ghost', label: 'Ghost' },
];

const CLASS_OPTIONS: readonly ValueOption[] = [
  { value: 'titan', label: 'Titan' },
  { value: 'hunter', label: 'Hunter' },
  { value: 'warlock', label: 'Warlock' },
];

const TYPE_OPTIONS: readonly ValueOption[] = [
  { value: 'weapon', label: 'Weapon' },
  { value: 'armor', label: 'Armor' },
  { value: 'mod', label: 'Mod' },
  { value: 'shader', label: 'Shader' },
  { value: 'emblem', label: 'Emblem' },
  { value: 'quest', label: 'Quest' },
  { value: 'subclass', label: 'Subclass' },
  { value: 'ghost', label: 'Ghost' },
  { value: 'ship', label: 'Ship' },
  { value: 'sparrow', label: 'Sparrow' },
  { value: 'consumable', label: 'Consumable' },
  { value: 'engram', label: 'Engram' },
  { value: 'bounty', label: 'Bounty' },
  { value: 'emote', label: 'Emote' },
  { value: 'finisher', label: 'Finisher' },
  { value: 'pattern', label: 'Pattern' },
];

const SUBTYPE_OPTIONS: readonly ValueOption[] = [
  { value: 'autorifle', label: 'Auto Rifle' },
  { value: 'handcannon', label: 'Hand Cannon' },
  { value: 'pulserifle', label: 'Pulse Rifle' },
  { value: 'scout', label: 'Scout Rifle' },
  { value: 'smg', label: 'SMG' },
  { value: 'sidearm', label: 'Sidearm' },
  { value: 'bow', label: 'Bow' },
  { value: 'shotgun', label: 'Shotgun' },
  { value: 'sniper', label: 'Sniper Rifle' },
  { value: 'fusion', label: 'Fusion Rifle' },
  { value: 'glaive', label: 'Glaive' },
  { value: 'trace', label: 'Trace Rifle' },
  { value: 'grenadelauncher', label: 'Grenade Launcher' },
  { value: 'rocket', label: 'Rocket Launcher' },
  { value: 'sword', label: 'Sword' },
  { value: 'lfr', label: 'Linear Fusion Rifle' },
  { value: 'machinegun', label: 'Machine Gun' },
];

const STATIC_VALUE_OPTIONS: Readonly<Record<StaticValueGroup, readonly ValueOption[]>> = {
  is: IS_OPTIONS,
  has: HAS_OPTIONS,
  tier: TIER_OPTIONS,
  damage: ELEMENT_OPTIONS,
  ammo: AMMO_OPTIONS,
  slot: SLOT_OPTIONS,
  class: CLASS_OPTIONS,
  type: TYPE_OPTIONS,
  subtype: SUBTYPE_OPTIONS,
};

/** Filter keys mapped to the value list they complete. */
const KEY_GROUPS: Readonly<Record<string, ValueGroup>> = {
  is: 'is',
  has: 'has',
  tier: 'tier',
  rarity: 'tier',
  damage: 'damage',
  element: 'damage',
  dmg: 'damage',
  el: 'damage',
  ammo: 'ammo',
  slot: 'slot',
  class: 'class',
  type: 'type',
  subtype: 'subtype',
  weapon: 'subtype',
  season: 'season',
  s: 'season',
  source: 'source',
  table: 'table',
  t: 'table',
  cat: 'category',
  category: 'category',
  categories: 'category',
};

const OPERATOR_SPECS: readonly OperatorSpec[] = [
  { key: 'is', description: 'Flag · enhanced, adept, craftable…' },
  { key: 'has', description: 'Has · lore, watermark, flavor…' },
  { key: 'tier', description: 'Rarity · exotic, legendary, rare…' },
  { key: 'rarity', description: 'Rarity · alias of tier' },
  { key: 'element', description: 'Element · kinetic, arc, solar…' },
  { key: 'damage', description: 'Alias of element' },
  { key: 'dmg', description: 'Alias of element' },
  { key: 'el', description: 'Alias of element' },
  { key: 'ammo', description: 'Ammo · primary, special, heavy' },
  { key: 'slot', description: 'Equip slot · kinetic, energy, power…' },
  { key: 'class', description: 'Class · titan, hunter, warlock' },
  { key: 'type', description: 'Item type · weapon, armor, mod…' },
  { key: 'subtype', description: 'Weapon frame · handcannon, smg…' },
  { key: 'weapon', description: 'Weapon frame · alias of subtype' },
  { key: 'season', description: 'Season · number, name, or latest' },
  { key: 'source', description: 'Source · raid, dungeon, trials…' },
  { key: 'table', description: 'Table · inventoryitem, perks…' },
  { key: 'trait', description: 'Trait · perk trait name' },
  { key: 'cat', description: 'Item category · Hand Cannon…' },
  { key: 'category', description: 'Item category · alias of cat' },
];

/** Core sources shown until the live catalog publishes its source list. */
const FALLBACK_SOURCES: readonly SearchAutocompleteSource[] = [
  { key: 'raid', label: 'Raid' },
  { key: 'dungeon', label: 'Dungeon' },
  { key: 'trials', label: 'Trials' },
  { key: 'ironbanner', label: 'Iron Banner' },
  { key: 'nightfall', label: 'Nightfall' },
  { key: 'strikes', label: 'Strikes' },
  { key: 'crucible', label: 'Crucible' },
  { key: 'gambit', label: 'Gambit' },
  { key: 'eververse', label: 'Eververse' },
  { key: 'seasonpass', label: 'Season Pass' },
  { key: 'events', label: 'Events' },
  { key: 'exoticquest', label: 'Exotic Quest' },
];

const EMPTY_NORMALIZED_CATALOG: NormalizedSuggestionCatalog = {
  categories: [],
  seasons: [],
  sources: FALLBACK_SOURCES,
  tables: [],
};

interface ActiveToken {
  /** Start of the whole token, including a leading `-`. */
  start: number;
  /** End of the whole token (exclusive). */
  end: number;
  /** Start of the token body, after an optional leading `-`. */
  bodyStart: number;
  negated: boolean;
  /** Lowercase key before the colon, or '' when there is no colon yet. */
  key: string;
  /** Absolute index of the colon, or -1. */
  colon: number;
}

interface RankedCandidate {
  match: readonly string[];
  suggestion: SearchSuggestion;
}

interface ScoredCandidate {
  score: number;
  order: number;
  suggestion: SearchSuggestion;
}

/**
 * Splits a query into token spans while keeping quoted segments together and
 * treating parentheses as group delimiters. `(element:so` therefore completes
 * only `element:so`, leaving both parentheses untouched. Quotes that are still
 * open swallow the rest of the query, which is exactly how the parser reads a
 * partial phrase.
 */
function tokenSpans(query: string): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  let inQuotes = false;
  let start = -1;

  for (let index = 0; index < query.length; index += 1) {
    const char = query.charAt(index);

    if (char === '"') {
      if (start < 0) start = index;
      inQuotes = !inQuotes;
      continue;
    }

    // Parentheses delimit tokens but are not part of them, so accepting a
    // suggestion inside a group can never replace the surrounding brackets.
    if (!inQuotes && (char === '(' || char === ')')) {
      if (start >= 0) {
        spans.push({ start, end: index });
        start = -1;
      }
      continue;
    }

    if (!inQuotes && /\s/.test(char)) {
      if (start >= 0) {
        spans.push({ start, end: index });
        start = -1;
      }
      continue;
    }

    if (start < 0) start = index;
  }

  if (start >= 0) spans.push({ start, end: query.length });
  return spans;
}

/** Finds the token under the caret, or null when the caret sits between tokens. */
function findActiveToken(query: string, caret: number): ActiveToken | null {
  const clamped = Math.max(0, Math.min(caret, query.length));
  const span = tokenSpans(query).find(
    (entry) => clamped >= entry.start && clamped <= entry.end,
  );
  if (!span) return null;

  let bodyStart = span.start;
  const negated = query.charAt(bodyStart) === '-' && span.end - bodyStart > 1;
  if (negated) bodyStart += 1;

  const relativeColon = query.slice(bodyStart, span.end).indexOf(':');
  const colon = relativeColon >= 0 ? bodyStart + relativeColon : -1;
  const key = colon >= 0 ? query.slice(bodyStart, colon).trim().toLowerCase() : '';

  return { start: span.start, end: span.end, bodyStart, negated, key, colon };
}

/** Lowercase similarity score: 1 = value prefix, 4 = label substring. */
function matchScore(term: string, values: readonly string[]): number | null {
  if (term.length === 0) return 0;

  let best: number | null = null;
  for (let index = 0; index < values.length; index += 1) {
    const value = (values[index] ?? '').toLowerCase();

    if (value.startsWith(term)) {
      const score = index === 0 ? 1 : 2;
      if (best === null || score < best) best = score;
      continue;
    }

    if (value.includes(term)) {
      const score = index === 0 ? 3 : 4;
      if (best === null || score < best) best = score;
    }
  }

  return best;
}

function rankSuggestions(candidates: readonly RankedCandidate[], term: string): SearchSuggestion[] {
  const scored: ScoredCandidate[] = [];

  candidates.forEach((candidate, order) => {
    const score = matchScore(term, candidate.match);
    if (score === null) return;
    scored.push({ score, order, suggestion: candidate.suggestion });
  });

  scored.sort((a, b) => a.score - b.score || a.order - b.order);
  return scored.map((entry) => entry.suggestion);
}

/** Quotes values that contain whitespace so a multi-word token survives parsing. */
function quoteValue(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value;
}

function normalizeLookup(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Unwraps typed quotes and lowercases a partial value for matching. */
function unwrapTypedValue(raw: string): string {
  let value = raw.trim();
  if (value.startsWith('"')) value = value.slice(1);
  if (value.endsWith('"')) value = value.slice(0, -1);
  return value.trim().toLowerCase();
}

function readSeasons(catalog: SearchAutocompleteCatalog): FilterOption[] {
  const raw: unknown = catalog.seasons;
  if (!Array.isArray(raw)) return [];

  const seasons: FilterOption[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const value = record.value;
    const label = record.label;
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (typeof label !== 'string' || label.trim().length === 0) continue;
    const count = record.count;
    seasons.push({
      value,
      label: label.trim(),
      ...(typeof count === 'number' && Number.isFinite(count) ? { count } : {}),
    });
  }
  return seasons;
}

function readSources(catalog: SearchAutocompleteCatalog): SearchAutocompleteSource[] {
  const raw: unknown = catalog.sources;
  if (!Array.isArray(raw)) return [];

  const sources: SearchAutocompleteSource[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const key = typeof record.key === 'string' ? record.key.trim() : '';
    const label = typeof record.label === 'string' ? record.label.trim() : '';
    if (key.length === 0 || label.length === 0) continue;

    const count = record.count;
    const rawAliases = record.aliases;
    const aliases = Array.isArray(rawAliases)
      ? rawAliases
          .filter((alias): alias is string => typeof alias === 'string')
          .map((alias) => alias.trim())
          .filter((alias) => alias.length > 0)
      : [];

    sources.push({
      key,
      label,
      ...(typeof count === 'number' && Number.isFinite(count) ? { count } : {}),
      ...(aliases.length > 0 ? { aliases } : {}),
    });
  }
  return sources;
}

function readCategories(catalog: SearchAutocompleteCatalog): FilterOption[] {
  const raw: unknown = catalog.categories;
  if (!Array.isArray(raw)) return [];

  const categories: FilterOption[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const value = record.value;
    const label = record.label;
    if (typeof value !== 'number' || !Number.isFinite(value)) continue;
    if (typeof label !== 'string' || label.trim().length === 0) continue;
    const count = record.count;
    categories.push({
      value,
      label: label.trim(),
      ...(typeof count === 'number' && Number.isFinite(count) ? { count } : {}),
    });
  }
  return categories;
}

/**
 * Folds Lite/full duplicates together (InventoryItem appears twice) so table
 * suggestions never list the same short name twice. Loaded tables win.
 */
function dedupeTables(tables: readonly TableStatus[]): TableStatus[] {
  const byShortName = new Map<string, TableStatus>();

  for (const table of tables) {
    const key = normalizeLookup(table.shortName);
    if (key.length === 0) continue;

    const existing = byShortName.get(key);
    if (!existing) {
      byShortName.set(key, table);
      continue;
    }

    const existingRank = existing.loaded ? 2 : existing.loading ? 1 : 0;
    const tableRank = table.loaded ? 2 : table.loading ? 1 : 0;
    if (tableRank > existingRank) byShortName.set(key, table);
  }

  return [...byShortName.values()];
}

function getNormalizedCatalog(
  catalog: SearchAutocompleteCatalog,
  tables: readonly TableStatus[],
): NormalizedSuggestionCatalog {
  let byTables = normalizedCatalogCache.get(catalog);
  if (!byTables) {
    byTables = new WeakMap();
    normalizedCatalogCache.set(catalog, byTables);
  }

  const cached = byTables.get(tables);
  if (cached) return cached;

  const liveSources = readSources(catalog);
  const normalized: NormalizedSuggestionCatalog = {
    categories: readCategories(catalog),
    seasons: readSeasons(catalog),
    sources: liveSources.length > 0 ? liveSources : FALLBACK_SOURCES,
    tables: dedupeTables(tables),
  };
  byTables.set(tables, normalized);
  return normalized;
}

function operatorSuggestions(typedKey: string, negated: boolean): SearchSuggestion[] {
  const term = typedKey.trim().toLowerCase();
  if (term.length < 2) return [];

  const prefix = negated ? '-' : '';
  const candidates: RankedCandidate[] = [];

  for (const operator of OPERATOR_SPECS) {
    const suggestionKey =
      operator.key === 'damage' || operator.key === 'dmg' || operator.key === 'el'
        ? 'element'
        : operator.key;
    candidates.push({
      match: [operator.key],
      suggestion: {
        id: `operator:${operator.key}`,
        insert: `${prefix}${suggestionKey}:`,
        token: `${prefix}${suggestionKey}:`,
        label: operator.description,
        completesValue: false,
      },
    });
  }

  return rankSuggestions(candidates, term);
}

function valueSuggestions(
  group: ValueGroup,
  key: string,
  negated: boolean,
  typed: string,
  catalog: NormalizedSuggestionCatalog,
): SearchSuggestion[] {
  const prefix = negated ? '-' : '';
  const candidates: RankedCandidate[] = [];

  function add(
    valueToken: string,
    label: string,
    match: readonly string[],
    options?: { count?: number; dot?: string; idSuffix?: string },
  ): void {
    const insert = `${prefix}${valueToken}`;
    const count = options?.count;
    candidates.push({
      match,
      suggestion: {
        id: `${group}:${options?.idSuffix ?? valueToken.toLowerCase()}`,
        insert,
        token: insert,
        label,
        ...(count !== undefined && count > 0 ? { count } : {}),
        ...(options?.dot !== undefined ? { dot: options.dot } : {}),
        completesValue: true,
      },
    });
  }

  if (group === 'season') {
    add(`${key}:latest`, 'Latest season', ['latest', 'latest season'], {
      idSuffix: 'latest',
    });

    for (const season of catalog.seasons) {
      const value = String(season.value);
      const dot = season.label.indexOf('·');
      const name = dot >= 0 ? season.label.slice(dot + 1).trim() : season.label;
      add(`${key}:${value}`, season.label, [value, name, season.label], {
        count: season.count,
        idSuffix: value,
      });
    }

    return rankSuggestions(candidates, typed);
  }

  if (group === 'source') {
    for (const source of catalog.sources) {
      add(`${key}:${quoteValue(source.key)}`, source.label, [
        source.key,
        source.label,
        ...(source.aliases ?? []),
      ], { count: source.count, idSuffix: source.key });
    }

    return rankSuggestions(candidates, typed);
  }

  if (group === 'table') {
    const liveTables = catalog.tables;
    const artifactLive = liveTables.find(
      (table) => normalizeLookup(table.shortName) === 'artifactperks',
    );

    add(`${key}:artifactperks`, 'Artifact Perks', ['artifactperks', 'artifact perks'], {
      count: artifactLive?.loaded ? artifactLive.count : undefined,
      idSuffix: 'artifactperks',
    });

    for (const table of liveTables) {
      const normalized = normalizeLookup(table.shortName);
      if (normalized.length === 0 || normalized === 'artifactperks') continue;

      add(`${key}:${normalized}`, table.shortName, [
        normalized,
        table.shortName,
        table.name,
      ], {
        count: table.loaded ? table.count : undefined,
        idSuffix: normalized,
      });
    }

    return rankSuggestions(candidates, typed);
  }

  if (group === 'category') {
    for (const category of catalog.categories) {
      add(`${key}:${quoteValue(category.label)}`, category.label, [category.label], {
        count: category.count,
        idSuffix: category.label,
      });
    }

    return rankSuggestions(candidates, typed);
  }

  for (const option of STATIC_VALUE_OPTIONS[group]) {
    add(`${key}:${option.value}`, option.label, [option.value, option.label], {
      dot: option.dot,
      idSuffix: option.value,
    });
  }

  return rankSuggestions(candidates, typed);
}

/**
 * Builds the suggestions for the token at `caret`. Returns an empty array when
 * the caret is between tokens, the query is empty, or nothing matches.
 */
export function buildSearchSuggestions(
  query: string,
  caret: number,
  catalog: SearchAutocompleteCatalog,
  tables: readonly TableStatus[],
): SearchSuggestion[] {
  const clamped = Math.max(0, Math.min(caret, query.length));
  const token = findActiveToken(query, clamped);
  if (!token) return [];

  if (token.colon >= 0) {
    // The caret is inside the key: complete the operator instead of its value.
    if (clamped <= token.colon) {
      const typedKey = query.slice(token.bodyStart, Math.min(clamped, token.colon));
      return operatorSuggestions(typedKey, token.negated);
    }

    const group = KEY_GROUPS[token.key];
    if (!group) return [];

    const valueEnd = Math.max(token.colon + 1, Math.min(clamped, token.end));
    const typed = unwrapTypedValue(query.slice(token.colon + 1, valueEnd));
    const normalizedCatalog =
      group === 'season' ||
      group === 'source' ||
      group === 'table' ||
      group === 'category'
        ? getNormalizedCatalog(catalog, tables)
        : EMPTY_NORMALIZED_CATALOG;
    return valueSuggestions(
      group,
      group === 'damage' ? 'element' : token.key,
      token.negated,
      typed,
      normalizedCatalog,
    );
  }

  const typedKey = query.slice(
    token.bodyStart,
    Math.max(token.bodyStart, Math.min(clamped, token.end)),
  );
  return operatorSuggestions(typedKey, token.negated);
}

/**
 * Replaces only the active token with the suggestion, preserving everything
 * before and after it. Completed `key:value` tokens get one trailing space
 * unless whitespace or a closing group paren already follows, and the returned
 * caret sits after the inserted text so the user can keep typing.
 */
export function applySearchSuggestion(
  query: string,
  caret: number,
  suggestion: SearchSuggestion,
): SearchSuggestionResult {
  const clamped = Math.max(0, Math.min(caret, query.length));
  const token = findActiveToken(query, clamped);
  const start = token?.start ?? clamped;
  const end = token?.end ?? clamped;

  const before = query.slice(0, start);
  const after = query.slice(end);
  const needsSpace = suggestion.completesValue && !/^[\s)]/.test(after);
  const insert = needsSpace ? `${suggestion.insert} ` : suggestion.insert;

  return {
    query: `${before}${insert}${after}`,
    caret: before.length + insert.length,
  };
}

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join(' ');
}

/**
 * Composited, keyboard-driven suggestion list for the search bar. The Header
 * owns focus/caret/highlight state; this component only renders the listbox and
 * forwards mouse interaction back through the same accept callback.
 */
export const SearchAutocomplete = memo(function SearchAutocomplete({
  id,
  items,
  highlightIndex,
  onHighlight,
  onAccept,
  onDeleteRecent,
  historyCount,
  maxHeight,
}: SearchAutocompleteProps): ReactNode {
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the highlighted row AND its neighbours fully inside the scroll port.
  // The footer is a sibling below this scroller, never an overlay, so the last
  // row can never be clipped or covered. Scrolling is instant (not smooth) so
  // the target is already in view on the next keydown.
  useLayoutEffect(() => {
    if (highlightIndex < 0) return;

    const list = listRef.current;
    if (!list) return;

    const options = list.querySelectorAll<HTMLElement>('[role="option"]');
    const activeEl = options.item(highlightIndex);
    if (!(activeEl instanceof HTMLElement)) return;

    const prevEl = options.item(highlightIndex - 1);
    const nextEl = options.item(highlightIndex + 1);
    const topAnchor = prevEl instanceof HTMLElement ? prevEl : activeEl;
    const bottomAnchor = nextEl instanceof HTMLElement ? nextEl : activeEl;

    const listRect = list.getBoundingClientRect();
    const computed = window.getComputedStyle(list);
    const paddingTop = Number.parseFloat(computed.paddingTop) || 0;
    const paddingBottom = Number.parseFloat(computed.paddingBottom) || 0;
    const scrollTop = list.scrollTop;

    const desiredTop =
      topAnchor.getBoundingClientRect().top - listRect.top + scrollTop - paddingTop;
    const desiredBottom =
      bottomAnchor.getBoundingClientRect().bottom - listRect.top + scrollTop + paddingBottom;

    if (desiredTop < scrollTop) {
      list.scrollTop = Math.max(0, desiredTop);
    } else if (desiredBottom > scrollTop + list.clientHeight) {
      list.scrollTop = desiredBottom - list.clientHeight;
    }
  }, [highlightIndex, items]);

  if (items.length === 0) return null;

  const hintKind = items[highlightIndex]?.kind ?? items[0]?.kind;
  const hintText =
    hintKind === 'filter'
      ? 'Tab/Enter insert'
      : 'Enter run';

  let section: 'saved' | 'recent' | 'filter' | null = null;

  return (
    <div
      className={styles.panel}
      style={maxHeight !== undefined ? { maxHeight: `min(22rem, ${maxHeight}px)` } : undefined}
    >
      <div
        ref={listRef}
        className={styles.list}
        role="listbox"
        id={`${id}-list`}
        aria-label="Search suggestions"
      >
        {items.map((item, index) => {
          const itemSection =
            item.kind === 'saved' || item.kind === 'recent' || item.kind === 'filter'
              ? item.kind
              : null;
          const heading =
            itemSection !== null && itemSection !== section
              ? itemSection === 'saved'
                ? 'Saved'
                : itemSection === 'recent'
                  ? 'Recent'
                  : 'Filters'
              : null;
          section = itemSection ?? section;

          const active = index === highlightIndex;
          const optionProps = {
            id: `${id}-option-${index}`,
            role: 'option' as const,
            'aria-selected': active,
            className: cx(styles.option, active && styles.optionActive),
            onMouseDown: (event: React.MouseEvent<HTMLDivElement>) => event.preventDefault(),
            onClick: () => onAccept(item),
            onMouseEnter: () => onHighlight(index),
          };

          if (item.kind === 'filter') {
            const suggestion = item.suggestion;
            return (
              <div key={suggestion.id}>
                {heading && <div className={styles.section} role="presentation">{heading}</div>}
                <div
                  {...optionProps}
                  title={`${suggestion.insert} — ${suggestion.label}`}
                >
                  {suggestion.dot !== undefined ? (
                    <span
                      className={styles.dot}
                      style={{ background: suggestion.dot }}
                      aria-hidden="true"
                    />
                  ) : (
                    <span className={styles.dotSpacer} aria-hidden="true" />
                  )}
                  <span className={styles.token}>{suggestion.token}</span>
                  <span className={styles.label}>{suggestion.label}</span>
                  {suggestion.count !== undefined && (
                    <span className={styles.count}>{NUMBER_FORMAT.format(suggestion.count)}</span>
                  )}
                </div>
              </div>
            );
          }

          if (item.kind === 'saved' || item.kind === 'recent') {
            const entry = item.entry;
            return (
              <div key={`${item.kind}:${entry.id}`}>
                {heading && <div className={styles.section} role="presentation">{heading}</div>}
                <div
                  {...optionProps}
                  className={cx(optionProps.className, styles.historyOption)}
                  title={entry.name ? `${entry.name} — ${entry.query}` : entry.query}
                >
                  <span className={item.kind === 'saved' ? styles.savedIcon : styles.recentIcon}>
                    {item.kind === 'saved' ? (
                      <StarFilledIcon size={12} />
                    ) : (
                      <ClockIcon size={12} />
                    )}
                  </span>
                  <span className={styles.historyText}>
                    {entry.name ? (
                      <>
                        <strong className={styles.historyName}>{entry.name}</strong>
                        <span className={styles.historyQuery}>{entry.query}</span>
                      </>
                    ) : (
                      <span className={styles.historyQuery}>{entry.query}</span>
                    )}
                  </span>
                  <span className={styles.historyScope}>
                    {entry.scope.table === 'all' ? 'All tables' : getShortTableName(entry.scope.table)}
                  </span>
                  {item.kind === 'recent' && (
                    <button
                      type="button"
                      className={styles.deleteRecent}
                      aria-label={`Remove recent search ${entry.query}`}
                      title="Remove from recent searches"
                      onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        onDeleteRecent(entry);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            );
          }

          section = null;
          return (
            <div key={item.kind}>
              {item.kind === 'history' ? (
                <div {...optionProps} className={cx(optionProps.className, styles.actionOption)}>
                  <span>Search history…</span>
                  {historyCount > 0 && <span className={styles.historyBadge}>{historyCount}</span>}
                </div>
              ) : (
                <div {...optionProps} className={cx(optionProps.className, styles.actionOption)}>
                  <span>Search syntax help…</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className={styles.footer} aria-hidden="true">
        <span>↑↓ navigate</span>
        <span>·</span>
        <span>{hintText}</span>
        <span>·</span>
        <span>Esc dismiss</span>
      </div>
    </div>
  );
});
