import {
  lazy,
  Suspense,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type {
  DefinitionRef,
  ImageScalingMode,
  ResolvedHashSummary,
} from '../../types/manifest';
import type { JsonExpandMode } from '../../stores/explorer';
import { annotateEnumField } from '../../manifest/enums';
import {
  bungieAssetUrl,
  getTargetTablesForField,
  isTablelessField,
  getTargetTablesForObjectKey,
  isBungieImagePath,
  supportsBungieAssetCors,
  toUnsignedHash,
} from '../../manifest/hash';
import { getShortTableName } from '../../manifest/tables';
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  ExternalLinkIcon,
  MaximizeIcon,
  MinimizeIcon,
} from '../../ui/Icons';
import { ClearSearchInput } from '../../ui/ClearSearchInput';
import {
  activateOnMiddleClick,
  preventMiddleClickAutoScroll,
} from '../middleClick';
import { BungieIcon } from '../BungieIcon';
import {
  selectFilteredChildren,
  useWindowedRows,
  type RowMeasurements,
  type FilterChildCandidate,
} from './jsonTreeFilter';
import styles from './JsonTree.module.scss';

const LazyColorSwatchWidget = lazy(() =>
  import('./ColorSwatchWidget').then((module) => ({
    default: module.ColorSwatchWidget,
  })),
);
const LazyImageLightbox = lazy(() =>
  import('./ImageLightbox').then((module) => ({ default: module.ImageLightbox })),
);

export interface JsonTreeProps {
  data: Record<string, unknown>;
  /** Table the definition comes from. Some enum fields mean something else per table. */
  table?: string;
  /** Previous snapshot. When supplied, Formatted JSON opens in a change-focused diff view. */
  diffBefore?: unknown;
  resolvedRefs: Record<string, ResolvedHashSummary>;
  onNavigateRef: (ref: DefinitionRef, inNewTab?: boolean) => void;
  onCopy: (text: string, label: string) => void;
  /** Seed/sync the filter, for example when restoring tab history or Deep Search. */
  initialFilter?: string;
  onFilterChange?: (filter: string) => void;
  /** Restored manual expand/collapse overrides keyed by JSON path. */
  initialExpanded?: Record<string, boolean>;
  onExpandedChange?: (expanded: Record<string, boolean>) => void;
  /** Restored Expand all / Collapse all toolbar mode. */
  initialExpandMode?: JsonExpandMode;
  onExpandModeChange?: (mode: JsonExpandMode) => void;
  imageScaling?: ImageScalingMode;
  /** Let the containing History page own vertical scrolling. */
  embedded?: boolean;
  /** Hide the Filter/Find input and its mode toggle. */
  hideSearch?: boolean;
  /** Optional controls rendered at the leading edge of the tree toolbar. */
  toolbarLeading?: ReactNode;
  session?: JsonTreeSession;
  jumpToPath?: string;
  initialScrollTop?: number;
  onJumpComplete?: (path: string) => void;
}

interface ColorSwatch {
  r: number;
  g: number;
  b: number;
  a: number;
}

function asColorSwatch(value: unknown): ColorSwatch | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.red === 'number' &&
    typeof obj.green === 'number' &&
    typeof obj.blue === 'number'
  ) {
    const a = typeof obj.alpha === 'number' ? obj.alpha / 255 : 1;
    return {
      r: Math.max(0, Math.min(255, Math.round(obj.red))),
      g: Math.max(0, Math.min(255, Math.round(obj.green))),
      b: Math.max(0, Math.min(255, Math.round(obj.blue))),
      a: Math.max(0, Math.min(1, a)),
    };
  }
  return null;
}

function getCollapsedPeek(value: Record<string, unknown>, isArray: boolean): string | null {
  if (isArray) {
    return null;
  }
  const name = value.name;
  if (typeof name === 'string' && name.trim().length > 0) {
    const trimmed = name.trim();
    return `"${trimmed.length > 36 ? `${trimmed.slice(0, 35)}…` : trimmed}"`;
  }
  const dp = value.displayProperties;
  if (typeof dp === 'object' && dp !== null && typeof (dp as Record<string, unknown>).name === 'string') {
    const dpName = String((dp as Record<string, unknown>).name).trim();
    if (dpName) {
      return `"${dpName.length > 36 ? `${dpName.slice(0, 35)}…` : dpName}"`;
    }
  }
  if (Array.isArray(value.socketEntries) && Array.isArray(value.socketCategories)) {
    return `${value.socketCategories.length} categories, ${value.socketEntries.length} sockets`;
  }
  if (typeof value.tierTypeName === 'string' && value.tierTypeName) {
    return `"${value.tierTypeName}"`;
  }
  return null;
}

function highlightText(text: string, needle: string, active = false): ReactNode {
  if (!needle) {
    return text;
  }
  const lower = text.toLowerCase();
  const idx = lower.indexOf(needle);
  if (idx < 0) {
    return text;
  }
  return (
    <>
      {text.slice(0, idx)}
      <mark className={active ? `${styles.match} ${styles.matchActive}` : styles.match}>
        {text.slice(idx, idx + needle.length)}
      </mark>
      {text.slice(idx + needle.length)}
    </>
  );
}

function resolveHashForNode(
  fieldName: string,
  parentKey: string | undefined,
  value: number,
  resolvedRefs: Record<string, ResolvedHashSummary>,
): ResolvedHashSummary | null {
  if (!Number.isInteger(value) || value === 0) {
    return null;
  }
  if ((fieldName === 'hash' && parentKey === undefined) || isTablelessField(fieldName)) {
    return null;
  }
  const unsigned = toUnsignedHash(value);
  const targets = getTargetTablesForField(fieldName, parentKey);

  if (targets.length > 0) {
    for (const table of targets) {
      const direct = resolvedRefs[`${table}:${unsigned}`];
      if (direct) {
        return direct;
      }
    }
    return resolvedRefs[String(unsigned)] ?? null;
  }

  const looksLikeHashKey =
    /hash(es)?$/i.test(fieldName) ||
    (parentKey !== undefined && /hash(es)?$/i.test(parentKey));
  if (looksLikeHashKey) {
    const anyMatch = resolvedRefs[String(unsigned)];
    if (anyMatch) {
      return anyMatch;
    }
  }

  return null;
}

/** Smaller keys are positions unless their parent holds that kind of hash. */
const MIN_KEY_HASH = 65_536;

/**
 * Resolve a numeric object key such as `stats.stats["4284893193"]` against the
 * definition's resolved refs. The parent property tells us which table the key
 * belongs to; bare-key entries are the fallback for older payloads.
 */
function resolveObjectKeyRef(
  nodeKey: string,
  parentKey: string | undefined,
  resolvedRefs: Record<string, ResolvedHashSummary>,
): ResolvedHashSummary | null {
  if (!/^\d+$/.test(nodeKey)) {
    return null;
  }
  const numeric = Number(nodeKey);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    return null;
  }

  const unsigned = toUnsignedHash(numeric);
  const tables = getTargetTablesForObjectKey(parentKey);
  for (const table of tables) {
    const direct = resolvedRefs[`${table}:${unsigned}`] ?? resolvedRefs[`${table}:${nodeKey}`];
    if (direct) {
      return direct;
    }
  }

  const bare = resolvedRefs[String(unsigned)];
  // Position 1 of a list is not item category 1.
  return bare && (unsigned >= MIN_KEY_HASH || tables.includes(bare.table)) ? bare : null;
}

const CHILDREN_CHUNK_SIZE = 120;
type FilterCache = WeakMap<object, boolean>;

function refLabelMatches(
  table: string,
  name: string | undefined,
  hash: number,
  filterLower: string,
): boolean {
  const shortTable = getShortTableName(table).toLowerCase();
  const hashText = String(hash);
  return (
    (typeof name === 'string' && name.toLowerCase().includes(filterLower)) ||
    shortTable.includes(filterLower) ||
    hashText.includes(filterLower) ||
    `#${hashText}`.includes(filterLower)
  );
}

/**
 * Does this node itself match the query? Runs before any descendant walking so
 * resolved context labels ("Stat: Reload Speed") and enum annotations
 * ("Solar", "Exotic") match exactly like raw keys and values. Keeping this
 * check outside the object cache means the cached subtree result is still keyed
 * only by object identity (a parsed manifest definition is a tree), while the
 * per-node context lookup stays correct for its own key/parent pair.
 */
function matchesNodeSelf(
  nodeKey: string,
  parentKey: string | undefined,
  value: unknown,
  filterLower: string,
  resolvedRefs: Record<string, ResolvedHashSummary>,
  table: string | undefined,
): boolean {
  if (!filterLower) {
    return false;
  }
  if (nodeKey.toLowerCase().includes(filterLower)) {
    return true;
  }
  if (value === null || value === undefined) {
    return 'null'.includes(filterLower);
  }
  if (typeof value === 'string') {
    return value.toLowerCase().includes(filterLower);
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    if (String(value).toLowerCase().includes(filterLower)) {
      return true;
    }
    if (typeof value !== 'number') {
      return false;
    }
    const resolvedRef = resolveHashForNode(
      nodeKey,
      parentKey,
      value,
      resolvedRefs,
    );
    if (
      resolvedRef &&
      refLabelMatches(
        resolvedRef.table,
        resolvedRef.name,
        resolvedRef.hash,
        filterLower,
      )
    ) {
      return true;
    }
    const enumInfo = annotateEnumField(nodeKey, value, parentKey, table);
    return enumInfo
      ? enumInfo.label.toLowerCase().includes(filterLower) ||
          enumInfo.enumName.toLowerCase().includes(filterLower)
      : false;
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    const objectRef = resolveObjectKeyRef(nodeKey, parentKey, resolvedRefs);
    if (
      objectRef &&
      refLabelMatches(
        objectRef.table,
        objectRef.name,
        objectRef.hash,
        filterLower,
      )
    ) {
      return true;
    }
  }
  return false;
}

function matchesFilter(
  key: string,
  value: unknown,
  filterLower: string,
  cache: FilterCache,
  parentKey: string | undefined,
  resolvedRefs: Record<string, ResolvedHashSummary>,
  table: string | undefined,
): boolean {
  return matchesNodeSelf(key, parentKey, value, filterLower, resolvedRefs, table) ||
    (isTreeContainer(value) && matchesDescendant(key, value, filterLower, cache, resolvedRefs, table));
}

function matchesDescendant(
  key: string,
  value: Record<string, unknown> | unknown[],
  filterLower: string,
  cache: FilterCache,
  resolvedRefs: Record<string, ResolvedHashSummary>,
  table: string | undefined,
): boolean {
  const cached = cache.get(value);
  if (cached !== undefined) {
    return cached;
  }
  let result = false;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (
        matchesFilter(
          String(index),
          value[index],
          filterLower,
          cache,
          key,
          resolvedRefs,
          table,
        )
      ) {
        result = true;
        break;
      }
    }
  } else {
    const entries = Object.entries(value as Record<string, unknown>);
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (
        entry &&
        matchesFilter(
          entry[0],
          entry[1],
          filterLower,
          cache,
          key,
          resolvedRefs,
          table,
        )
      ) {
        result = true;
        break;
      }
    }
  }
  cache.set(value, result);
  return result;
}

interface FindMatch {
  path: string;
  ancestorPaths: string[];
}

const MAX_FIND_MATCHES = 5_000;

interface FindMatchesResult {
  matches: readonly FindMatch[];
  truncated: boolean;
}

const NO_FIND_MATCHES: readonly FindMatch[] = [];

function collectFindMatches(
  data: Record<string, unknown>,
  filterLower: string,
  resolvedRefs: Record<string, ResolvedHashSummary>,
  table: string | undefined,
): FindMatchesResult {
  const matches: FindMatch[] = [];
  // A single mutable ancestor stack: `ancestors.slice()` only runs when a
  // match is actually recorded, keeping large definitions O(N) instead of O(N²).
  const ancestors: string[] = [];

  const visit = (
    nodeKey: string,
    parentKey: string | undefined,
    path: string,
    value: unknown,
  ): void => {
    if (matches.length > MAX_FIND_MATCHES) return;
    if (matchesNodeSelf(nodeKey, parentKey, value, filterLower, resolvedRefs, table)) {
      matches.push({ path, ancestorPaths: ancestors.slice() });
    }

    if (Array.isArray(value)) {
      ancestors.push(path);
      for (
        let index = 0;
        index < value.length && matches.length <= MAX_FIND_MATCHES;
        index += 1
      ) {
        const childKey = String(index);
        visit(childKey, nodeKey, `${path}[${childKey}]`, value[index]);
      }
      ancestors.pop();
    } else if (typeof value === 'object' && value !== null) {
      ancestors.push(path);
      const entries = Object.entries(value as Record<string, unknown>);
      for (
        let index = 0;
        index < entries.length && matches.length <= MAX_FIND_MATCHES;
        index += 1
      ) {
        const entry = entries[index];
        if (!entry) {
          continue;
        }
        visit(entry[0], nodeKey, `${path}.${entry[0]}`, entry[1]);
      }
      ancestors.pop();
    }
  };

  const rootEntries = Object.entries(data);
  for (
    let index = 0;
    index < rootEntries.length && matches.length <= MAX_FIND_MATCHES;
    index += 1
  ) {
    const entry = rootEntries[index];
    if (!entry) {
      continue;
    }
    visit(entry[0], undefined, entry[0], entry[1]);
  }
  return {
    matches: matches.slice(0, MAX_FIND_MATCHES),
    truncated: matches.length > MAX_FIND_MATCHES,
  };
}

type JsonNodeDiffKind = 'added' | 'removed' | 'changed' | 'same';

interface JsonNodeDiff {
  kind: JsonNodeDiffKind;
  hasChanges: boolean;
  oldValue?: unknown;
}

interface JsonTreeDiff {
  data: Record<string, unknown>;
  nodes: ReadonlyMap<string, JsonNodeDiff>;
  stats: {
    added: number;
    changed: number;
    removed: number;
  };
}

function isTreeContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null;
}

function treeChildPath(parentPath: string, key: string, isArray: boolean): string {
  if (isArray) return `${parentPath}[${key}]`;
  return parentPath ? `${parentPath}.${key}` : key;
}

/** Index the immediate child segments of restored paths under each parent. */
function indexExpandedPaths(paths: Record<string, boolean> | undefined): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const path of Object.keys(paths ?? {})) {
    const boundaries = [0];
    for (const match of path.matchAll(/\[\d+\]|\./g)) boundaries.push(match.index!);
    boundaries.push(path.length);
    for (let i = 1; i < boundaries.length - 1; i += 1) {
      const start = boundaries[i]!;
      const parent = path.slice(0, start);
      let children = index.get(parent);
      if (!children) index.set(parent, children = new Set());
      if (path[start] === '.') {
        // A literal object key may itself contain a dot or brackets.
        for (let end = i + 1; end < boundaries.length; end += 1) {
          children.add(path.slice(start + 1, boundaries[end]));
        }
      } else {
        children.add(path.slice(start, boundaries[i + 1]));
      }
    }
  }
  return index;
}

function restoredChildLimit(
  path: string,
  count: number,
  objectKeys: string[] | null,
  index: ReadonlyMap<string, Set<string>>,
): number {
  const restored = index.get(path);
  if (!restored || count <= CHILDREN_CHUNK_SIZE) return CHILDREN_CHUNK_SIZE;
  if (objectKeys) {
    for (let childIndex = count - 1; childIndex >= CHILDREN_CHUNK_SIZE; childIndex -= 1) {
      if (restored.has(objectKeys[childIndex]!)) return childIndex + 1;
    }
    return CHILDREN_CHUNK_SIZE;
  }
  let limit = CHILDREN_CHUNK_SIZE;
  for (const segment of restored) {
    const childIndex = /^\[\d+\]$/.test(segment) ? Number(segment.slice(1, -1)) : -1;
    if (childIndex < count) limit = Math.max(limit, childIndex + 1);
  }
  return limit;
}

/** Resolve a reverse-reference path using the same address rules as the tree. */
export function findJsonPath(data: Record<string, unknown>, target: string): string[] | null {
  const parents: string[] = [];
  const visit = (value: Record<string, unknown> | unknown[], parentPath: string): boolean => {
    const isArray = Array.isArray(value);
    for (const [key, child] of Object.entries(value)) {
      const path = treeChildPath(parentPath, key, isArray);
      if (path === target) return true;
      if (
        isTreeContainer(child) &&
        (target.startsWith(path + '.') || target.startsWith(path + '['))
      ) {
        parents.push(path);
        if (visit(child, path)) return true;
        parents.pop();
      }
    }
    return false;
  };
  return visit(data, '') ? parents : null;
}

type ArrayAlignment = Array<{
  oldIndex: number | null;
  newIndex: number | null;
}>;

const MAX_SEQUENCE_DIFF_SIZE = 400;
const ARRAY_IDENTITY_KEYS = [
  'hash',
  'itemHash',
  'plugItemHash',
  'socketTypeHash',
  'statHash',
  'perkHash',
  'objectiveHash',
  'socketCategoryHash',
] as const;

function isPrimitiveArrayValue(value: unknown): boolean {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function resolvedRefDisplayName(
  table: string,
  name: string | undefined,
  hash: number,
): string {
  const shortTable = getShortTableName(table);
  const trimmedName = name?.trim();
  return trimmedName ? `${shortTable} "${trimmedName}"` : `${shortTable} #${hash}`;
}

function identityValue(value: unknown): string | null {
  if (
    value === null ||
    (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
  ) {
    return null;
  }
  return `${typeof value}:${String(value)}`;
}

function uniqueObjectArrayIdentities(
  before: readonly unknown[],
  after: readonly unknown[],
): { before: string[]; after: string[] } | null {
  const objects = [...before, ...after];
  if (
    objects.some(
      (value) =>
        typeof value !== 'object' ||
        value === null ||
        Array.isArray(value),
    )
  ) {
    return null;
  }

  for (const key of ARRAY_IDENTITY_KEYS) {
    const read = (values: readonly unknown[]): string[] | null => {
      const identities: string[] = [];
      for (const value of values) {
        const identity = identityValue((value as Record<string, unknown>)[key]);
        if (identity === null) return null;
        identities.push(`${key}:${identity}`);
      }
      return new Set(identities).size === identities.length ? identities : null;
    };
    const beforeIdentities = read(before);
    const afterIdentities = read(after);
    if (beforeIdentities && afterIdentities) {
      return { before: beforeIdentities, after: afterIdentities };
    }
  }
  return null;
}

function lcsArrayAlignment<T>(
  before: readonly T[],
  after: readonly T[],
  equal: (left: T, right: T) => boolean,
): ArrayAlignment {
  const table = Array.from(
    { length: before.length + 1 },
    () => new Uint16Array(after.length + 1),
  );
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      table[i]![j] = equal(before[i]!, after[j]!)
        ? (table[i + 1]![j + 1] ?? 0) + 1
        : Math.max(table[i + 1]![j] ?? 0, table[i]![j + 1] ?? 0);
    }
  }

  const alignment: ArrayAlignment = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && equal(before[i]!, after[j]!)) {
      alignment.push({ oldIndex: i, newIndex: j });
      i += 1;
      j += 1;
    } else if (
      i < before.length &&
      (j >= after.length || table[i + 1]![j]! >= table[i]![j + 1]!)
    ) {
      alignment.push({ oldIndex: i, newIndex: null });
      i += 1;
    } else {
      alignment.push({ oldIndex: null, newIndex: j });
      j += 1;
    }
  }
  return alignment;
}

function pairAdjacentPrimitiveReplacements(alignment: ArrayAlignment): ArrayAlignment {
  const result: ArrayAlignment = [];
  let cursor = 0;
  while (cursor < alignment.length) {
    const entry = alignment[cursor]!;
    if (entry.oldIndex !== null && entry.newIndex !== null) {
      result.push(entry);
      cursor += 1;
      continue;
    }

    const removed: number[] = [];
    const added: number[] = [];
    while (cursor < alignment.length) {
      const current = alignment[cursor]!;
      if (current.oldIndex !== null && current.newIndex !== null) break;
      if (current.oldIndex !== null) removed.push(current.oldIndex);
      if (current.newIndex !== null) added.push(current.newIndex);
      cursor += 1;
    }

    const paired = Math.min(removed.length, added.length);
    for (let index = 0; index < paired; index += 1) {
      result.push({ oldIndex: removed[index]!, newIndex: added[index]! });
    }
    for (let index = paired; index < removed.length; index += 1) {
      result.push({ oldIndex: removed[index]!, newIndex: null });
    }
    for (let index = paired; index < added.length; index += 1) {
      result.push({ oldIndex: null, newIndex: added[index]! });
    }
  }
  return result;
}

function alignArrayChanges(before: readonly unknown[], after: readonly unknown[]): ArrayAlignment {
  if (Math.max(before.length, after.length) > MAX_SEQUENCE_DIFF_SIZE) {
    return Array.from({ length: Math.max(before.length, after.length) }, (_, index) => ({
      oldIndex: index < before.length ? index : null,
      newIndex: index < after.length ? index : null,
    }));
  }

  if (before.every(isPrimitiveArrayValue) && after.every(isPrimitiveArrayValue)) {
    return pairAdjacentPrimitiveReplacements(lcsArrayAlignment(before, after, Object.is));
  }

  const identities = uniqueObjectArrayIdentities(before, after);
  if (identities) {
    return lcsArrayAlignment(
      identities.before,
      identities.after,
      (left, right) => left === right,
    );
  }

  return Array.from({ length: Math.max(before.length, after.length) }, (_, index) => ({
    oldIndex: index < before.length ? index : null,
    newIndex: index < after.length ? index : null,
  }));
}

function createJsonTreeDiff(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): JsonTreeDiff {
  const nodes = new Map<string, JsonNodeDiff>();
  const stats = { added: 0, changed: 0, removed: 0 };

  const markSubtree = (
    path: string,
    value: unknown,
    kind: 'added' | 'removed',
  ): void => {
    nodes.set(path, { kind, hasChanges: true });
    if (Array.isArray(value)) {
      if (value.length === 0) stats[kind === 'added' ? 'added' : 'removed'] += 1;
      value.forEach((child, index) =>
        markSubtree(treeChildPath(path, String(index), true), child, kind),
      );
    } else if (typeof value === 'object' && value !== null) {
      const entries = Object.entries(value as Record<string, unknown>);
      if (entries.length === 0) stats[kind === 'added' ? 'added' : 'removed'] += 1;
      entries.forEach(([key, child]) =>
        markSubtree(treeChildPath(path, key, false), child, kind),
      );
    } else {
      stats[kind === 'added' ? 'added' : 'removed'] += 1;
    }
  };

  const markDescendants = (
    path: string,
    value: unknown,
    kind: 'added' | 'removed',
  ): void => {
    if (Array.isArray(value)) {
      value.forEach((child, index) =>
        markSubtree(treeChildPath(path, String(index), true), child, kind),
      );
    } else if (typeof value === 'object' && value !== null) {
      Object.entries(value as Record<string, unknown>).forEach(([key, child]) =>
        markSubtree(treeChildPath(path, key, false), child, kind),
      );
    }
  };

  const mergeNode = (
    path: string,
    oldValue: unknown,
    newValue: unknown,
    hasOld: boolean,
    hasNew: boolean,
  ): unknown => {
    if (!hasOld) {
      markSubtree(path, newValue, 'added');
      return newValue;
    }
    if (!hasNew) {
      markSubtree(path, oldValue, 'removed');
      return oldValue;
    }

    if (
      isTreeContainer(oldValue) &&
      isTreeContainer(newValue) &&
      Array.isArray(oldValue) === Array.isArray(newValue)
    ) {
      const oldArray = Array.isArray(oldValue);
      const newArray = Array.isArray(newValue);
      const mergedEntries: Array<readonly [string, unknown]> = [];
      let hasChanges = false;

      if (oldArray && newArray) {
        const oldItems = oldValue as unknown[];
        const newItems = newValue as unknown[];
        alignArrayChanges(oldItems, newItems).forEach((pair) => {
          const key = String(mergedEntries.length);
          const childPath = treeChildPath(path, key, true);
          const hasOld = pair.oldIndex !== null;
          const hasNew = pair.newIndex !== null;
          const child = mergeNode(
            childPath,
            hasOld ? oldItems[pair.oldIndex!] : undefined,
            hasNew ? newItems[pair.newIndex!] : undefined,
            hasOld,
            hasNew,
          );
          mergedEntries.push([key, child]);
          hasChanges ||= nodes.get(childPath)?.hasChanges ?? false;
        });
      } else {
        const keys = [
          ...Object.keys(newValue as Record<string, unknown>),
          ...Object.keys(oldValue as Record<string, unknown>).filter(
            (key) => !Object.prototype.hasOwnProperty.call(newValue, key),
          ),
        ];
        keys.forEach((key) => {
          const childHasOld = Object.prototype.hasOwnProperty.call(oldValue, key);
          const childHasNew = Object.prototype.hasOwnProperty.call(newValue, key);
          const childPath = treeChildPath(path, key, false);
          const child = mergeNode(
            childPath,
            (oldValue as Record<string, unknown>)[key],
            (newValue as Record<string, unknown>)[key],
            childHasOld,
            childHasNew,
          );
          mergedEntries.push([key, child]);
          hasChanges ||= nodes.get(childPath)?.hasChanges ?? false;
        });
      }

      const mergedValue = oldArray
        ? mergedEntries.map(([, child]) => child)
        : Object.fromEntries(mergedEntries);
      nodes.set(path, {
        kind: hasChanges ? 'changed' : 'same',
        hasChanges,
      });
      return mergedValue;
    }

    if (Object.is(oldValue, newValue)) {
      nodes.set(path, { kind: 'same', hasChanges: false });
      return newValue;
    }

    stats.changed += 1;
    nodes.set(path, { kind: 'changed', hasChanges: true, oldValue });
    if (isTreeContainer(newValue)) {
      markDescendants(path, newValue, 'added');
    }
    return newValue;
  };

  const merged = mergeNode('', before, after, true, true);
  return {
    data: (merged ?? {}) as Record<string, unknown>,
    nodes,
    stats,
  };
}

interface InlineImagePreviewProps {
  path: string;
  imageScaling: ImageScalingMode;
  onOpenLightbox: (url: string, path: string) => void;
}

function InlineImagePreview({
  path,
  imageScaling,
  onOpenLightbox,
}: InlineImagePreviewProps): ReactNode {
  const [dimsState, setDimsState] = useState<{ url: string; w: number; h: number } | null>(null);
  const [plainCorsUrl, setPlainCorsUrl] = useState<string | null>(null);
  const [erroredUrl, setErroredUrl] = useState<string | null>(null);
  const url = bungieAssetUrl(path);
  const dims = dimsState?.url === url ? dimsState : null;
  const errored = erroredUrl === url;
  const useAnonymousCors = supportsBungieAssetCors(path) && plainCorsUrl !== url;
  const isInteger = imageScaling === 'integer';
  const looksLikeScreenshot = /screenshot|banner|pgcr/i.test(path);
  // Only compact square-ish icons get the small frame. Screenshots, emblem
  // banners, and other wide assets keep their natural aspect ratio.
  const isWide =
    looksLikeScreenshot || (dims !== null && (dims.w > 128 || dims.h > 128));
  const imageStyle =
    isInteger
      ? isWide || dims === null
        ? { imageRendering: 'pixelated' as const }
        : {
            imageRendering: 'pixelated' as const,
            width: dims.w,
            height: dims.h,
            maxWidth: 'none',
            maxHeight: 'none',
          }
      : undefined;

  if (errored) {
    return null;
  }

  return (
    <div className={styles.imagePreview}>
      <button
        type="button"
        className={isWide ? styles.screenshotBtn : styles.iconPreviewBtn}
        data-preview-size={isWide ? 'wide' : 'icon'}
        onClick={() => onOpenLightbox(url, path)}
        title="Open full-size image"
        aria-label={`Open image ${path}`}
      >
        <img
          crossOrigin={useAnonymousCors ? 'anonymous' : undefined}
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          className={isWide ? styles.screenshotImg : styles.iconImg}
          style={imageStyle}
          data-scaling={imageScaling}
          onLoad={(e) => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setDimsState({ url, w: img.naturalWidth, h: img.naturalHeight });
            }
          }}
          onError={() => {
            if (useAnonymousCors) {
              setPlainCorsUrl(url);
              return;
            }
            setErroredUrl(url);
          }}
        />
      </button>
      <div className={styles.imageMeta}>
        {dims && (
          <span className={styles.imageDims}>
            {dims.w} × {dims.h}
          </span>
        )}
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.imageLink}
        >
          Open asset
          <ExternalLinkIcon size={12} />
        </a>
      </div>
    </div>
  );
}

export interface JsonTreeSession {
  childLimits: Map<string, number>;
  measurements: RowMeasurements;
  searchMode: 'filter' | 'find';
  activeMatchIndex: number;
  jumpedPath: string | null;
}

export function createJsonTreeSession(): JsonTreeSession {
  return {
    childLimits: new Map(),
    measurements: { width: 0, heights: new Map() },
    searchMode: 'filter',
    activeMatchIndex: 0,
    jumpedPath: null,
  };
}

function createPathSignal<T>(read: (path: string) => T) {
  const listeners = new Map<string, Set<() => void>>();
  return {
    read,
    subscribe(path: string, listener: () => void) {
      let bucket = listeners.get(path);
      if (!bucket) listeners.set(path, bucket = new Set());
      bucket.add(listener);
      return () => {
        bucket.delete(listener);
        if (bucket.size === 0) listeners.delete(path);
      };
    },
    emit(path: string) {
      listeners.get(path)?.forEach((listener) => listener());
    },
  };
}

function usePathValue<T>(signal: ReturnType<typeof createPathSignal<T>>, path: string | null): T | undefined {
  const subscribe = useCallback(
    (listener: () => void) => path === null ? () => {} : signal.subscribe(path, listener),
    [path, signal],
  );
  const read = () => path === null ? undefined : signal.read(path);
  return useSyncExternalStore(subscribe, read, read);
}

function createTreeStore(initial: Record<string, boolean>, limits: Map<string, number>) {
  let expanded = initial;
  let revision = 0;
  let reveal: ReadonlyMap<string, string> = new Map();
  let active: string | null = null;
  const changed = new Set<() => void>();
  const expansion = createPathSignal((path) => expanded[path]);
  const chunks = createPathSignal((path) => limits.get(path));
  const revealedChild = createPathSignal((path) => reveal.get(path));
  const activeRow = createPathSignal((path) => path === active);
  const emitChange = () => {
    revision += 1;
    changed.forEach((listener) => listener());
  };
  return {
    expansion, chunks, revealedChild, activeRow,
    subscribe(listener: () => void) {
      changed.add(listener);
      return () => { changed.delete(listener); };
    },
    revision: () => revision,
    set(path: string, open: boolean) {
      expanded = { ...expanded, [path]: open };
      expansion.emit(path);
      emitChange();
      return expanded;
    },
    open(paths: readonly string[]) {
      expanded = { ...expanded, ...Object.fromEntries(paths.map((path) => [path, true])) };
      paths.forEach(expansion.emit);
      emitChange();
      return expanded;
    },
    reset() {
      const paths = Object.keys(expanded);
      expanded = {};
      paths.forEach(expansion.emit);
      emitChange();
      return expanded;
    },
    setChunk(path: string, limit: number) {
      limits.set(path, limit);
      chunks.emit(path);
      emitChange();
    },
    setReveal(next: ReadonlyMap<string, string>) {
      const previous = reveal;
      reveal = next;
      for (const [path, child] of previous) {
        if (child !== next.get(path)) revealedChild.emit(path);
      }
      for (const path of next.keys()) {
        if (!previous.has(path)) revealedChild.emit(path);
      }
    },
    setActive(path: string | null) {
      if (path === active) return;
      const previous = active;
      active = path;
      if (previous !== null) activeRow.emit(previous);
      if (active !== null) activeRow.emit(active);
    },
  };
}

interface NodeAddress {
  nodeKey: string;
  parentKey?: string;
  path: string;
  value: unknown;
  depth: number;
  ancestorMatched?: boolean;
  isArrayItem?: boolean;
  isContextSibling?: boolean;
}

interface TreeLayoutConfig {
  filterLower: string;
  searchMode: 'filter' | 'find';
  expandMode: JsonExpandMode;
  filterCache: FilterCache;
  filterExpansion: ReadonlyMap<string, boolean>;
  /** Find opens whatever hides its match; after a jump the reader may close it again. */
  revealIsForced: boolean;
  diffMode: boolean;
  fullMode: boolean;
  diffNodes: ReadonlyMap<string, JsonNodeDiff> | null;
  revealedContextPaths: ReadonlySet<string>;
  restoredPaths: ReadonlyMap<string, Set<string>>;
  resolvedRefs: Record<string, ResolvedHashSummary>;
  table: string | undefined;
}

interface TreeRowActions {
  store: ReturnType<typeof createTreeStore>;
  onTogglePath: (path: string, nextOpen: boolean) => void;
  onToggleContextPath: (path: string) => void;
  selectedActionPath: string | null;
  onRowClick: (path: string, event: MouseEvent<HTMLDivElement>) => void;
  onDismissRowActions: () => void;
  onNavigateRef: (ref: DefinitionRef, inNewTab?: boolean) => void;
  onCopy: (text: string, label: string) => void;
  onOpenLightbox: (url: string, path: string) => void;
  imageScaling: ImageScalingMode;
  onViewInFind: (path: string) => void;
}

interface NodeProps extends NodeAddress {
  config: TreeLayoutConfig;
  actions: TreeRowActions;
  flat?: boolean;
}

type JsonTreeRenderSegment =
  | {
      type: 'child';
      entry: readonly [string, unknown];
      isContextSibling: boolean;
    }
  | {
      type: 'omitted';
      hiddenCount: number;
      jumpPath: string;
    }
  | {
      type: 'context';
      hiddenCount: number;
      path: string;
      isArray: boolean;
      expanded: boolean;
    };

function UnchangedContextControl({
  hiddenCount,
  isArray,
  expanded,
  onClick,
}: {
  hiddenCount: number;
  isArray: boolean;
  expanded: boolean;
  onClick: () => void;
}): ReactNode {
  const unit = isArray ? 'item' : 'field';
  return (
    <div className={styles.unchangedContextControl}>
      <button
        type="button"
        className={styles.unchangedContextButton}
        aria-expanded={expanded}
        onClick={onClick}
      >
        ⋯ {expanded ? 'Hide' : 'Show'} {hiddenCount.toLocaleString()} unchanged{' '}
        {unit}
        {hiddenCount === 1 ? '' : 's'}
      </button>
    </div>
  );
}

function FilterContextLimit({
  hiddenCount,
  isArray,
  jumpPath,
  onViewInFind,
}: {
  hiddenCount: number;
  isArray: boolean;
  jumpPath: string;
  onViewInFind: (path: string) => void;
}): ReactNode {
  const unit = isArray ? 'item' : 'field';
  return (
    <div className={styles.filterContextLimit} role="note">
      <span>
        … {hiddenCount} more {unit}
        {hiddenCount === 1 ? '' : 's'} hidden
      </span>
      <button
        type="button"
        className={styles.filterContextFind}
        onClick={() => onViewInFind(jumpPath)}
        title="Switch to Find mode at this match"
      >
        View in Find
      </button>
    </div>
  );
}

function PreviousScalarValue({
  nodeKey,
  parentKey,
  value,
  resolvedRefs,
  table,
  onNavigateRef,
}: {
  nodeKey: string;
  parentKey?: string;
  value: unknown;
  resolvedRefs: Record<string, ResolvedHashSummary>;
  table: string | undefined;
  onNavigateRef: (ref: DefinitionRef, inNewTab?: boolean) => void;
}): ReactNode {
  const valueClass =
    typeof value === 'string' || isTreeContainer(value)
      ? styles.valString
      : typeof value === 'number'
        ? styles.valNumber
        : typeof value === 'boolean'
          ? styles.valBoolean
          : styles.valNull;
  const valueText =
    typeof value === 'string'
      ? `"${JSON.stringify(value).slice(1, -1)}"`
      : isTreeContainer(value)
        ? JSON.stringify(value, null, 2)
        : String(value ?? 'null');
  const resolvedRef =
    typeof value === 'number'
      ? resolveHashForNode(nodeKey, parentKey, value, resolvedRefs)
      : null;
  const enumInfo =
    typeof value === 'number' ? annotateEnumField(nodeKey, value, parentKey, table) : null;
  const ref: DefinitionRef | null = resolvedRef
    ? {
        table: resolvedRef.table,
        hash: resolvedRef.hash,
        label: resolvedRef.name?.trim() || undefined,
        icon: resolvedRef.icon,
      }
    : null;

  return (
    <>
      <span className={styles.diffOldValue}>
        <del className={valueClass}>{valueText}</del>
        {resolvedRef && ref ? (
          <button
            type="button"
            className={`${styles.annotation} ${styles.annotationRef} ${styles.refBadge}`}
            onClick={(event) => onNavigateRef(ref, event.ctrlKey || event.metaKey)}
            onMouseDown={preventMiddleClickAutoScroll}
            onAuxClick={(event) =>
              activateOnMiddleClick(event, () => onNavigateRef(ref, true))
            }
            title={`Click to inspect ${resolvedRefDisplayName(
              resolvedRef.table,
              resolvedRef.name,
              resolvedRef.hash,
            )} (${resolvedRef.table}:${resolvedRef.hash})${resolvedRef.subtitle ? ` — ${resolvedRef.subtitle}` : ''}`}
            aria-label={`Open ${resolvedRefDisplayName(
              resolvedRef.table,
              resolvedRef.name,
              resolvedRef.hash,
            )}`}
          >
            {resolvedRef.icon ? (
              <BungieIcon
                icon={resolvedRef.icon}
                size={16}
                className={styles.refIcon}
              />
            ) : null}
            <span className={styles.refTable}>{getShortTableName(resolvedRef.table)}</span>
            {resolvedRef.name?.trim() ? (
              <span className={styles.refName}>&quot;{resolvedRef.name}&quot;</span>
            ) : (
              <span className={styles.refName}>#{resolvedRef.hash}</span>
            )}
          </button>
        ) : enumInfo ? (
          <span className={`${styles.annotation} ${styles.annotationEnum}`}>
            <span className={styles.enumType}>{enumInfo.enumName}</span>
            <span className={styles.enumDot}>{enumInfo.isBitmask ? ': ' : '.'}</span>
            <span className={styles.enumLabel}>{enumInfo.label}</span>
          </span>
        ) : null}
      </span>
      <span className={styles.diffArrow} aria-hidden="true">
        <ArrowRightIcon size={13} />
      </span>
    </>
  );
}

function readContainerLayout(
  { nodeKey, parentKey, path, value, depth, ancestorMatched, isContextSibling }: NodeAddress,
  { filterLower, searchMode, expandMode, filterCache, filterExpansion, revealIsForced, diffMode, fullMode,
    diffNodes, revealedContextPaths, restoredPaths, resolvedRefs, table }: TreeLayoutConfig,
  manualOpen: boolean | undefined,
  savedChildLimit: number | undefined,
  revealChild: string | undefined,
  collectChildren: boolean,
) {
  if (!isTreeContainer(value)) return null;
  const filterActive = searchMode === 'filter' && filterLower.length > 0;
  const selfMatches = filterActive &&
    matchesNodeSelf(nodeKey, parentKey, value, filterLower, resolvedRefs, table);
  const preserveSubtree = filterActive && (ancestorMatched || selfMatches);
  const diffNode = diffMode ? diffNodes?.get(path) : undefined;
  const diffHasChanges = diffNode?.hasChanges ?? false;
  const defaultExpanded =
    !isContextSibling &&
    depth === 0 &&
    (nodeKey === 'displayProperties' || nodeKey === 'inventory' || nodeKey === 'equippingBlock');

  const isArray = Array.isArray(value);
  const hasDescendantMatch = filterActive &&
    matchesDescendant(nodeKey, value, filterLower, filterCache, resolvedRefs, table);
  const autoExpanded = filterActive && (selfMatches || hasDescendantMatch);
  const savedExpanded = manualOpen ?? (expandMode === 'expand' ||
    (expandMode === 'default' && ((diffMode && diffHasChanges && !isContextSibling) || defaultExpanded)));
  const filterOverride = filterActive ? filterExpansion.get(path) : undefined;
  const isRevealed = revealChild !== undefined && (revealIsForced || manualOpen !== false);
  const isExpanded = isRevealed || (filterOverride ?? (autoExpanded || savedExpanded));
  const hidesMatches = filterOverride === false && !isExpanded && (hasDescendantMatch || selfMatches);

  const arrayValue = isArray ? value : null;
  const objectValue = isArray ? null : value;
  const objectKeys = objectValue ? Object.keys(objectValue) : null;
  const count = arrayValue
    ? arrayValue.length
    : objectKeys?.length ?? 0;
  const childLimit = savedChildLimit ?? restoredChildLimit(path, count, objectKeys, restoredPaths);
  const readChild = (index: number): readonly [string, unknown] => {
    const childKey = arrayValue ? String(index) : objectKeys?.[index] ?? '';
    return [
      childKey,
      arrayValue ? arrayValue[index] : objectValue?.[childKey],
    ];
  };
  const chunkChildren =
    isExpanded &&
    count > CHILDREN_CHUNK_SIZE &&
    !filterActive &&
    expandMode !== 'expand';
  let renderSegments: JsonTreeRenderSegment[] | null = null;
  let remainingChildren = 0;
  let unchangedChildCount = 0;
  const showContextSiblings = fullMode || revealedContextPaths.has(path);
  if (isExpanded && collectChildren) {
    renderSegments = [];
    if (filterActive && !preserveSubtree) {
      const candidates: FilterChildCandidate<readonly [string, unknown]>[] = [];
      for (let index = 0; index < count; index += 1) {
        const entry = readChild(index);
        const childPath = treeChildPath(path, entry[0], isArray);
        if (diffMode && !diffNodes?.get(childPath)?.hasChanges) continue;
        const isDirectMatch = matchesNodeSelf(
          entry[0],
          nodeKey,
          entry[1],
          filterLower,
          resolvedRefs,
          table,
        );
        const isAncestorPath =
          !isDirectMatch &&
          matchesFilter(
            entry[0],
            entry[1],
            filterLower,
            filterCache,
            nodeKey,
            resolvedRefs,
            table,
          );
        candidates.push({
          key: entry[0],
          path: childPath,
          value: entry,
          isDirectMatch,
          isAncestorPath,
        });
      }
      renderSegments = selectFilteredChildren(
        candidates,
        candidates.length,
        false,
      ).map((segment) =>
        segment.type === 'omitted'
          ? segment
          : {
              type: 'child' as const,
              entry: segment.entry.value,
              isContextSibling: segment.isContextSibling,
            },
      );
    } else if (diffMode) {
      let changedCount = 0;
      let renderedChangedCount = 0;
      for (let index = 0; index < count; index += 1) {
        const entry = readChild(index);
        const childPath = treeChildPath(path, entry[0], isArray);
        if (diffNodes?.get(childPath)?.hasChanges) {
          if (
            changedCount < childLimit ||
            expandMode === 'expand' || childPath === revealChild
          ) {
            renderSegments.push({
              type: 'child',
              entry,
              isContextSibling: false,
            });
            renderedChangedCount += 1;
          }
          changedCount += 1;
        } else {
          unchangedChildCount += 1;
          if (showContextSiblings || childPath === revealChild) {
            renderSegments.push({
              type: 'child',
              entry,
              isContextSibling: true,
            });
          }
        }
      }
      remainingChildren = Math.max(0, changedCount - renderedChangedCount);
      if (
        !fullMode &&
        !filterActive &&
        diffHasChanges &&
        unchangedChildCount > 0
      ) {
        renderSegments.push({
          type: 'context',
          hiddenCount: unchangedChildCount,
          path,
          isArray,
          expanded: revealedContextPaths.has(path),
        });
      }
    } else if (chunkChildren) {
      for (let index = 0; index < Math.min(childLimit, count); index += 1) {
        renderSegments.push({ type: 'child', entry: readChild(index), isContextSibling: false });
      }
      if (revealChild !== undefined) {
        const suffix = revealChild.slice(path.length + 1);
        const index = isArray ? Number(suffix.slice(0, -1)) : objectKeys?.indexOf(suffix) ?? -1;
        if (index >= childLimit && index < count) {
          renderSegments.push({ type: 'child', entry: readChild(index), isContextSibling: false });
        }
      }
      remainingChildren = count - renderSegments.length;
    } else {
      for (let index = 0; index < count; index += 1) {
        renderSegments.push({
          type: 'child',
          entry: readChild(index),
          isContextSibling: false,
        });
      }
    }
  }

  return { count, childLimit, isExpanded, isArray, preserveSubtree, chunkChildren, renderSegments, remainingChildren, hidesMatches };
}

function formatCopyValue(value: unknown): string {
  return isTreeContainer(value) ? JSON.stringify(value, null, 2) : String(value ?? 'null');
}

const JsonNode = memo(function JsonNode(props: NodeProps): ReactNode {
  const {
    nodeKey, parentKey, path, value, depth, isArrayItem = false,
    isContextSibling = false, config, actions, flat = false,
  } = props;
  const { filterLower, diffMode, diffNodes, resolvedRefs, table } = config;
  const {
    store, onTogglePath, onToggleContextPath, selectedActionPath, onRowClick,
    onDismissRowActions, onNavigateRef, onCopy, onOpenLightbox, imageScaling, onViewInFind,
  } = actions;
  const containerPath = isTreeContainer(value) ? path : null;
  const manualOpen = usePathValue(store.expansion, containerPath);
  const savedChildLimit = usePathValue(store.chunks, containerPath);
  const revealChild = usePathValue(store.revealedChild, containerPath);
  const isActiveMatch = usePathValue(store.activeRow, path);
  const selfKeyMatches = filterLower.length > 0 && nodeKey.toLowerCase().includes(filterLower);
  const diffNode = diffMode ? diffNodes?.get(path) : undefined;
  const diffKind = diffNode?.kind;
  const container = containerPath === null ? null :
    readContainerLayout(props, config, manualOpen, savedChildLimit, revealChild, !flat);

  if (container) {
    const { count, childLimit, isExpanded, isArray, preserveSubtree, chunkChildren, renderSegments, remainingChildren, hidesMatches } = container;
    const swatch = !isArray ? asColorSwatch(value) : null;
    const objectKeyRef = isArray || isArrayItem
      ? null
      : resolveObjectKeyRef(nodeKey, parentKey, resolvedRefs);
    const objectKeyNumber = Number(nodeKey);
    const lazyObjectKeyTable =
      !objectKeyRef &&
      !isArrayItem &&
      /^\d+$/.test(nodeKey) &&
      Number.isSafeInteger(objectKeyNumber) &&
      objectKeyNumber > 0
        ? getTargetTablesForObjectKey(parentKey)[0]
        : undefined;
    const lazyObjectKeyHash =
      lazyObjectKeyTable !== undefined ? toUnsignedHash(Number(nodeKey)) : null;
    const objectRefTarget: DefinitionRef | null = objectKeyRef
      ? {
          table: objectKeyRef.table,
          hash: objectKeyRef.hash,
          label: objectKeyRef.name?.trim() || undefined,
          icon: objectKeyRef.icon,
        }
      : lazyObjectKeyTable !== undefined && lazyObjectKeyHash !== null
        ? { table: lazyObjectKeyTable, hash: lazyObjectKeyHash }
        : null;
    const peek =
      !isExpanded && count > 0
        ? getCollapsedPeek(value as Record<string, unknown>, isArray)
        : null;
    const summary = isArray ? `[${count}]` : `{${count}}`;
    const rowClassNames = [
      styles.row,
      isContextSibling ? styles.contextSibling : '',
      isActiveMatch ? styles.rowActiveMatch : '',
      diffKind === 'added' ? styles.diffAddedRow : '',
      diffKind === 'removed' ? styles.diffRemovedRow : '',
      diffKind === 'changed' ? styles.diffChangedRow : '',
      selectedActionPath === path ? styles.rowMobileSelected : '',
    ]
      .filter(Boolean)
      .join(' ');

    const handleObjectRefClick = (event: MouseEvent<HTMLButtonElement>): void => {
      if (!objectRefTarget) return;
      onNavigateRef(objectRefTarget, event.ctrlKey || event.metaKey);
    };

    const handleObjectRefAuxClick = (event: MouseEvent<HTMLButtonElement>): void => {
      activateOnMiddleClick(event, () => {
        if (objectRefTarget) {
          onNavigateRef(objectRefTarget, true);
        }
      });
    };

    return (
      <div className={styles.node}>
        <div
          className={rowClassNames}
          data-json-path={isActiveMatch ? path : undefined}
          data-json-row-path={path}
          onClick={(event) => onRowClick(path, event)}
        >
          <button
            type="button"
            className={styles.toggleBtn}
            onClick={() => onTogglePath(path, !isExpanded)}
            aria-expanded={isExpanded}
            disabled={count === 0}
          >
            {count > 0 ? (
              isExpanded ? (
                <ChevronDownIcon size={13} />
              ) : (
                <ChevronRightIcon size={13} />
              )
            ) : (
              <span className={styles.emptyToggle} />
            )}
            <span className={isArrayItem ? styles.arrayIndex : styles.key}>
              {highlightText(nodeKey, filterLower, isActiveMatch && selfKeyMatches)}
            </span>
            <span className={styles.colon}>:</span>
          </button>
          <span className={styles.containerMeta}>{summary}</span>
          {hidesMatches && <span className={styles.hiddenMatches}>Matches hidden</span>}
          {diffKind && diffKind !== 'same' && (
            <span
              className={`${styles.diffStatus} ${
                diffKind === 'added'
                  ? styles.diffStatusAdded
                  : diffKind === 'removed'
                    ? styles.diffStatusRemoved
                    : styles.diffStatusChanged
              }`}
              aria-label={
                diffKind === 'added'
                  ? 'Added'
                  : diffKind === 'removed'
                    ? 'Removed'
                    : 'Changed'
              }
            >
              {diffKind === 'added' ? '+' : diffKind === 'removed' ? '−' : '~'}
            </span>
          )}
          {(objectKeyRef || (lazyObjectKeyTable && lazyObjectKeyHash !== null)) && (
            <span className={styles.refLinkGroup}>
              <button
                type="button"
                className={`${styles.annotation} ${
                  objectKeyRef ? styles.annotationRef : styles.annotationLazy
                } ${styles.refBadge}`}
                onClick={handleObjectRefClick}
                onMouseDown={preventMiddleClickAutoScroll}
                onAuxClick={handleObjectRefAuxClick}
                title={
                  objectKeyRef
                    ? `Click to inspect ${resolvedRefDisplayName(
                        objectKeyRef.table,
                        objectKeyRef.name,
                        objectKeyRef.hash,
                      )} · Ctrl+Click or middle-click for new tab (${objectKeyRef.table}:${objectKeyRef.hash}${objectKeyRef.subtitle ? ` — ${objectKeyRef.subtitle}` : ''})`
                    : `Table not loaded yet — click to load ${lazyObjectKeyTable} and open ${lazyObjectKeyHash}`
                }
                aria-label={
                  objectKeyRef
                    ? `Open ${resolvedRefDisplayName(
                        objectKeyRef.table,
                        objectKeyRef.name,
                        objectKeyRef.hash,
                      )}`
                    : `Open ${getShortTableName(lazyObjectKeyTable!)} ${lazyObjectKeyHash}`
                }
              >
                {objectKeyRef?.icon ? (
                  <BungieIcon
                    icon={objectKeyRef.icon}
                    size={16}
                    className={styles.refIcon}
                  />
                ) : null}
                {objectKeyRef ? (
                  <>
                    <span className={styles.refTable}>
                      {highlightText(
                        getShortTableName(objectKeyRef.table),
                        filterLower,
                        isActiveMatch,
                      )}
                    </span>
                    {objectKeyRef.name?.trim() ? (
                      <span className={styles.refName}>
                        &quot;{highlightText(objectKeyRef.name, filterLower, isActiveMatch)}&quot;
                      </span>
                    ) : (
                      <span className={styles.refName}>
                        {highlightText(`#${objectKeyRef.hash}`, filterLower, isActiveMatch)}
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span className={styles.lazyLabel}>
                      Open{' '}
                      {highlightText(
                        getShortTableName(lazyObjectKeyTable!),
                        filterLower,
                        isActiveMatch,
                      )}
                    </span>
                    <span className={styles.lazyHash}>
                      {highlightText(
                        String(lazyObjectKeyHash),
                        filterLower,
                        isActiveMatch,
                      )}
                    </span>
                  </>
                )}
              </button>
              <button
                type="button"
                className={styles.refOpenBtn}
                onClick={() => {
                  if (objectRefTarget) {
                    onNavigateRef(objectRefTarget, true);
                  }
                }}
                onMouseDown={preventMiddleClickAutoScroll}
                onAuxClick={(event) => {
                  activateOnMiddleClick(event, () => {
                    if (objectRefTarget) {
                      onNavigateRef(objectRefTarget, true);
                    }
                  });
                }}
                title={`Open ${
                  objectKeyRef
                    ? resolvedRefDisplayName(
                        objectKeyRef.table,
                        objectKeyRef.name,
                        objectKeyRef.hash,
                      )
                    : `${getShortTableName(lazyObjectKeyTable!)} ${lazyObjectKeyHash}`
                } in a new tab`}
                aria-label={`Open ${
                  objectKeyRef
                    ? resolvedRefDisplayName(
                        objectKeyRef.table,
                        objectKeyRef.name,
                        objectKeyRef.hash,
                      )
                    : `${getShortTableName(lazyObjectKeyTable!)} ${lazyObjectKeyHash}`
                } in a new tab`}
              >
                <ExternalLinkIcon size={11} />
              </button>
            </span>
          )}
          {peek && <span className={styles.peek}>{peek}</span>}
          {swatch && (
            <Suspense fallback={null}>
              <LazyColorSwatchWidget
                r={swatch.r}
                g={swatch.g}
                b={swatch.b}
                a={swatch.a}
                onCopy={onCopy}
              />
            </Suspense>
          )}
          <div className={styles.rowActions}>
            <button
              type="button"
              className={styles.microAction}
              onClick={() => onCopy(path, 'Copied JSON path')}
              title={`Copy path: ${path}`}
            >
              Path
            </button>
            <button
              type="button"
              className={styles.microAction}
              onClick={() => onCopy(formatCopyValue(value), `Copied ${nodeKey}`)}
              title={`Copy ${nodeKey} JSON`}
            >
              <CopyIcon size={12} />
            </button>
          </div>
        </div>

        {selectedActionPath === path && (
          <div className={styles.rowActionBar} data-row-actions-for={path}>
            <button
              type="button"
              className={styles.rowActionButton}
              onClick={() => onCopy(path, 'Copied JSON path')}
            >
              Copy path
            </button>
            <button
              type="button"
              className={styles.rowActionButton}
              onClick={() => onCopy(formatCopyValue(value), `Copied ${nodeKey}`)}
            >
              Copy value
            </button>
            <button
              type="button"
              className={styles.rowActionDismiss}
              onClick={onDismissRowActions}
              aria-label="Dismiss row actions"
              title="Dismiss"
            >
              <CloseIcon size={14} />
            </button>
          </div>
        )}

        {isExpanded && renderSegments !== null && renderSegments.length > 0 && (
          <div className={styles.children}>
            {renderSegments.map((segment, segmentIndex) => {
              if (segment.type === 'omitted') {
                return (
                  <FilterContextLimit
                    key={`omitted:${segment.jumpPath}:${segmentIndex}`}
                    hiddenCount={segment.hiddenCount}
                    isArray={isArray}
                    jumpPath={segment.jumpPath}
                    onViewInFind={onViewInFind}
                  />
                );
              }
              if (segment.type === 'context') {
                return (
                  <UnchangedContextControl
                    key={`context:${segment.path}`}
                    hiddenCount={segment.hiddenCount}
                    isArray={segment.isArray}
                    expanded={segment.expanded}
                    onClick={() => onToggleContextPath(segment.path)}
                  />
                );
              }
              const [childKey, childValue] = segment.entry;
              const childPath = treeChildPath(path, childKey, isArray);
              return (
                <JsonNode
                  key={childKey}
                  nodeKey={childKey}
                  parentKey={nodeKey}
                  path={childPath}
                  value={childValue}
                  depth={depth + 1}
                  ancestorMatched={preserveSubtree || segment.isContextSibling}
                  config={config}
                  actions={actions}
                  isArrayItem={isArray}
                  isContextSibling={segment.isContextSibling}
                />
              );
            })}
            {chunkChildren && remainingChildren > 0 && (
              <MoreChildren
                nodeKey={nodeKey}
                remaining={remainingChildren}
                onMore={() => store.setChunk(path, Math.min(count, childLimit + CHILDREN_CHUNK_SIZE))}
                onAll={() => store.setChunk(path, count)}
              />
            )}
          </div>
        )}
      </div>
    );
  }

  const enumInfo =
    typeof value === 'number' ? annotateEnumField(nodeKey, value, parentKey, table) : null;
  const resolvedRef =
    typeof value === 'number'
      ? resolveHashForNode(nodeKey, parentKey, value, resolvedRefs)
      : null;
  const resolvedRefTarget: DefinitionRef | null = resolvedRef
    ? {
        table: resolvedRef.table,
        hash: resolvedRef.hash,
         label: resolvedRef.name?.trim() || undefined,
        icon: resolvedRef.icon,
      }
    : null;
  const lazyTargetTable =
    !resolvedRef && typeof value === 'number' && Number.isInteger(value) && value > 0
      ? getTargetTablesForField(nodeKey, parentKey)[0]
      : undefined;
  const lazyHash =
    lazyTargetTable !== undefined && typeof value === 'number' ? toUnsignedHash(value) : null;
  const lazyRefTarget: DefinitionRef | null =
    lazyTargetTable !== undefined && lazyHash !== null
      ? { table: lazyTargetTable, hash: lazyHash }
      : null;
  const isImage = isBungieImagePath(value);
  const escapedString =
    typeof value === 'string' ? JSON.stringify(value).slice(1, -1) : null;

  const handleRefClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (!resolvedRefTarget) return;
    onNavigateRef(resolvedRefTarget, event.ctrlKey || event.metaKey);
  };

  const handleRefAuxClick = (event: MouseEvent<HTMLButtonElement>): void => {
    activateOnMiddleClick(event, () => {
      if (resolvedRefTarget) {
        onNavigateRef(resolvedRefTarget, true);
      }
    });
  };

  const handleLazyRefClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (!lazyRefTarget) return;
    onNavigateRef(lazyRefTarget, event.ctrlKey || event.metaKey);
  };

  const handleLazyRefAuxClick = (event: MouseEvent<HTMLButtonElement>): void => {
    activateOnMiddleClick(event, () => {
      if (lazyRefTarget) {
        onNavigateRef(lazyRefTarget, true);
      }
    });
  };

  return (
    <div className={styles.node}>
      <div
        className={[
          styles.row,
          isContextSibling ? styles.contextSibling : '',
          isActiveMatch ? styles.rowActiveMatch : '',
          diffKind === 'added' ? styles.diffAddedRow : '',
          diffKind === 'removed' ? styles.diffRemovedRow : '',
          diffKind === 'changed' ? styles.diffChangedRow : '',
          selectedActionPath === path ? styles.rowMobileSelected : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-json-path={isActiveMatch ? path : undefined}
        data-json-row-path={path}
        onClick={(event) => onRowClick(path, event)}
      >
        <span className={styles.leafSpacer} />
        <span className={styles.keyPair}>
          <span className={isArrayItem ? styles.arrayIndex : styles.key}>
            {highlightText(nodeKey, filterLower, isActiveMatch && selfKeyMatches)}
          </span>
          <span className={styles.colon}>:</span>
        </span>
        {diffKind && diffKind !== 'same' && (
          <span
            className={`${styles.diffStatus} ${
              diffKind === 'added'
                ? styles.diffStatusAdded
                : diffKind === 'removed'
                  ? styles.diffStatusRemoved
                  : styles.diffStatusChanged
            }`}
            aria-label={
              diffKind === 'added'
                ? 'Added'
                : diffKind === 'removed'
                  ? 'Removed'
                  : 'Changed'
            }
          >
            {diffKind === 'added' ? '+' : diffKind === 'removed' ? '−' : '~'}
          </span>
        )}

        {diffKind === 'changed' && !isTreeContainer(diffNode?.oldValue) && (
          <PreviousScalarValue
            nodeKey={nodeKey}
            parentKey={parentKey}
            value={diffNode?.oldValue}
            resolvedRefs={resolvedRefs}
            table={table}
            onNavigateRef={onNavigateRef}
          />
        )}

        {typeof value === 'string' && (
          <span className={styles.valString}>
            {diffKind === 'changed' ? (
              <ins className={styles.diffNewValue}>
                &quot;{highlightText(escapedString ?? value, filterLower, isActiveMatch)}&quot;
              </ins>
            ) : (
              <>
                &quot;{highlightText(escapedString ?? value, filterLower, isActiveMatch)}&quot;
              </>
            )}
          </span>
        )}
        {typeof value === 'number' && (
          <span className={styles.valNumber}>
            {diffKind === 'changed' ? (
              <ins className={styles.diffNewValue}>
                {highlightText(String(value), filterLower, isActiveMatch)}
              </ins>
            ) : (
              highlightText(String(value), filterLower, isActiveMatch)
            )}
          </span>
        )}
        {typeof value === 'boolean' && (
          <span className={styles.valBoolean}>
            {diffKind === 'changed' ? (
              <ins className={styles.diffNewValue}>
                {highlightText(String(value), filterLower, isActiveMatch)}
              </ins>
            ) : (
              highlightText(String(value), filterLower, isActiveMatch)
            )}
          </span>
        )}
        {(value === null || value === undefined) && (
          <span className={styles.valNull}>
            {diffKind === 'changed' ? (
              <ins className={styles.diffNewValue}>
                {highlightText('null', filterLower, isActiveMatch)}
              </ins>
            ) : (
              highlightText('null', filterLower, isActiveMatch)
            )}
          </span>
        )}

        {resolvedRef && (
          <span className={styles.refLinkGroup}>
            <button
              type="button"
              className={`${styles.annotation} ${styles.annotationRef} ${styles.refBadge}`}
              onClick={handleRefClick}
              onMouseDown={preventMiddleClickAutoScroll}
              onAuxClick={handleRefAuxClick}
              title={`Click to inspect ${resolvedRefDisplayName(
                resolvedRef.table,
                resolvedRef.name,
                resolvedRef.hash,
              )} · Ctrl+Click or middle-click for new tab (${resolvedRef.table}:${resolvedRef.hash}${resolvedRef.subtitle ? ` — ${resolvedRef.subtitle}` : ''})`}
              aria-label={`Open ${resolvedRefDisplayName(
                resolvedRef.table,
                resolvedRef.name,
                resolvedRef.hash,
              )}`}
            >
              {resolvedRef.icon ? (
                <BungieIcon
                  icon={resolvedRef.icon}
                  size={16}
                  className={styles.refIcon}
                />
              ) : null}
              <span className={styles.refTable}>
                {highlightText(
                  getShortTableName(resolvedRef.table),
                  filterLower,
                  isActiveMatch,
                )}
              </span>
              {resolvedRef.name?.trim() ? (
                <span className={styles.refName}>
                  &quot;{highlightText(resolvedRef.name, filterLower, isActiveMatch)}&quot;
                </span>
              ) : (
                <span className={styles.refName}>
                  {highlightText(`#${resolvedRef.hash}`, filterLower, isActiveMatch)}
                </span>
              )}
            </button>
            <button
              type="button"
              className={styles.refOpenBtn}
              onClick={() => {
                if (resolvedRefTarget) {
                  onNavigateRef(resolvedRefTarget, true);
                }
              }}
              onMouseDown={preventMiddleClickAutoScroll}
              onAuxClick={(event) => {
                activateOnMiddleClick(event, () => {
                  if (resolvedRefTarget) {
                    onNavigateRef(resolvedRefTarget, true);
                  }
                });
              }}
              title={`Open ${resolvedRefDisplayName(
                resolvedRef.table,
                resolvedRef.name,
                resolvedRef.hash,
              )} in a new tab`}
              aria-label={`Open ${resolvedRefDisplayName(
                resolvedRef.table,
                resolvedRef.name,
                resolvedRef.hash,
              )} in a new tab`}
            >
              <ExternalLinkIcon size={11} />
            </button>
          </span>
        )}

        {!resolvedRef && enumInfo && (
          <span className={`${styles.annotation} ${styles.annotationEnum}`}>
            <span className={styles.enumType}>
              {highlightText(enumInfo.enumName, filterLower, isActiveMatch)}
            </span>
            <span className={styles.enumDot}>{enumInfo.isBitmask ? ': ' : '.'}</span>
            <span className={styles.enumLabel}>
              {highlightText(enumInfo.label, filterLower, isActiveMatch)}
            </span>
          </span>
        )}

        {!resolvedRef && !enumInfo && lazyTargetTable && lazyHash !== null && (
          <span className={styles.refLinkGroup}>
            <button
              type="button"
              className={`${styles.annotation} ${styles.annotationLazy} ${styles.refBadge}`}
              onClick={handleLazyRefClick}
              onMouseDown={preventMiddleClickAutoScroll}
              onAuxClick={handleLazyRefAuxClick}
              title={`Table not loaded yet — click to load ${lazyTargetTable} and open ${lazyHash} · Ctrl+Click or middle-click for new tab`}
              aria-label={`Open ${getShortTableName(lazyTargetTable)} ${lazyHash}`}
            >
              <span className={styles.lazyLabel}>
                Open{' '}
                {highlightText(
                  getShortTableName(lazyTargetTable),
                  filterLower,
                  isActiveMatch,
                )}
              </span>
              <span className={styles.lazyHash}>
                {highlightText(String(lazyHash), filterLower, isActiveMatch)}
              </span>
            </button>
            <button
              type="button"
              className={styles.refOpenBtn}
              onClick={() => {
                if (lazyRefTarget) {
                  onNavigateRef(lazyRefTarget, true);
                }
              }}
              onMouseDown={preventMiddleClickAutoScroll}
              onAuxClick={(event) => {
                activateOnMiddleClick(event, () => {
                  if (lazyRefTarget) {
                    onNavigateRef(lazyRefTarget, true);
                  }
                });
              }}
              title={`Open ${getShortTableName(lazyTargetTable)} ${lazyHash} in a new tab`}
              aria-label={`Open ${getShortTableName(lazyTargetTable)} ${lazyHash} in a new tab`}
            >
              <ExternalLinkIcon size={11} />
            </button>
          </span>
        )}

        <div className={styles.rowActions}>
          <button
            type="button"
            className={styles.microAction}
            onClick={() => onCopy(path, 'Copied JSON path')}
            title={`Copy path: ${path}`}
          >
            Path
          </button>
          <button
            type="button"
            className={styles.microAction}
            onClick={() => onCopy(formatCopyValue(value), `Copied ${nodeKey}`)}
            title="Copy value"
          >
            <CopyIcon size={12} />
          </button>
        </div>
      </div>

      {selectedActionPath === path && (
        <div className={styles.rowActionBar} data-row-actions-for={path}>
          <button
            type="button"
            className={styles.rowActionButton}
            onClick={() => onCopy(path, 'Copied JSON path')}
          >
            Copy path
          </button>
          <button
            type="button"
            className={styles.rowActionButton}
            onClick={() => onCopy(formatCopyValue(value), `Copied ${nodeKey}`)}
          >
            Copy value
          </button>
          <button
            type="button"
            className={styles.rowActionDismiss}
            onClick={onDismissRowActions}
            aria-label="Dismiss row actions"
            title="Dismiss"
          >
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {isImage && (
        <InlineImagePreview
          path={value}
          imageScaling={imageScaling}
          onOpenLightbox={onOpenLightbox}
        />
      )}
    </div>
  );
});

function MoreChildren({
  nodeKey, remaining, onMore, onAll,
}: {
  nodeKey: string;
  remaining: number;
  onMore: () => void;
  onAll: () => void;
}): ReactNode {
  return (
    <div role="group" aria-label={`More ${nodeKey} entries`} className={styles.moreChildren}>
      <button type="button" className={styles.toolBtn} onClick={onMore}>
        Show {Math.min(CHILDREN_CHUNK_SIZE, remaining)} more ({remaining.toLocaleString()} remaining)
      </button>
      <button type="button" className={styles.toolBtn} onClick={onAll}>Show all</button>
    </div>
  );
}

type FlatRow =
  | { kind: 'node'; key: string; node: NodeAddress }
  | { kind: 'omitted'; key: string; depth: number; isArray: boolean; count: number; path: string }
  | { kind: 'context'; key: string; depth: number; segment: Extract<JsonTreeRenderSegment, { type: 'context' }> }
  | { kind: 'more'; key: string; depth: number; node: NodeAddress; remaining: number; count: number; limit: number };

const WINDOW_THRESHOLD = 250;

function flattenVisibleRows(
  root: readonly JsonTreeRenderSegment[],
  config: TreeLayoutConfig,
  store: TreeRowActions['store'],
  reveal: ReadonlyMap<string, string>,
): FlatRow[] {
  const rows: FlatRow[] = [];
  const visit = (
    segments: readonly JsonTreeRenderSegment[],
    parent?: NodeAddress,
    isArray = false,
    preserveSubtree = false,
  ): void => {
    const parentPath = parent?.path ?? '';
    const depth = parent ? parent.depth + 1 : 0;
    segments.forEach((segment, index) => {
      if (segment.type === 'omitted') {
        rows.push({ kind: 'omitted', key: `omitted:${parentPath}:${index}:${segment.jumpPath}`,
          depth, isArray, count: segment.hiddenCount, path: segment.jumpPath });
        return;
      }
      if (segment.type === 'context') {
        rows.push({ kind: 'context', key: `context:${parentPath}`, depth, segment });
        return;
      }
      const [nodeKey, value] = segment.entry;
      const path = treeChildPath(parentPath, nodeKey, isArray);
      const node: NodeAddress = {
        nodeKey, parentKey: parent?.nodeKey, path, value, depth,
        ancestorMatched: preserveSubtree || segment.isContextSibling,
        isArrayItem: isArray, isContextSibling: segment.isContextSibling,
      };
      rows.push({ kind: 'node', key: `node:${path}`, node });
      if (!isTreeContainer(value)) return;
      const layout = readContainerLayout(
        node, config, store.expansion.read(path), store.chunks.read(path), reveal.get(path), true,
      );
      if (!layout?.renderSegments?.length) return;
      visit(layout.renderSegments, node, layout.isArray, layout.preserveSubtree);
      if (layout.chunkChildren && layout.remainingChildren > 0) {
        rows.push({ kind: 'more', key: `more:${path}`, depth: depth + 1, node,
          remaining: layout.remainingChildren, count: layout.count, limit: layout.childLimit });
      }
    });
  };
  visit(root);
  return rows;
}

function estimateJsonRow(key: string): number {
  return key.startsWith('node:') ? 24 : 34;
}

function WindowedJsonRows({
  rows, config, actions, measurements, initialScrollTop, scrollPath, onPathScrolled,
}: {
  rows: readonly FlatRow[];
  config: TreeLayoutConfig;
  actions: TreeRowActions;
  measurements: RowMeasurements;
  initialScrollTop?: number;
  scrollPath: string | null;
  onPathScrolled: (path: string) => void;
}): ReactNode {
  const keys = useMemo(() => rows.map((row) => row.key), [rows]);
  const windowed = useWindowedRows(keys, measurements, estimateJsonRow, initialScrollTop);
  const targetIndex = scrollPath === null ? -1 : keys.indexOf(`node:${scrollPath}`);
  const centered = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (targetIndex < 0) {
      centered.current = null;
      return;
    }
    if (centered.current === scrollPath) return;
    centered.current = scrollPath;
    windowed.scrollToRow(targetIndex);
    if (scrollPath !== null) onPathScrolled(scrollPath);
  }, [onPathScrolled, scrollPath, targetIndex, windowed.scrollToRow]);

  return (
    <div ref={windowed.listRef} className={styles.windowedRows}>
      <div aria-hidden="true" style={{ height: windowed.before }} />
      {rows.slice(windowed.start, windowed.end).map((row) => {
        const depth = row.kind === 'node' ? row.node.depth : row.depth;
        const indentation = { '--json-depth': depth } as CSSProperties;
        let content: ReactNode;
        switch (row.kind) {
          case 'node':
            content = <JsonNode {...row.node} config={config} actions={actions} flat />;
            break;
          case 'omitted':
            content = <FilterContextLimit hiddenCount={row.count} isArray={row.isArray}
              jumpPath={row.path} onViewInFind={actions.onViewInFind} />;
            break;
          case 'context':
            content = <UnchangedContextControl {...row.segment}
              onClick={() => actions.onToggleContextPath(row.segment.path)} />;
            break;
          case 'more': {
            const { node, count, limit } = row;
            content = <MoreChildren nodeKey={node.nodeKey} remaining={row.remaining}
              onMore={() => actions.store.setChunk(node.path, Math.min(count, limit + CHILDREN_CHUNK_SIZE))}
              onAll={() => actions.store.setChunk(node.path, count)} />;
            break;
          }
        }
        return (
          <div className={styles.flatRow} key={row.key} data-window-row={row.key}
            ref={windowed.observeRow} style={indentation}>{content}</div>
        );
      })}
      <div aria-hidden="true" style={{ height: windowed.after }} />
    </div>
  );
}

const FILTER_PERSIST_DEBOUNCE_MS = 200;
const COMPACT_TOOLBAR_QUERY = '(max-width: 700px)';

const SEARCH_PLACEHOLDERS = {
  filter: { full: 'Filter keys or values…', compact: 'Filter JSON…' },
  find: { full: 'Find in JSON…', compact: 'Find JSON…' },
} as const;

let compactToolbarQuery: MediaQueryList | null | undefined;

function getCompactToolbarQuery(): MediaQueryList | null {
  if (compactToolbarQuery !== undefined) {
    return compactToolbarQuery;
  }
  compactToolbarQuery =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(COMPACT_TOOLBAR_QUERY)
      : null;
  return compactToolbarQuery;
}

/** Narrow layouts swap in short placeholders so the toolbar input never clips. */
function useCompactToolbar(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      const query = getCompactToolbarQuery();
      if (!query) {
        return () => {};
      }
      query.addEventListener('change', onStoreChange);
      return () => query.removeEventListener('change', onStoreChange);
    },
    () => getCompactToolbarQuery()?.matches ?? false,
    () => false,
  );
}

export const JsonTree = memo(function JsonTree({
  data,
  table,
  diffBefore,
  resolvedRefs,
  onNavigateRef,
  onCopy,
  initialFilter,
  onFilterChange,
  initialExpanded,
  onExpandedChange,
  initialExpandMode,
  onExpandModeChange,
  imageScaling = 'sharp',
  embedded = false,
  hideSearch = false,
  toolbarLeading,
  session,
  jumpToPath,
  initialScrollTop,
  onJumpComplete,
}: JsonTreeProps): ReactNode {
  const [filter, setFilter] = useState(initialFilter ?? '');
  const localSession = useMemo(createJsonTreeSession, []);
  const treeSession = session ?? localSession;
  const [jumpedPath, setJumpedPath] = useState<string | null>(treeSession.jumpedPath);
  const [searchMode, setSearchMode] = useState(treeSession.searchMode);
  const [activeMatchIndex, setActiveMatchIndex] = useState(treeSession.activeMatchIndex);
  useLayoutEffect(() => {
    treeSession.searchMode = searchMode;
    treeSession.activeMatchIndex = activeMatchIndex;
    treeSession.jumpedPath = jumpedPath;
  }, [activeMatchIndex, jumpedPath, searchMode, treeSession]);
  const [fullMode, setFullMode] = useState(initialExpandMode === 'expand');
  const [revealedContextPaths, setRevealedContextPaths] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [selectedActionPath, setSelectedActionPath] = useState<string | null>(null);
  const [expandMode, setExpandMode] = useState<JsonExpandMode>(initialExpandMode ?? 'default');
  const [filterExpansion, setFilterExpansion] = useState<{
    query: string;
    paths: ReadonlyMap<string, boolean>;
  } | null>(null);
  const [toolbarFocused, setToolbarFocused] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; path: string } | null>(null);
  const compactToolbar = useCompactToolbar();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const store = useMemo(() => createTreeStore(initialExpanded ?? {}, treeSession.childLimits), [treeSession]);
  const structureRevision = useSyncExternalStore(store.subscribe, store.revision, store.revision);
  // The keyed tree seeds its chunk limits from the entry's saved paths on mount.
  const [restoredPaths] = useState(() => indexExpandedPaths(initialExpanded));
  const diffTree = useMemo(() => {
    if (diffBefore === undefined) return null;
    const beforeRecord =
      typeof diffBefore === 'object' &&
      diffBefore !== null &&
      !Array.isArray(diffBefore)
        ? (diffBefore as Record<string, unknown>)
        : {};
    return createJsonTreeDiff(beforeRecord, data);
  }, [data, diffBefore]);
  const diffMode = diffTree !== null;
  const viewData = diffMode ? diffTree.data : data;
  const diffNodes = diffMode ? diffTree.nodes : null;

  // Keep parent callbacks in refs so every callback handed to JsonNode stays
  // identity-stable for the lifetime of the tree (crucial for React.memo).
  const onFilterChangeRef = useRef(onFilterChange);
  const onNavigateRefRef = useRef(onNavigateRef);
  const onCopyRef = useRef(onCopy);
  const onExpandedChangeRef = useRef(onExpandedChange);
  const onExpandModeChangeRef = useRef(onExpandModeChange);

  useEffect(() => {
    onFilterChangeRef.current = onFilterChange;
    onNavigateRefRef.current = onNavigateRef;
    onCopyRef.current = onCopy;
    onExpandedChangeRef.current = onExpandedChange;
    onExpandModeChangeRef.current = onExpandModeChange;
  }, [onCopy, onExpandedChange, onExpandModeChange, onFilterChange, onNavigateRef]);

  // Filter persistence into Zustand history is debounced; the input itself
  // updates synchronously so typing never waits on the store cascade.
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFilterPersistRef = useRef<string | null>(null);
  const lastPersistedFilterRef = useRef(initialFilter ?? '');

  const persistPendingFilter = useCallback((): void => {
    const pending = pendingFilterPersistRef.current;
    if (pending === null) {
      return;
    }
    pendingFilterPersistRef.current = null;
    if (pending === lastPersistedFilterRef.current) {
      return;
    }
    lastPersistedFilterRef.current = pending;
    onFilterChangeRef.current?.(pending);
  }, []);

  const clearPersistTimer = useCallback((): void => {
    if (persistTimerRef.current !== null) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
  }, []);

  const flushFilterPersist = useCallback((): void => {
    clearPersistTimer();
    persistPendingFilter();
  }, [clearPersistTimer, persistPendingFilter]);

  // Flush any debounced value when the tree unmounts (tab switch, new hash…).
  useEffect(() => flushFilterPersist, [flushFilterPersist]);

  const scheduleFilterPersist = useCallback(
    (next: string): void => {
      pendingFilterPersistRef.current = next;
      clearPersistTimer();
      persistTimerRef.current = setTimeout(() => {
        persistTimerRef.current = null;
        persistPendingFilter();
      }, FILTER_PERSIST_DEBOUNCE_MS);
    },
    [clearPersistTimer, persistPendingFilter],
  );

  useEffect(() => {
    const incoming = initialFilter ?? '';
    // Our own debounced persistence round-trips through the parent; never let
    // that echo clobber newer text the user is already typing.
    if (incoming === lastPersistedFilterRef.current) {
      return;
    }
    lastPersistedFilterRef.current = incoming;
    pendingFilterPersistRef.current = null;
    clearPersistTimer();
    setFilter(incoming);
    setFilterExpansion(null);
    setActiveMatchIndex(0);
  }, [clearPersistTimer, initialFilter]);

  const handleFilterChange = useCallback(
    (next: string) => {
      setFilter(next);
      setFilterExpansion((current) =>
        current?.query === next.trim().toLowerCase() ? current : null,
      );
      setJumpedPath(null);
      setActiveMatchIndex(0);
      scheduleFilterPersist(next);
    },
    [scheduleFilterPersist],
  );

  const filterLower = filter.trim().toLowerCase();
  const activeFilter = searchMode === 'filter' && !hideSearch && !diffMode ? filterLower : '';
  const handleTogglePath = useCallback(
    (targetPath: string, nextOpen: boolean) => {
      if (activeFilter) {
        setFilterExpansion((current) => {
          const paths = new Map(current?.query === activeFilter ? current.paths : undefined);
          paths.set(targetPath, nextOpen);
          return { query: activeFilter, paths };
        });
        return;
      }
      const next = store.set(targetPath, nextOpen);
      onExpandedChangeRef.current?.(next);
    },
    [activeFilter, store],
  );

  const handleRowClick = useCallback(
    (path: string, event: MouseEvent<HTMLDivElement>): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('button, a, img')) return;
      if (typeof window !== 'undefined' && window.getSelection()?.toString()) return;
      setSelectedActionPath((current) => (current === path ? null : path));
    },
    [],
  );

  const dismissRowActions = useCallback(() => setSelectedActionPath(null), []);

  useEffect(() => {
    if (!selectedActionPath) return;
    const dismissOutside = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-row-actions-for]')) return;
      if (
        !target.closest('[data-json-row-path]') ||
        target.closest('button, a, img')
      ) {
        setSelectedActionPath(null);
      }
    };
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [selectedActionPath]);

  const lastDataRef = useRef({ data, diffBefore });
  useEffect(() => {
    // The initial commit must keep any restored Expand all mode. Only reset
    // the diff context when the actual snapshot identity changes (for example
    // a Lite payload upgrading to its full definition).
    if (
      Object.is(lastDataRef.current.data, data) &&
      Object.is(lastDataRef.current.diffBefore, diffBefore)
    ) {
      return;
    }
    lastDataRef.current = { data, diffBefore };
    setFullMode(false);
    setRevealedContextPaths(new Set());
  }, [data, diffBefore]);

  const resetExpansion = useCallback(
    (mode: JsonExpandMode): void => {
      setJumpedPath(null);
      setFilterExpansion(null);
      const next = store.reset();
      onExpandedChangeRef.current?.(next);
      onExpandModeChangeRef.current?.(mode);
      setExpandMode(mode);
    },
    [store],
  );

  const toggleContextPath = useCallback((path: string): void => {
    setRevealedContextPaths((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const resetDiffContext = useCallback(
    (nextFullMode: boolean): void => {
      setFullMode(nextFullMode);
      setRevealedContextPaths(new Set());
      resetExpansion('default');
    },
    [resetExpansion],
  );

  // Defer the (potentially expensive) tree/find recompute so the controlled
  // input always commits immediately, even on 10k-line definitions.
  const deferredFilterLower = useDeferredValue(filterLower);
  // Cache descendant matches across all rows for the current query.
  const filterCache = useMemo(
    () => new WeakMap<object, boolean>(),
    [deferredFilterLower, resolvedRefs, table],
  );

  const findMatchesResult = useMemo(
    () =>
      searchMode === 'find' && deferredFilterLower
        ? collectFindMatches(viewData, deferredFilterLower, resolvedRefs, table)
        : { matches: NO_FIND_MATCHES, truncated: false },
    [deferredFilterLower, resolvedRefs, searchMode, table, viewData],
  );
  const findMatches = findMatchesResult.matches;
  const findMatchesTruncated = findMatchesResult.truncated;
  const handleViewInFind = useCallback(
    (jumpPath: string): void => {
      const matches = collectFindMatches(
        viewData,
        filter.trim().toLowerCase(),
        resolvedRefs,
        table,
      ).matches;
      const matchIndex = matches.findIndex((match) => match.path === jumpPath);
      flushFilterPersist();
      setActiveMatchIndex(matchIndex >= 0 ? matchIndex : 0);
      setSearchMode('find');
    },
    [filter, flushFilterPersist, resolvedRefs, table, viewData],
  );
  const clampedActiveMatchIndex =
    findMatches.length === 0
      ? 0
      : Math.min(activeMatchIndex, findMatches.length - 1);
  const activeMatchPath = findMatches[clampedActiveMatchIndex]?.path ?? null;
  const pendingJump = jumpToPath ?? jumpedPath;
  const jumpParents = useMemo(
    () => pendingJump ? findJsonPath(viewData, pendingJump) : null,
    [pendingJump, viewData],
  );
  const jumpPath = jumpParents ? pendingJump : null;
  const scrollPath = jumpPath ?? activeMatchPath;
  const match = findMatches[clampedActiveMatchIndex];
  const parentPaths = jumpParents ?? match?.ancestorPaths;
  const reveal = useMemo(() => {
    const children = new Map<string, string>();
    if (scrollPath !== null && parentPaths) {
      children.set('', parentPaths[0] ?? scrollPath);
      parentPaths.forEach((path, index) => children.set(path, parentPaths[index + 1] ?? scrollPath));
    }
    return children;
  }, [parentPaths, scrollPath]);
  useLayoutEffect(() => {
    store.setReveal(reveal);
    store.setActive(scrollPath);
  }, [reveal, scrollPath, store]);

  const revealedRoot = diffMode ? reveal.get('') : undefined;
  const jumpVisible = jumpPath !== null;
  const rootSegments = useMemo<JsonTreeRenderSegment[]>(() => {
    const allEntries = Object.entries(viewData);
    const rootContextShown = fullMode || revealedContextPaths.has('');
    const entries = allEntries.filter(
      ([key]) =>
        !diffMode ||
        rootContextShown ||
        key === revealedRoot ||
        (diffNodes?.get(key)?.hasChanges ?? false),
    );
    if (searchMode !== 'filter' || !deferredFilterLower || jumpVisible) {
      const segments: JsonTreeRenderSegment[] = entries.map((entry) => ({
        type: 'child',
        entry,
        isContextSibling:
          diffMode && !(diffNodes?.get(entry[0])?.hasChanges ?? false),
      }));
      const unchangedCount = allEntries.length - allEntries.filter(
        ([key]) => diffNodes?.get(key)?.hasChanges ?? false,
      ).length;
      if (diffMode && !fullMode && unchangedCount > 0) {
        segments.push({
          type: 'context',
          hiddenCount: unchangedCount,
          path: '',
          isArray: false,
          expanded: revealedContextPaths.has(''),
        });
      }
      return segments;
    }

    const candidates: FilterChildCandidate<readonly [string, unknown]>[] =
      entries.map((entry) => {
        const [key, value] = entry;
        const isDirectMatch = matchesNodeSelf(
          key,
          undefined,
          value,
          deferredFilterLower,
          resolvedRefs,
          table,
        );
        return {
          key,
          path: key,
          value: entry,
          isDirectMatch,
          isAncestorPath:
            !isDirectMatch &&
            matchesFilter(
              key,
              value,
              deferredFilterLower,
              filterCache,
              undefined,
              resolvedRefs,
              table,
            ),
        };
      });
    return selectFilteredChildren(candidates, candidates.length, true).map((segment) =>
      segment.type === 'omitted'
        ? segment
        : {
            type: 'child' as const,
            entry: segment.entry.value,
            isContextSibling:
              segment.isContextSibling ||
              (diffMode &&
                !(diffNodes?.get(segment.entry.value[0])?.hasChanges ?? false)),
          },
    );
  }, [
    deferredFilterLower,
    diffMode,
    diffNodes,
    filterCache,
    fullMode,
    revealedContextPaths,
    revealedRoot,
    jumpVisible,
    resolvedRefs,
    searchMode,
    table,
    viewData,
  ]);
  const rootVisibleCount = rootSegments.reduce(
    (total, segment) => total + (segment.type === 'child' ? 1 : 0),
    0,
  );
  const hasUnchangedNodes = useMemo(
    () => Array.from(diffNodes?.values() ?? []).some((node) => !node.hasChanges),
    [diffNodes],
  );
  const expandedAll =
    fullMode && expandMode === 'expand';
  const totalDiffChanges = diffTree
    ? diffTree.stats.added + diffTree.stats.changed + diffTree.stats.removed
    : 0;
  const diffSummary = diffTree
    ? [
        diffTree.stats.added > 0 ? `+${diffTree.stats.added}` : null,
        diffTree.stats.changed > 0 ? `~${diffTree.stats.changed}` : null,
        diffTree.stats.removed > 0 ? `−${diffTree.stats.removed}` : null,
      ].filter((part): part is string => part !== null)
    : [];

  const stepMatch = useCallback(
    (direction: -1 | 1) => {
      if (findMatches.length === 0) return;
      setJumpedPath(null);
      setActiveMatchIndex(
        (clampedActiveMatchIndex + direction + findMatches.length) % findMatches.length,
      );
    },
    [clampedActiveMatchIndex, findMatches.length],
  );

  const clearSearchAndFocus = useCallback(() => {
    handleFilterChange('');
    flushFilterPersist();
    toolbarRef.current?.querySelector('input')?.focus({ preventScroll: true });
  }, [flushFilterPersist, handleFilterChange]);

  useEffect(() => {
    if (!filter || hideSearch || diffMode) return;
    const toolbar = toolbarRef.current;
    // The app also gives a populated toolbar priority when focus has moved
    // outside the tree, such as to an inspector tab.
    if (!toolbar?.closest('[data-inspector-panel-active="true"]')) return;
    const handleInspectorEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return;
      if (document.querySelector('[role="dialog"], [data-popover], [data-select-popup]')) return;
      event.preventDefault();
      clearSearchAndFocus();
    };
    document.addEventListener('keydown', handleInspectorEscape);
    return () => document.removeEventListener('keydown', handleInspectorEscape);
  }, [clearSearchAndFocus, diffMode, filter, hideSearch]);

  const handleSearchEscape = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || hideSearch || diffMode) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (filter.length > 0) {
      clearSearchAndFocus();
    } else {
      treeRef.current?.focus({ preventScroll: true });
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (
      searchMode === 'find' &&
      findMatches.length > 0 &&
      event.key === 'Enter'
    ) {
      event.preventDefault();
      stepMatch(event.shiftKey ? -1 : 1);
    }
  };

  const handleOpenLightbox = useCallback((url: string, path: string) => {
    setLightbox({ url, path });
  }, []);

  const handleNavigateRef = useCallback(
    (ref: DefinitionRef, inNewTab?: boolean): void => {
      // Persist any pending filter while this entry is still the active one;
      // the tree key changes (and unmounts) as soon as navigation lands.
      flushFilterPersist();
      onNavigateRefRef.current(ref, inNewTab);
    },
    [flushFilterPersist],
  );

  const handleCopy = useCallback((text: string, label: string): void => {
    onCopyRef.current(text, label);
  }, []);

  const copySnapshot = (): void => {
    onCopy(JSON.stringify(data, null, 2), 'Copied JSON snapshot');
  };

  const downloadSnapshot = (): void => {
    const text = JSON.stringify(data, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'snapshot.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  const layoutFilter = jumpVisible ? '' : deferredFilterLower;
  const filterPaths = filterExpansion?.query === layoutFilter ? filterExpansion.paths : undefined;
  const config = useMemo<TreeLayoutConfig>(() => ({
    filterLower: layoutFilter, searchMode, expandMode, filterCache, diffMode,
    filterExpansion: filterPaths ?? new Map(), revealIsForced: !jumpVisible,
    fullMode, diffNodes, revealedContextPaths, restoredPaths, resolvedRefs, table,
  }), [layoutFilter, searchMode, expandMode, filterCache, filterPaths, jumpVisible, diffMode, fullMode,
    diffNodes, revealedContextPaths, restoredPaths, resolvedRefs, table]);
  const actions = useMemo<TreeRowActions>(() => ({
    store, onTogglePath: handleTogglePath, onToggleContextPath: toggleContextPath,
    selectedActionPath, onRowClick: handleRowClick, onDismissRowActions: dismissRowActions,
    onNavigateRef: handleNavigateRef, onCopy: handleCopy, onOpenLightbox: handleOpenLightbox,
    imageScaling, onViewInFind: handleViewInFind,
  }), [store, handleTogglePath, toggleContextPath, selectedActionPath, handleRowClick,
    dismissRowActions, handleNavigateRef, handleCopy, handleOpenLightbox, imageScaling, handleViewInFind]);
  const rows = useMemo(
    () => {
      // Container toggles and chunk changes both invalidate the visible structure.
      return flattenVisibleRows(rootSegments, config, store, reveal);
    },
    [config, reveal, rootSegments, store, structureRevision],
  );
  const windowed = rows.length > WINDOW_THRESHOLD;
  const lastScrollPath = useRef(initialScrollTop && !jumpToPath ? scrollPath : null);
  const [scrollTarget, setScrollTarget] = useState<string | null>(null);
  const handlePathScrolled = useCallback((path: string) => {
    if (jumpToPath !== path) return;
    setJumpedPath(path);
    // Open the way to the field for good, and the field itself. Without this the
    // next click on any toggle would close everything above it.
    onExpandedChangeRef.current?.(store.open([...(findJsonPath(viewData, path) ?? []), path]));
    // A filter would hide the surroundings of the field again.
    if (filter) {
      setFilter('');
      scheduleFilterPersist('');
    }
    onJumpComplete?.(path);
  }, [filter, jumpToPath, onJumpComplete, scheduleFilterPersist, store, viewData]);
  useLayoutEffect(() => {
    if (lastScrollPath.current === scrollPath) return;
    lastScrollPath.current = scrollPath;
    setScrollTarget(scrollPath);
  }, [scrollPath]);

  useLayoutEffect(() => {
    if (!scrollTarget || windowed) return;
    const scroller = treeRef.current;
    const row = Array.from(
      scroller?.querySelectorAll<HTMLElement>('[data-json-row-path]') ?? [],
    ).find((element) => element.dataset.jsonRowPath === scrollTarget);
    if (!row) return;
    row.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: 'instant' });
    handlePathScrolled(scrollTarget);
  }, [handlePathScrolled, scrollTarget, windowed]);

  const searchPlaceholder = compactToolbar
    ? SEARCH_PLACEHOLDERS[searchMode].compact
    : SEARCH_PLACEHOLDERS[searchMode].full;

  return (
    <div
      className={
        `${styles.wrapper} ${embedded ? styles.embeddedWrapper : ''} ${
          diffMode ? styles.diffWrapper : ''
        }`
      }
    >
      {diffMode ? (
        <div className={`${styles.toolbar} ${styles.diffToolbar}`}>
          <div className={styles.toolbarInfo}>
            {toolbarLeading !== undefined && toolbarLeading !== null ? (
              <div className={styles.toolbarLeading}>{toolbarLeading}</div>
            ) : null}
            <span className={styles.diffSummary} aria-label="Formatted field changes">
              {diffSummary.length === 0 ? (
                '0 changes'
              ) : (
                <>
                  {diffSummary.map((part, index) => (
                    <span
                      className={
                        part.startsWith('+')
                          ? styles.summaryAdded
                          : part.startsWith('−')
                            ? styles.summaryRemoved
                            : styles.summaryChanged
                      }
                      key={part}
                    >
                      {index > 0 && <span className={styles.summarySeparator}> / </span>}
                      {part}
                    </span>
                  ))}
                  <span> {totalDiffChanges === 1 ? 'change' : 'changes'}</span>
                </>
              )}
            </span>
          </div>
          <div className={styles.diffToolbarActions}>
            <div className={styles.diffModes} role="group" aria-label="Formatted context">
              <button
                type="button"
                className={styles.diffModeButton}
                aria-pressed={!fullMode}
                onClick={() => resetDiffContext(false)}
              >
                Changes
              </button>
              <button
                type="button"
                className={styles.diffModeButton}
                aria-pressed={fullMode}
                onClick={() => resetDiffContext(true)}
              >
                Full
              </button>
            </div>
            <button
              type="button"
              className={styles.diffToolbarButton}
              onClick={() => {
                if (expandedAll) {
                  setFullMode(false);
                  setRevealedContextPaths(new Set());
                  resetExpansion(hasUnchangedNodes ? 'default' : 'collapse');
                } else {
                  setFullMode(true);
                  setRevealedContextPaths(new Set());
                  resetExpansion('expand');
                }
              }}
            >
              {expandedAll
                ? hasUnchangedNodes
                  ? 'Collapse unchanged'
                  : 'Collapse all'
                : 'Expand all'}
            </button>
            <button
              type="button"
              className={styles.diffToolbarButton}
              onClick={copySnapshot}
            >
              Copy
            </button>
            <button
              type="button"
              className={styles.diffToolbarButton}
              onClick={downloadSnapshot}
            >
              Download .json
            </button>
          </div>
        </div>
      ) : (
        <div
          ref={toolbarRef}
          className={`${styles.toolbar} ${
            searchMode === 'find' && deferredFilterLower ? styles.findToolbar : ''
          }`}
          data-escape-owner={!hideSearch && (toolbarFocused || filter.length > 0) ? 'true' : undefined}
          onFocus={() => setToolbarFocused(true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setToolbarFocused(false);
          }}
          onKeyDown={handleSearchEscape}
        >
          {toolbarLeading}
          {!hideSearch ? (
            <>
              <ClearSearchInput
                className={styles.filterInput}
                wrapperClassName={styles.filterWrap}
                value={filter}
                onValueChange={handleFilterChange}
                onBlur={flushFilterPersist}
                onKeyDown={handleSearchKeyDown}
                placeholder={searchPlaceholder}
                aria-label={searchMode === 'filter' ? 'Filter JSON keys or values' : 'Find in JSON'}
                clearLabel={searchMode === 'filter' ? 'Clear JSON filter' : 'Clear JSON find'}
              />
              <div className={styles.searchModes} role="group" aria-label="JSON search mode">
                <button
                  type="button"
                  className={styles.searchModeBtn}
                  aria-pressed={searchMode === 'filter'}
                  title="Filter — show only matching fields and matched dropdown sections"
                  onClick={() => setSearchMode('filter')}
                >
                  Filter
                </button>
                <button
                  type="button"
                  className={styles.searchModeBtn}
                  aria-pressed={searchMode === 'find'}
                  title="Find — keep full JSON visible and step through every highlighted match"
                  onClick={() => {
                    setFilterExpansion(null);
                    setSearchMode('find');
                  }}
                >
                  Find
                </button>
              </div>
              {searchMode === 'find' && deferredFilterLower.length > 0 && (
                <div className={styles.findControls} role="group" aria-label="Find matches">
                  <button
                    type="button"
                    className={styles.findStepBtn}
                    onClick={() => stepMatch(-1)}
                    disabled={findMatches.length === 0}
                    title="Previous match (Shift+Enter)"
                    aria-label="Previous match"
                  >
                    <ArrowUpIcon size={14} />
                  </button>
                  <span className={styles.matchCount} aria-live="polite">
                    {findMatches.length === 0
                      ? '0 / 0'
                      : `${clampedActiveMatchIndex + 1} / ${findMatches.length}${findMatchesTruncated ? '+' : ''}`}
                  </span>
                  <button
                    type="button"
                    className={styles.findStepBtn}
                    onClick={() => stepMatch(1)}
                    disabled={findMatches.length === 0}
                    title="Next match (Enter)"
                    aria-label="Next match"
                  >
                    <ArrowDownIcon size={14} />
                  </button>
                </div>
              )}
            </>
          ) : null}
          <button
            type="button"
            className={`${styles.toolBtn} ${styles.treeExpandBtn}`}
            onClick={() => resetExpansion('expand')}
            aria-label="Expand all JSON nodes"
            title="Expand all JSON nodes"
          >
            <MaximizeIcon size={14} />
            <span className={styles.toolBtnLabel}>Expand</span>
          </button>
          <button
            type="button"
            className={`${styles.toolBtn} ${styles.treeCollapseBtn}`}
            onClick={() => resetExpansion('collapse')}
            aria-label="Collapse all JSON nodes"
            title="Collapse all JSON nodes"
          >
            <MinimizeIcon size={14} />
            <span className={styles.toolBtnLabel}>Collapse</span>
          </button>
        </div>
      )}

      <div
        className={embedded ? `${styles.tree} ${styles.embeddedTree}` : styles.tree}
        ref={treeRef}
        data-inspector-scroll="true"
        data-escape-owner={!hideSearch && !diffMode && filter.length > 0 ? 'true' : undefined}
        onKeyDown={filter.length > 0 ? handleSearchEscape : undefined}
        tabIndex={-1}
        role="tree"
        aria-label="Definition JSON"
      >
        {searchMode === 'filter' && layoutFilter && rootVisibleCount === 0 ? (
          <div className={styles.empty}>No fields match &quot;{filter}&quot;.</div>
        ) : rootVisibleCount === 0 &&
          !rootSegments.some((segment) => segment.type === 'context') ? (
          <div className={styles.empty}>
            {diffMode ? 'No changes to show.' : 'No fields in this snapshot.'}
          </div>
        ) : windowed ? (
          <WindowedJsonRows rows={rows} config={config} actions={actions}
            measurements={treeSession.measurements}
            initialScrollTop={initialScrollTop} scrollPath={scrollTarget}
            onPathScrolled={handlePathScrolled} />
        ) : (
          rootSegments.map((segment, segmentIndex) => {
            if (segment.type === 'omitted') {
              return (
                <FilterContextLimit
                  key={`omitted:${segment.jumpPath}:${segmentIndex}`}
                  hiddenCount={segment.hiddenCount}
                  isArray={false}
                  jumpPath={segment.jumpPath}
                  onViewInFind={handleViewInFind}
                />
              );
            }
            if (segment.type === 'context') {
              return (
                <UnchangedContextControl
                  key={`context:${segment.path}`}
                  hiddenCount={segment.hiddenCount}
                  isArray={segment.isArray}
                  expanded={segment.expanded}
                  onClick={() => toggleContextPath(segment.path)}
                />
              );
            }
            const [key, val] = segment.entry;
            return (
              <JsonNode
                key={key}
                nodeKey={key}
                path={key}
                value={val}
                depth={0}
                ancestorMatched={segment.isContextSibling}
                isContextSibling={segment.isContextSibling}
                config={config}
                actions={actions}
              />
            );
          })
        )}
      </div>

      {lightbox && (
        <Suspense fallback={null}>
          <LazyImageLightbox
            url={lightbox.url}
            path={lightbox.path}
            defaultScaling={imageScaling}
            onClose={() => setLightbox(null)}
            onCopy={handleCopy}
          />
        </Suspense>
      )}
    </div>
  );
});
