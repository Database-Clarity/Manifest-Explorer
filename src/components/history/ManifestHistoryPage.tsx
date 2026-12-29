import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import * as manifestClient from '../../manifest/client';
import {
  fetchHistoryVersionsIndex,
  getHistoryRevision,
  fetchItemHistory,
  fetchManifestRelease,
  reconstructRemovedSnapshot,
  reconstructRevisionPair,
  reconstructRevisionSnapshot,
  type HistoryManifestIndex,
  type HistoryVersionMeta,
  type ItemRevision,
  type ManifestReleaseSummary,
  type ReleaseItemTuple,
  type ReleaseTableChanges,
} from '../../manifest/history';
import { getFriendlyTableName, getShortTableName } from '../../manifest/tables';
import type { DefinitionRef, DefinitionDetailPayload } from '../../types/manifest';
import { useSettingsStore } from '../../stores/settings';
import type { JsonExpandMode } from '../../stores/explorer';
import {
  createHistoryOverviewWorkspace,
  useHistoryWorkspaceStore,
  type HistoryOverviewWorkspace,
  type HistoryWorkspaceEntry,
} from '../../stores/historyWorkspace';
import {
  manifestReleaseSearchTerms,
  resolveManifestReleaseName,
} from '../../data/manifestReleases';
import {
  manifestPatchNoteSearchTerms,
  resolveManifestPatchNote,
} from '../../data/manifestPatchNotes';
import { BungieIcon } from '../BungieIcon';
import { JsonTree } from '../inspector/JsonTree';
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  MaximizeIcon,
  MinimizeIcon,
} from '../../ui/Icons';
import { ClearSearchInput } from '../../ui/ClearSearchInput';
import { OpenTabs } from '../../ui/OpenTabs';
import { Select } from '../../ui/Select';
import { getTierColorVar } from '../../ui/rarity';
import { activateOnMiddleClick, preventMiddleClickAutoScroll } from '../middleClick';
import {
  nearestView,
  onStep,
  passOver,
  previousStep,
  pushStep,
  readStep,
  replaceStep,
  stepAt,
  travelBy,
  whenSettled,
  type StepState,
} from '../../utils/browserSteps';
import { scrollTabIntoView } from '../../utils/scrollTabIntoView';
import {
  formatBucketEntryCount,
  isBucketExpanded,
} from './historyBuckets';
import styles from './ManifestHistoryPage.module.scss';

const JsonDiffView = lazy(() =>
  import('../inspector/JsonDiffView').then(({ JsonDiffView }) => ({ default: JsonDiffView })),
);

export interface ManifestHistoryPageProps {
  versionIndex: number | null;
  onSelectVersion: (versionIndex: number, replace?: boolean) => void;
  onNavigateExplorer: (table: string, hash: number) => void;
  ensureManifestInitialized?: () => Promise<void>;
}

type ChangeKind = keyof ReleaseTableChanges;
type ChangedEntry = HistoryWorkspaceEntry;

/**
 * An entry opens one step further than its release: over it on phones, beside it
 * on wide screens. There it stays open when another release is chosen, and that
 * release's own step has it too.
 */
interface HistoryStep extends StepState {
  sheet?: { key: string; releaseStep: number };
}

/** Record the open entry in the browser history. `isKept`: it was on screen before this step. */
function syncSheetStep(isKept = false): void {
  const { tabs, activeKey, isInspectorOpen } = useHistoryWorkspaceStore.getState();
  if (readStep()?.step === undefined) replaceStep(readStep() ?? {});
  const { step: current = 0, overlays = 0, sheet: from } = readStep<HistoryStep>() ?? {};
  if (!isInspectorOpen || activeKey === null || from?.key === activeKey) return;
  const at = current - overlays;
  const sheet = { key: activeKey, releaseStep: from?.releaseStep ?? at };
  if (isKept && !from) {
    replaceStep({ sheet });
    return;
  }
  const isFromClosed = from !== undefined && !tabs.some(({ key }) => key === from.key);
  // Going down to an open tab would make Back skip the one that is on screen now.
  const near = (isFromClosed ? [nearestView(at, -1), nearestView(at, 1)] : [nearestView(at, 1)])
    .find((step) => stepAt<HistoryStep>(step)?.sheet?.key === activeKey);
  if (near !== undefined) travelBy(near - current);
  else if (isFromClosed) replaceStep({ sheet });
  else pushStep({ sheet });
}

/** Show what the current browser history entry stands for, after Back or Forward. */
function restoreSheetStep(): void {
  const { tabs, setTabs, setInspectorOpen } = useHistoryWorkspaceStore.getState();
  const isOpen = (sheet: HistoryStep['sheet']): boolean => tabs.some(({ key }) => key === sheet?.key);
  // A step that is also its release's own still has that to show.
  const isClosed = ({ sheet, step }: HistoryStep): boolean =>
    sheet !== undefined && sheet.releaseStep !== step && !isOpen(sheet);
  const state = readStep<HistoryStep>() ?? {};
  // With that entry gone, the step behind it may only repeat what is on screen.
  const shown = stepAt<HistoryStep>(previousStep())?.sheet;
  const isRepeat = ({ sheet }: HistoryStep): boolean =>
    sheet !== undefined && sheet.key === shown?.key && sheet.releaseStep === shown.releaseStep;
  if (isClosed(state) && (passOver((step) => isClosed(step) || isRepeat(step)) || passOver(isClosed))) return;
  const { sheet } = state;
  if (sheet && isOpen(sheet)) setTabs(tabs, sheet.key);
  setInspectorOpen(isOpen(sheet));
}

/** Per-workspace-tab Formatted JSON state, kept alive while a tab is closed. */
interface EntryJsonState {
  expanded: Record<string, boolean>;
  expandMode: JsonExpandMode;
}

const EMPTY_ENTRY_JSON_STATE: EntryJsonState = { expanded: {}, expandMode: 'default' };
const EMPTY_REVISIONS: readonly ItemRevision[] = [];

type EntryLoad<T> =
  | { status: 'loading' }
  | { status: 'ready'; value: T }
  | { status: 'error'; message: string };

const CHANGE_KINDS: ReadonlyArray<{ value: ChangeKind | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'a', label: 'Added' },
  { value: 'm', label: 'Modified' },
  { value: 'r', label: 'Removed' },
  { value: 'u', label: 'Unclassified' },
  { value: 'c', label: 'Reclassified' },
];

const KIND_NAMES: Record<ChangeKind, string> = {
  a: 'Added',
  m: 'Modified',
  r: 'Removed',
  u: 'Unclassified',
  c: 'Reclassified',
};

function friendlyTableName(table: string): string {
  if (table === 'DestinyInventoryItemDefinition' || table === 'DestinyInventoryItemLiteDefinition') {
    return 'Items';
  }
  if (table === 'DestinySandboxPerkDefinition') return 'Sandbox Perks';
  if (table === 'DestinyRecordDefinition') return 'Triumphs / Records';
  return getFriendlyTableName(table);
}

const RELEASE_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const RELEASE_DATE_NO_YEAR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

function formatDate(date: string, includeYear = true): string {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  return (includeYear ? RELEASE_DATE_FORMATTER : RELEASE_DATE_NO_YEAR_FORMATTER).format(parsed);
}

function versionLabel(version: HistoryVersionMeta): string {
  return `${formatDate(version.date)} · ${version.version ?? version.id}`;
}

function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

function formatKindCount(kind: ChangeKind, count: number): string {
  return `${formatCount(count)} ${KIND_NAMES[kind].toLowerCase()}`;
}

const EMPTY_OVERVIEW_WORKSPACE: HistoryOverviewWorkspace =
  createHistoryOverviewWorkspace();

const RELEASE_KINDS: readonly ChangeKind[] = ['a', 'm', 'r', 'u', 'c'];
// Re-created `ChangedEntry` objects defeat `memo(EntryCard)` and churn hundreds
// of objects on every search keystroke. Cache one entry per release tuple/kind;
// the release object identity bounds the cache lifetime.
const releaseEntryCache = new WeakMap<
  ManifestReleaseSummary,
  WeakMap<ReleaseItemTuple, Map<string, ChangedEntry>>
>();

function countReleaseKinds(
  tables: Record<string, ReleaseTableChanges>,
): Record<ChangeKind, number> {
  const counts: Record<ChangeKind, number> = { a: 0, m: 0, r: 0, u: 0, c: 0 };
  for (const changes of Object.values(tables)) {
    for (const kind of RELEASE_KINDS) {
      counts[kind] += changes[kind]?.length ?? 0;
    }
  }
  return counts;
}

function entryFromReleaseTuple(
  release: ManifestReleaseSummary,
  table: string,
  kind: ChangeKind,
  tuple: ReleaseItemTuple,
  date = release.date,
): ChangedEntry {
  let entriesByTuple = releaseEntryCache.get(release);
  if (!entriesByTuple) {
    entriesByTuple = new WeakMap();
    releaseEntryCache.set(release, entriesByTuple);
  }
  let entriesByKind = entriesByTuple.get(tuple);
  if (!entriesByKind) {
    entriesByKind = new Map();
    entriesByTuple.set(tuple, entriesByKind);
  }
  const cacheKey = `${table}:${kind}:${date}`;
  const cached = entriesByKind.get(cacheKey);
  if (cached) {
    return cached;
  }

  const tableLabel = friendlyTableName(table);
  const entry: ChangedEntry = {
    key: `${release.v}:${table}:${tuple[0] >>> 0}:${kind}`,
    table,
    hash: tuple[0] >>> 0,
    name: tuple[1] || `${tableLabel} ${tuple[0]}`,
    subtitle: tuple[2] || tableLabel,
    icon: tuple[3],
    tierType: tuple[4],
    ...(tuple[5] === undefined ? {} : { changedFields: tuple[5] }),
    kind,
    versionIndex: release.v,
    date,
    ...(release.version === undefined ? {} : { version: release.version }),
  };
  entriesByKind.set(cacheKey, entry);
  return entry;
}

type ReleaseSearchIndex = Map<string, Partial<Record<ChangeKind, string[]>>>;
const releaseSearchIndexes = new WeakMap<ManifestReleaseSummary, ReleaseSearchIndex>();

function getReleaseSearchIndex(release: ManifestReleaseSummary): ReleaseSearchIndex {
  const cached = releaseSearchIndexes.get(release);
  if (cached) return cached;
  const index: ReleaseSearchIndex = new Map();
  for (const [table, changes] of Object.entries(release.tables)) {
    const tableLabel = friendlyTableName(table);
    const tableTerms = ` ${table} ${tableLabel}`.toLowerCase();
    const byKind: Partial<Record<ChangeKind, string[]>> = {};
    for (const kind of RELEASE_KINDS) {
      const tuples = changes[kind];
      if (!tuples?.length) continue;
      byKind[kind] = tuples.map(([hash, name, subtitle]) =>
        `${name || `${tableLabel} ${hash}`} ${subtitle || tableLabel} ${hash}`.toLowerCase() + tableTerms,
      );
    }
    index.set(table, byKind);
  }
  releaseSearchIndexes.set(release, index);
  return index;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function copyText(text: string): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    void navigator.clipboard.writeText(text).catch(() => {});
  }
}

function KindBadge({ kind }: { kind: ChangeKind }): ReactNode {
  return (
    <span className={`${styles.kindBadge} ${styles[`kind${kind.toUpperCase()}`]}`}>
      {KIND_NAMES[kind]}
    </span>
  );
}

const EntryCard = memo(function EntryCard({
  entry,
  onOpen,
  isActive,
}: {
  entry: ChangedEntry;
  onOpen: (entry: ChangedEntry, focus?: boolean) => void;
  isActive: boolean;
}): ReactNode {
  return (
    <button
      type="button"
      className={isActive ? `${styles.entryCard} ${styles.entryCardActive}` : styles.entryCard}
      aria-current={isActive ? 'true' : undefined}
      onClick={(event) => onOpen(entry, !(event.ctrlKey || event.metaKey))}
      onMouseDown={preventMiddleClickAutoScroll}
      onAuxClick={(event) => {
        activateOnMiddleClick(event, () => onOpen(entry, false));
      }}
      title={`Open ${entry.name} history diff`}
    >
      <BungieIcon icon={entry.icon} size={36} />
      <span className={styles.entryInfo}>
        <strong>{entry.name}</strong>
        <span className={styles.entryMeta}>
          <span className={styles.entrySubtitle} style={{ color: getTierColorVar(entry.tierType) }}>
            {entry.subtitle}
          </span>
          <span className={styles.entryHash}>{entry.hash}</span>
        </span>
      </span>
      <span className={styles.entryBadges}>
        <KindBadge kind={entry.kind} />
        {typeof entry.changedFields === 'number' && (
          <span className={styles.fieldCount}>
            {formatCount(entry.changedFields)} {entry.changedFields === 1 ? 'field' : 'fields'}
          </span>
        )}
      </span>
    </button>
  );
});

interface ReleaseGroup {
  table: string;
  tuplesByKind: Record<ChangeKind, readonly ReleaseItemTuple[]>;
  countsByKind: Record<ChangeKind, number>;
  count: number;
}

interface OverviewRow {
  group: ReleaseGroup;
  kind: 'header' | 'cards' | 'footer';
  offset: number;
  top: number;
  height: number;
  last: boolean;
  shown: number;
  open: boolean;
}

const OVERVIEW_GAP = 10;
const OVERVIEW_OVERSCAN = 210;

function overviewRowAt(rows: readonly OverviewRow[], y: number): number {
  let first = 0;
  let last = rows.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    const row = rows[middle]!;
    if (row.top + row.height <= y) first = middle + 1;
    else last = middle;
  }
  return first;
}

function overviewRowEntries(
  release: ManifestReleaseSummary,
  group: ReleaseGroup,
  offset: number,
  count: number,
  date: string,
): ChangedEntry[] {
  const entries: ChangedEntry[] = [];
  for (const kind of RELEASE_KINDS) {
    const tuples = group.tuplesByKind[kind];
    if (offset >= tuples.length) {
      offset -= tuples.length;
      continue;
    }
    for (let index = offset; index < tuples.length && entries.length < count; index += 1) {
      entries.push(entryFromReleaseTuple(release, group.table, kind, tuples[index]!, date));
    }
    if (entries.length >= count) break;
    offset = 0;
  }
  return entries;
}

const ReleaseOverview = memo(function ReleaseOverview({
  release,
  activeVersion,
  onOpenEntry,
  activeKey,
  isActive,
}: {
  release: ManifestReleaseSummary;
  activeVersion: HistoryVersionMeta | null;
  onOpenEntry: (entry: ChangedEntry, focus?: boolean) => void;
  activeKey: string | null;
  isActive: boolean;
}): ReactNode {
  const releaseDate = activeVersion?.date ?? release.date;
  const patchNote = resolveManifestPatchNote(releaseDate);
  const overviewScrollRef = useRef<HTMLDivElement | null>(null);
  const overviewScrollTopRef = useRef<number | null>(null);
  const searchRowRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const headerObserverRef = useRef<ResizeObserver | null>(null);
  const pendingFocus = useRef<{ row: number; button: number } | null>(null);
  const [focusedRow, setFocusedRow] = useState<number | null>(null);
  const [metrics, setMetrics] = useState({ width: 0, height: 0, top: 0, rem: 16, touch: false });
  const [headerHeights, setHeaderHeights] = useState<Record<string, number>>({});
  const [scrollTop, setScrollTop] = useState(0);
  const savedOverview = useHistoryWorkspaceStore(
    (state) => state.overviews[String(release.v)],
  );
  const overviewWorkspace = savedOverview ?? EMPTY_OVERVIEW_WORKSPACE;
  const updateOverview = useHistoryWorkspaceStore((state) => state.updateOverview);
  const kindFilter = overviewWorkspace.kindFilter;
  const search = overviewWorkspace.search;
  const deferredSearch = useDeferredValue(search);
  const searchKey = deferredSearch.trim();
  const searchPending = search.trim() !== searchKey;
  // Typing must stay instant on releases with 61k entries: the cheap input
  // update renders immediately while the expensive tuple filtering below runs
  // at a lower priority against the deferred query.
  const isSearching = searchKey.length > 0;
  const manualBucketOverrides = overviewWorkspace.manualBucketOverrides;
  const searchBucketOverrides =
    overviewWorkspace.searchBucketState.query === searchKey
      ? overviewWorkspace.searchBucketState.overrides
      : {};
  useEffect(() => {
    if (overviewWorkspace.searchBucketState.query !== searchKey) {
      updateOverview(release.v, {
        searchBucketState: { query: searchKey, overrides: {} },
      });
    }
  }, [overviewWorkspace.searchBucketState.query, release.v, searchKey, updateOverview]);
  const openBucketOverrides = isSearching ? searchBucketOverrides : manualBucketOverrides;
  const showCounts = overviewWorkspace.visibleCategoryCounts;
  const searchIndex = useMemo(() => getReleaseSearchIndex(release), [release]);
  const allKindCounts = useMemo(() => countReleaseKinds(release.tables), [release]);
  const allEntryCount = RELEASE_KINDS.reduce(
    (total, kind) => total + allKindCounts[kind],
    0,
  );
  const groups = useMemo<ReleaseGroup[]>(() => {
    const query = searchKey.toLowerCase();
    const tables = Object.entries(release.tables).map(([table, changes]) => {
      const tuplesByKind = {} as Record<ChangeKind, readonly ReleaseItemTuple[]>;
      const countsByKind: Record<ChangeKind, number> = {
        a: 0,
        m: 0,
        r: 0,
        u: 0,
        c: 0,
      };

      const haystacks = searchIndex.get(table);
      for (const kind of RELEASE_KINDS) {
        const tuples = changes[kind] ?? [];
        if (kindFilter !== 'all' && kindFilter !== kind) {
          tuplesByKind[kind] = [];
          continue;
        }
        const matchingTuples = query
          ? tuples.filter((_, index) => haystacks?.[kind]?.[index]?.includes(query))
          : tuples;
        tuplesByKind[kind] = matchingTuples;
        countsByKind[kind] = matchingTuples.length;
      }
      const count = RELEASE_KINDS.reduce(
        (total, kind) => total + countsByKind[kind],
        0,
      );
      return { table, tuplesByKind, countsByKind, count };
    });
    return tables
      .filter((group) => group.count > 0)
      .sort((a, b) =>
        friendlyTableName(a.table).localeCompare(friendlyTableName(b.table)),
      );
  }, [kindFilter, release, searchIndex, searchKey]);
  const allVisibleGroupsOpen =
    groups.length > 0 &&
    groups.every((group) =>
      isBucketExpanded(group.table, openBucketOverrides, isSearching),
    );
  const matchCount = useMemo(() => groups.reduce((count, group) => count + group.count, 0), [groups]);
  const columns = Math.max(1, Math.floor((metrics.width - metrics.rem * 0.625 - 2) / (metrics.rem * 22.375)));
  const observeHeader = useCallback((element: HTMLDivElement | null) => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = (headerObserverRef.current ??= new ResizeObserver((entries) => {
      setHeaderHeights((current) => {
        let next = current;
        for (const { target, borderBoxSize } of entries) {
          const table = target.getAttribute('data-overview-header');
          const height = borderBoxSize?.[0]?.blockSize ?? target.getBoundingClientRect().height;
          if (!table || height <= 0 || current[table] === height) continue;
          if (next === current) next = { ...current };
          next[table] = height;
        }
        return next;
      });
    }));
    observer.observe(element, { box: 'border-box' });
    return () => observer.unobserve(element);
  }, []);
  const { rows, height: listHeight } = useMemo(() => {
    const rows: OverviewRow[] = [];
    let top = 0;
    for (const group of groups) {
      const open = isBucketExpanded(group.table, openBucketOverrides, isSearching);
      const shown = open ? Math.min(group.count, showCounts[group.table] ?? 120) : 0;
      const addRow = (kind: OverviewRow['kind'], offset: number, height: number): void => {
        rows.push({ group, kind, offset, top, height, shown, open, last: false });
        top += height;
      };
      addRow('header', 0, headerHeights[group.table] ?? metrics.rem * 2.75);
      for (let offset = 0; offset < shown; offset += columns) {
        addRow('cards', offset, metrics.rem * 3.625);
      }
      if (open && shown < group.count) addRow('footer', shown, metrics.touch ? 60 : 44);
      rows.at(-1)!.last = true;
      top += OVERVIEW_GAP;
    }
    return { rows, height: Math.max(0, top - OVERVIEW_GAP) };
  }, [columns, groups, headerHeights, isSearching, metrics.rem, metrics.touch, openBucketOverrides, showCounts]);
  const windowed = metrics.height > 0 || typeof ResizeObserver !== 'undefined';
  const firstRow = windowed ? overviewRowAt(rows, scrollTop - metrics.top - OVERVIEW_OVERSCAN) : 0;
  const lastRow = windowed
    ? Math.min(rows.length, overviewRowAt(rows, scrollTop - metrics.top + (metrics.height || 600) + OVERVIEW_OVERSCAN) + 1)
    : rows.length;
  const visibleRowIndexes = Array.from({ length: lastRow - firstRow }, (_, index) => firstRow + index);
  if (focusedRow !== null && focusedRow < rows.length) {
    if (focusedRow < firstRow) visibleRowIndexes.unshift(focusedRow);
    if (focusedRow >= lastRow) visibleRowIndexes.push(focusedRow);
  }

  const setBucketOpen = useCallback(
    (table: string, open: boolean) => {
      if (isSearching) {
        updateOverview(release.v, (current) => ({
          ...current,
          searchBucketState: {
            query: searchKey,
            overrides: {
              ...(current.searchBucketState.query === searchKey
                ? current.searchBucketState.overrides
                : {}),
              [table]: open,
            },
          },
        }));
      } else {
        updateOverview(release.v, (current) => ({
          ...current,
          manualBucketOverrides: {
            ...current.manualBucketOverrides,
            [table]: open,
          },
        }));
      }
    },
    [isSearching, release.v, searchKey, updateOverview],
  );

  const setVisibleGroupsOpen = useCallback(
    (open: boolean) => {
      const visibleOverrides = Object.fromEntries(
        groups.map((group) => [group.table, open]),
      );
      if (isSearching) {
        updateOverview(release.v, (current) => ({
          ...current,
          searchBucketState: {
            query: searchKey,
            overrides: {
              ...(current.searchBucketState.query === searchKey
                ? current.searchBucketState.overrides
                : {}),
              ...visibleOverrides,
            },
          },
        }));
      } else {
        updateOverview(release.v, (current) => ({
          ...current,
          manualBucketOverrides: {
            ...current.manualBucketOverrides,
            ...visibleOverrides,
          },
        }));
      }
    },
    [groups, isSearching, release.v, searchKey, updateOverview],
  );

  const handleOverviewScroll = useCallback(() => {
    if (isActive && overviewScrollRef.current) {
      const top = overviewScrollRef.current.scrollTop;
      overviewScrollTopRef.current = top;
      setScrollTop(top);
    }
  }, [isActive]);
  const handleOpenEntry = useCallback(
    (entry: ChangedEntry, focus?: boolean) => {
      if (overviewScrollRef.current) {
        overviewScrollTopRef.current = overviewScrollRef.current.scrollTop;
      }
      onOpenEntry(entry, focus);
    },
    [onOpenEntry],
  );

  useLayoutEffect(() => {
    if (isActive && overviewScrollRef.current) {
      const scrollTop = overviewScrollTopRef.current ?? overviewWorkspace.scrollTop;
      overviewScrollTopRef.current = scrollTop;
      overviewScrollRef.current.scrollTop = scrollTop;
      setScrollTop(overviewScrollRef.current.scrollTop);
    }
  }, [isActive, release.v]);

  useLayoutEffect(() => {
    const scroll = overviewScrollRef.current;
    const list = listRef.current;
    if (!scroll || !list) return;
    const update = (): void => {
      if (scroll.clientHeight === 0) return;
      const height = scroll.clientHeight;
      const width = list.clientWidth;
      const top = list.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const touch = window.matchMedia?.('(max-width: 700px), (pointer: coarse)').matches ?? false;
      setMetrics((prior) =>
        prior.height === height && prior.width === width && prior.top === top && prior.rem === rem && prior.touch === touch
          ? prior
          : { height, width, top, rem, touch },
      );
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    observer.observe(list);
    if (searchRowRef.current) observer.observe(searchRowRef.current.parentElement!);
    if (scroll.firstElementChild) observer.observe(scroll.firstElementChild);
    return () => observer.disconnect();
  }, [groups.length > 0, isActive]);

  const showEntries = (row: OverviewRow, count: number): void => {
    // Keep keyboard focus near the former footer when its cards are revealed.
    const firstNewRow = Math.floor(row.shown / columns);
    const rowIndex = overviewRowAt(rows, row.top) - Math.ceil(row.shown / columns) + firstNewRow;
    pendingFocus.current = { row: rowIndex, button: row.shown % columns };
    setFocusedRow(rowIndex);
    updateOverview(release.v, (current) => ({
      ...current,
      visibleCategoryCounts: { ...current.visibleCategoryCounts, [row.group.table]: count },
    }));
  };

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    const row = listRef.current?.querySelector(`[data-overview-row="${target.row}"]`);
    const buttons = row?.querySelectorAll('button');
    const button = buttons?.[target.button < 0 ? buttons.length - 1 : target.button];
    if (!button) return;
    pendingFocus.current = null;
    button.focus({ preventScroll: true });
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  });

  const handleOverviewTab = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const item = (event.target as HTMLElement).closest<HTMLElement>('[data-overview-row]');
    if (!item) return;
    const buttons = item.querySelectorAll('button');
    const edge = event.shiftKey ? buttons[0] : buttons[buttons.length - 1];
    if (event.target !== edge) return;
    const next = Number(item.dataset.overviewRow) + (event.shiftKey ? -1 : 1);
    if (next < 0 || next >= rows.length || listRef.current?.querySelector(`[data-overview-row="${next}"]`)) return;
    event.preventDefault();
    pendingFocus.current = { row: next, button: event.shiftKey ? -1 : 0 };
    setFocusedRow(next);
  };

  useEffect(
    () => () => {
      const scrollTop =
        overviewScrollRef.current?.scrollTop ??
        overviewScrollTopRef.current ??
        overviewWorkspace.scrollTop;
      if (scrollTop !== undefined) {
        updateOverview(release.v, {
          scrollTop,
        });
      }
    },
    [overviewWorkspace.scrollTop, release.v, updateOverview],
  );

  return (
    <div
      ref={overviewScrollRef}
      className={styles.overviewScroll}
      onScroll={handleOverviewScroll}
      onKeyDown={handleOverviewTab}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedRow(null);
      }}
    >
      <header className={styles.releaseHeader}>
        <div>
          <h2
            className={styles.releaseHeading}
            title={
              release.version
                ? `Bungie version ${release.version}`
                : `Version index ${release.v}`
            }
          >
            <span>{formatDate(releaseDate)}</span>
            {resolveManifestReleaseName(releaseDate) && (
              <span className={styles.releaseBadge}>
                {resolveManifestReleaseName(releaseDate)}
              </span>
            )}
          </h2>
          <div className={styles.releaseMetadata}>
            <p>{release.version ? `Bungie version ${release.version}` : `Version index ${release.v}`}</p>
            {patchNote && (
              <a
                className={styles.patchNotesLink}
                href={patchNote.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span>{patchNote.label} patch notes</span>
                <ExternalLinkIcon size={12} />
              </a>
            )}
          </div>
          {activeVersion?.gapBefore && (
            <div className={styles.archiveGapNotice} role="note">
              This release follows a gap in the archived manifest history.
            </div>
          )}
        </div>
      </header>

      <div className={styles.overviewControls}>
        <div className={styles.kindFilters} role="group" aria-label="Filter changes by kind">
          {CHANGE_KINDS.filter(({ value }) => {
            if (value !== 'u' && value !== 'c') return true;
            return kindFilter === value || allKindCounts[value] > 0;
          }).map(({ value, label }) => (
            <button
              type="button"
              key={value}
              className={kindFilter === value ? styles.kindFilterActive : styles.kindFilter}
              aria-pressed={kindFilter === value}
              onClick={() => updateOverview(release.v, { kindFilter: value })}
            >
              {label}
              <span>
                {value === 'all'
                  ? formatCount(allEntryCount)
                  : formatCount(allKindCounts[value])}
              </span>
            </button>
          ))}
        </div>
        <div className={styles.overviewSearchRow} ref={searchRowRef}>
          {groups.length > 0 && (
            <button
              type="button"
              className={styles.expandGroups}
              onClick={() => setVisibleGroupsOpen(!allVisibleGroupsOpen)}
            >
              {allVisibleGroupsOpen ? 'Collapse all' : 'Expand all'}
            </button>
          )}
          <ClearSearchInput
            className={styles.entrySearch}
            wrapperClassName={styles.entrySearchField}
            value={search}
            onValueChange={(nextSearch) =>
              updateOverview(release.v, { search: nextSearch })
            }
            placeholder="Search name, subtitle, hash, or table…"
            aria-label="Search changed entries"
            clearLabel="Clear entry search"
          />
          {(search.trim() || searchPending) && (
            <span className={styles.searchCount} role="status" aria-busy={searchPending}
              title={searchPending ? 'Updating search results' : undefined}>
              {formatCount(matchCount)} {matchCount === 1 ? 'match' : 'matches'}
              {searchPending && <span className={styles.searchPending} aria-hidden="true" />}
            </span>
          )}
        </div>
      </div>

      {groups.length === 0 ? (
        <p className={styles.emptyMessage}>No changed entries match this filter.</p>
      ) : (
        <div
          ref={listRef}
          className={styles.tableGroups}
          style={{ height: listHeight, '--overview-columns': columns } as CSSProperties}
        >
          {visibleRowIndexes.map((index) => {
            const row = rows[index]!;
            const { group, kind: rowKind, open: isOpen } = row;
            const { table } = group;
            let content: ReactNode;
            if (rowKind === 'header') {
              content = (
                <button
                  type="button"
                  className={styles.tableGroupSummary}
                  aria-expanded={isOpen}
                  onClick={() => setBucketOpen(table, !isOpen)}
                >
                  <span className={styles.tableGroupTitle}>
                    <ChevronRightIcon
                      className={isOpen ? `${styles.bucketChevron} ${styles.bucketChevronOpen}` : styles.bucketChevron}
                      size={14}
                    />
                    <span className={styles.tableGroupName}>{friendlyTableName(table)}</span>
                    <span className={styles.entryTotal}>{formatBucketEntryCount(group.count)}</span>
                  </span>
                  <span className={styles.tableGroupAside}>
                    <span className={styles.tableKindCounts}>
                      {RELEASE_KINDS.map((kind) => {
                        const count = group.countsByKind[kind];
                        return count > 0 ? (
                          <span
                            key={kind}
                            className={`${styles.tableKindCount} ${styles[`tableKindCount${kind.toUpperCase()}`]}`}
                          >
                            {formatKindCount(kind, count)}
                          </span>
                        ) : null;
                      })}
                    </span>
                    {group.count > 1 && (
                      <span className={styles.diffBar} aria-hidden="true">
                        {RELEASE_KINDS.map((kind) => {
                          if (kind === 'c') return null;
                          const count = kind === 'u' ? group.countsByKind.u + group.countsByKind.c : group.countsByKind[kind];
                          if (count === 0) return null;
                          const barKind = kind === 'u' ? 'other' : kind;
                          return (
                            <span
                              key={kind}
                              className={styles[`diffBar${barKind.toUpperCase()}`]}
                              style={{ width: `${(count / group.count) * 100}%` }}
                            />
                          );
                        })}
                      </span>
                    )}
                  </span>
                </button>
              );
            } else if (rowKind === 'cards') {
              const entries = overviewRowEntries(release, group, row.offset, Math.min(columns, row.shown - row.offset), releaseDate);
              content = (
                <div className={styles.entryGrid}>
                  {entries.map((entry) => (
                    <EntryCard entry={entry} onOpen={handleOpenEntry} isActive={entry.key === activeKey} key={entry.key} />
                  ))}
                </div>
              );
            } else {
              const remaining = group.count - row.shown;
              content = (
                <div className={styles.showMoreActions}>
                  {remaining > 250 && (
                    <button type="button" className={styles.showMore} onClick={() => showEntries(row, row.shown + 250)}>
                      Show 250 more
                    </button>
                  )}
                  <button type="button" className={styles.showMore} onClick={() => showEntries(row, group.count)}>
                    Show all ({formatCount(remaining)} remaining)
                  </button>
                </div>
              );
            }
            return (
              <div
                className={styles.tableGroup}
                data-first={rowKind === 'header' || undefined}
                data-last={row.last || undefined}
                data-overview-header={rowKind === 'header' ? table : undefined}
                data-overview-row={index}
                key={`${table}:${rowKind}:${rowKind === 'cards' ? row.offset : 0}`}
                ref={rowKind === 'header' ? observeHeader : undefined}
                onFocus={() => setFocusedRow(index)}
                style={{ top: row.top, height: rowKind === 'header' ? undefined : row.height }}
              >
                {content}
              </div>
            );
          })}
        </div>
      )}
      {scrollTop > Math.max(500, metrics.height) && (
        <button
          type="button"
          className={styles.backToSearch}
          onClick={() => {
            overviewScrollRef.current?.scrollTo({ top: 0 });
            searchRowRef.current?.querySelector('input')?.focus({ preventScroll: true });
          }}
          title="Back to release search"
        >
          <ArrowUpIcon size={14} /> Back to search
        </button>
      )}
    </div>
  );
});

export const EntryDiffPanel = memo(function EntryDiffPanel({
  entry,
  overviewVersionIndex,
  onNavigateExplorer,
  ensureManifestInitialized,
  initialJsonState,
  onJsonStateChange,
}: {
  entry: ChangedEntry;
  overviewVersionIndex?: number | null;
  onNavigateExplorer: (table: string, hash: number) => void;
  ensureManifestInitialized?: () => Promise<void>;
  initialJsonState?: EntryJsonState;
  onJsonStateChange: (key: string, patch: Partial<EntryJsonState>) => void;
}): ReactNode {
  const mode = useSettingsStore((state) => state.historyEntryViewMode);
  const setDiffLayout = useSettingsStore((state) => state.setHistoryDiffLayout);
  const diffLayout = useSettingsStore((state) => state.historyDiffLayout);
  const [definitionLoad, setDefinitionLoad] = useState<EntryLoad<DefinitionDetailPayload>>({ status: 'loading' });
  const [archiveLoad, setArchiveLoad] = useState<EntryLoad<readonly ItemRevision[]>>({ status: 'loading' });
  const definition = definitionLoad.status === 'ready' ? definitionLoad.value : null;
  const revisions = archiveLoad.status === 'ready' ? archiveLoad.value : EMPTY_REVISIONS;
  const loading = definitionLoad.status === 'loading' || archiveLoad.status === 'loading';
  const archiveFailed = archiveLoad.status === 'error';
  const [jsonExpanded, setJsonExpanded] = useState<Record<string, boolean>>(
    () => initialJsonState?.expanded ?? {},
  );
  const [jsonExpandMode, setJsonExpandMode] = useState<JsonExpandMode>(
    () => initialJsonState?.expandMode ?? 'default',
  );
  const imageScaling = useSettingsStore((state) => state.imageScaling);

  const handleJsonExpandedChange = useCallback(
    (next: Record<string, boolean>) => {
      setJsonExpanded(next);
      onJsonStateChange(entry.key, { expanded: next });
    },
    [entry.key, onJsonStateChange],
  );

  const handleJsonExpandModeChange = useCallback(
    (next: JsonExpandMode) => {
      setJsonExpandMode(next);
      onJsonStateChange(entry.key, { expandMode: next });
    },
    [entry.key, onJsonStateChange],
  );

  useEffect(() => {
    let active = true;
    setDefinitionLoad({ status: 'loading' });
    setArchiveLoad({ status: 'loading' });
    const loadDefinition = async (): Promise<void> => {
      try {
        await ensureManifestInitialized?.();
        if (!active) return;
        const detail = await manifestClient.getDefinition(entry.table, entry.hash, true);
        if (!active) return;
        if (detail && !detail.isLite) setDefinitionLoad({ status: 'ready', value: detail });
        else setDefinitionLoad({ status: 'error', message: 'A full live definition is unavailable.' });
      } catch (error) {
        if (active) {
          setDefinitionLoad({ status: 'error', message: error instanceof Error ? error.message : '' });
        }
      }
    };

    void loadDefinition();
    void fetchItemHistory(entry.table, entry.hash).then((history) => {
      if (!active) return;
      setArchiveLoad(history.available
        ? { status: 'ready', value: history.revisions }
        : { status: 'error', message: history.error ?? '' });
    });
    return () => {
      active = false;
    };
  }, [ensureManifestInitialized, entry.hash, entry.table]);

  // One reconstruction per `(table, hash, versionIndex)` per fetched revision
  // set. `readSnapshot` is stable for as long as the tab stays open, so
  // switching Diff/Formatted/JSON or moving between open entry tabs is a lookup.
  const snapshotCache = useMemo(() => new Map<string, unknown>(), [definition, revisions]);
  const readSnapshot = useCallback(
    <T,>(key: string, build: () => T): T => {
      if (snapshotCache.has(key)) {
        return snapshotCache.get(key) as T;
      }
      const value = build();
      snapshotCache.set(key, value);
      return value;
    },
    [snapshotCache],
  );

  const snapshots = useMemo(() => {
    if (loading || archiveFailed) return { before: null, after: null };
    const prefix = `${entry.table}:${entry.hash}`;
    const revisionAtRelease = revisions.find((revision) => revision.v === entry.versionIndex);

    if (revisions.some((revision) => revision.v === entry.versionIndex && revision.k === 'r')) {
      return {
        before: readSnapshot(`${prefix}:removed@${entry.versionIndex}`, () =>
          reconstructRemovedSnapshot(revisions, entry.versionIndex),
        ),
        after: null,
      };
    }
    if (definition) {
      if (revisionAtRelease) {
        return readSnapshot(`${prefix}:pair@${entry.versionIndex}`, () =>
          reconstructRevisionPair(definition.data, revisions, entry.versionIndex),
        );
      }
      return {
        before: readSnapshot(`${prefix}:revision@${entry.versionIndex - 1}`, () =>
          reconstructRevisionSnapshot(
            definition.data,
            revisions,
            entry.versionIndex - 1,
          ),
        ),
        after: readSnapshot(`${prefix}:revision@${entry.versionIndex}`, () =>
          reconstructRevisionSnapshot(definition.data, revisions, entry.versionIndex),
        ),
      };
    }
    const latestRemoval = revisions.reduce<ItemRevision | undefined>(
      (latest, revision) => revision.k === 'r' && (!latest || revision.v > latest.v) ? revision : latest,
      undefined,
    );
    if (!latestRemoval) return { before: null, after: null };

    const removedBase = readSnapshot<Record<string, unknown> | null>(
      `${prefix}:removed@${latestRemoval.v}`,
      () => reconstructRemovedSnapshot(revisions, latestRemoval.v),
    );
    if (!removedBase) return { before: null, after: null };
    const beforeRemovalRevisions = revisions.filter((revision) => revision.v < latestRemoval.v);
    if (entry.versionIndex > latestRemoval.v) return { before: null, after: null };
    if (revisionAtRelease) {
      return readSnapshot(`${prefix}:removed-pair@${entry.versionIndex}`, () =>
        reconstructRevisionPair(removedBase, beforeRemovalRevisions, entry.versionIndex),
      );
    }
    return {
      before: readSnapshot(`${prefix}:removed-revision@${entry.versionIndex - 1}`, () =>
        reconstructRevisionSnapshot(
          removedBase,
          beforeRemovalRevisions,
          entry.versionIndex - 1,
        ),
      ),
      after:
        entry.versionIndex === latestRemoval.v
          ? null
          : readSnapshot(`${prefix}:removed-revision@${entry.versionIndex}`, () =>
              reconstructRevisionSnapshot(
                removedBase,
                beforeRemovalRevisions,
                entry.versionIndex,
              ),
            ),
    };
  }, [archiveFailed, definition, entry.hash, entry.table, entry.versionIndex, loading, readSnapshot, revisions]);

  const showReleaseContext = overviewVersionIndex != null && overviewVersionIndex !== entry.versionIndex;
  const hasSnapshots = snapshots.before !== null || snapshots.after !== null;
  const currentFallback = archiveFailed ? definition?.data : undefined;
  const archiveError = archiveLoad.status === 'error'
    ? ['Archived revisions could not load.', archiveLoad.message, currentFallback ? 'Showing the current definition.' : '']
        .filter(Boolean).join(' ')
    : null;
  const definitionError = definitionLoad.status === 'error'
    ? ['Live definition could not load.', definitionLoad.message].filter(Boolean).join(' ')
    : null;
  const messages = [archiveError, !hasSnapshots ? definitionError : null].filter(Boolean);
  const loadingMessage = definitionLoad.status === 'loading' && archiveLoad.status === 'loading'
    ? 'Loading live definition and archived revisions…'
    : definitionLoad.status === 'loading'
      ? `${archiveLoad.status === 'ready' ? 'Archived revisions loaded. ' : ''}Loading live definition…`
      : `${definitionLoad.status === 'ready' ? 'Live definition loaded. ' : ''}Loading archived revisions…`;
  const notices = messages.map((message) => (
    <div key={message} className={styles.historyNotice} role="status">{message}</div>
  ));
  const treeData = currentFallback ?? (isRecord(snapshots.after) ? snapshots.after : {});
  const resolvedRefs = definition?.resolvedRefs ?? {};
  const displayProperties = definition?.data.displayProperties;
  const displayIcon =
    isRecord(displayProperties) && typeof displayProperties.icon === 'string'
      ? displayProperties.icon
      : undefined;
  const handleNavigateRef = useCallback(
    (ref: DefinitionRef) => onNavigateExplorer(ref.table, ref.hash),
    [onNavigateExplorer],
  );
  const entryModeToggle = currentFallback ? undefined : <EntryModeToggle />;

  return (
    <div className={styles.entryPanel}>
      <header className={styles.entryHeader}>
        <BungieIcon icon={entry.icon || displayIcon} size={48} />
        <div className={styles.entryTitle}>
          <span className={styles.eyebrow}>{friendlyTableName(entry.table)} · {entry.hash}</span>
          <h2>{entry.name}</h2>
          <span
            className={`${styles.entryVersionLine} ${showReleaseContext ? styles.entryVersionLineOtherRelease : ''}`}
            title={entry.version ? `Manifest build ${entry.version}` : undefined}
          >
            <time dateTime={entry.date}>{formatDate(entry.date)}</time>
            {entry.version && <span className={styles.entryVersionBuild}> · {entry.version}</span>}
          </span>
        </div>
        <KindBadge kind={entry.kind} />
        <button
          type="button"
          className={styles.openExplorer}
          onClick={() => onNavigateExplorer(entry.table, entry.hash)}
          onMouseDown={preventMiddleClickAutoScroll}
          onAuxClick={(event) =>
            activateOnMiddleClick(event, () =>
              onNavigateExplorer(entry.table, entry.hash),
            )
          }
        >
          <ExternalLinkIcon size={13} />
          Open in Explorer
        </button>
      </header>

      {loading ? (
        <div className={styles.entryState} role="status">
          <span>{loadingMessage}</span>
          {messages.map((message) => <span key={message}>{message}</span>)}
        </div>
      ) : !hasSnapshots && !currentFallback ? (
        <div className={styles.entryState} role="status">
          <strong>Entry diff unavailable</strong>
          {messages.length > 0
            ? messages.map((message) => <span key={message}>{message}</span>)
            : <span>The definition could not be reconstructed from the current manifest or archived revisions.</span>}
        </div>
      ) : !currentFallback && mode === 'diff' ? (
        <div className={`${styles.entryContent} ${styles.entryContentDiff}`}>
          {notices}
          <Suspense fallback={<div className={styles.entryState}>Loading diff viewer…</div>}>
            <JsonDiffView
              before={snapshots.before}
              after={snapshots.after}
              defaultLayout="split"
              layout={diffLayout}
              onLayoutChange={setDiffLayout}
              toolbarLeading={entryModeToggle}
              onCopy={copyText}
              downloadFilename={`${entry.name}-${entry.hash}-rev-${entry.versionIndex}.json`}
            />
          </Suspense>
        </div>
      ) : (
        <div className={styles.entryContent}>
          {notices}
          <JsonTree
            key={`${entry.key}:${entry.versionIndex}`}
            table={entry.table}
            data={treeData}
            resolvedRefs={resolvedRefs}
            onNavigateRef={handleNavigateRef}
            onCopy={(text) => copyText(text)}
            imageScaling={imageScaling}
            initialExpanded={jsonExpanded}
            onExpandedChange={handleJsonExpandedChange}
            initialExpandMode={jsonExpandMode}
            onExpandModeChange={handleJsonExpandModeChange}
            embedded
            diffBefore={currentFallback ? undefined : snapshots.before}
            hideSearch
            toolbarLeading={entryModeToggle}
          />
        </div>
      )}
    </div>
  );
});

const EntryModeToggle = memo(function EntryModeToggle(): ReactNode {
  const mode = useSettingsStore((state) => state.historyEntryViewMode);
  const setMode = useSettingsStore((state) => state.setHistoryEntryViewMode);
  return (
    <div className={styles.entryModes} role="group" aria-label="Entry view">
      {(['diff', 'formatted'] as const).map((view) => (
        <button
          type="button"
          key={view}
          aria-pressed={mode === view}
          className={mode === view ? styles.entryModeActive : styles.entryMode}
          onClick={() => setMode(view)}
        >
          {view === 'diff' ? 'Diff' : 'Formatted'}
        </button>
      ))}
    </div>
  );
});

function HistoryEntryTabs({
  tabs,
  activeKey,
  onSelectEntry,
  onCloseEntry,
}: {
  tabs: ChangedEntry[];
  activeKey: string | null;
  onSelectEntry: (key: string) => void;
  onCloseEntry: (key: string) => void;
}): ReactNode {
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const activeTabRef = useRef<HTMLDivElement | null>(null);
  const nameCounts = new Map<string, number>();
  const releaseCounts = new Map<string, Set<number>>();
  for (const entry of tabs) {
    nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
    const versions = releaseCounts.get(entry.name) ?? new Set<number>();
    versions.add(entry.versionIndex);
    releaseCounts.set(entry.name, versions);
  }

  useLayoutEffect(() => {
    const scrollActiveTab = (): void => {
      const container = tabsRef.current;
      const tab = activeTabRef.current;
      if (container && tab) scrollTabIntoView(container, tab);
    };
    scrollActiveTab();

    if (typeof window.requestAnimationFrame === 'function') {
      const frame = window.requestAnimationFrame(scrollActiveTab);
      return () => window.cancelAnimationFrame(frame);
    }

    const timer = window.setTimeout(scrollActiveTab, 0);
    return () => window.clearTimeout(timer);
  }, [activeKey, tabs.length]);

  return (
    <div
      className={styles.entryTabs}
      ref={tabsRef}
      role="tablist"
      aria-label="History entry diffs"
    >
      {tabs.map((entry) => {
        const tableAndHash = `${entry.table}:${entry.hash}`;
        const sharedName = (nameCounts.get(entry.name) ?? 0) > 1;
        const acrossReleases = (releaseCounts.get(entry.name)?.size ?? 0) > 1;
        return (
          <div
            ref={activeKey === entry.key ? activeTabRef : undefined}
            className={
              activeKey === entry.key
                ? `${styles.entryTab} ${styles.entryTabActive}`
                : styles.entryTab
            }
            key={entry.key}
            onMouseDown={preventMiddleClickAutoScroll}
            onAuxClick={(event) => {
              if (event.button === 1) {
                event.preventDefault();
                event.stopPropagation();
                onCloseEntry(entry.key);
              }
            }}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeKey === entry.key}
              aria-label={`${entry.name}, ${entry.table}, hash ${entry.hash}${acrossReleases ? `, ${formatDate(entry.date)}` : ''}`}
              className={styles.entryTabSelect}
              onClick={() => onSelectEntry(entry.key)}
              title={`${entry.name} (${tableAndHash}) · ${formatDate(entry.date)}`}
            >
              <BungieIcon icon={entry.icon} size={19} />
              <span>{entry.name}</span>
              {sharedName && (
                <span className={styles.entryTabCategory}>
                  {getShortTableName(entry.table)}
                </span>
              )}
              {acrossReleases && (
                <span className={styles.entryTabDate}>{formatDate(entry.date)}</span>
              )}
            </button>
            <button
              type="button"
              className={styles.closeEntryTab}
              aria-label={`Close ${entry.name} history tab`}
              onClick={() => onCloseEntry(entry.key)}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

export const ManifestHistoryPage = memo(function ManifestHistoryPage({
  versionIndex,
  onSelectVersion,
  onNavigateExplorer,
  ensureManifestInitialized,
}: ManifestHistoryPageProps): ReactNode {
  const [index, setIndex] = useState<HistoryManifestIndex | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [release, setRelease] = useState<ManifestReleaseSummary | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [releaseLoading, setReleaseLoading] = useState(false);
  const lastVersionIndex = useHistoryWorkspaceStore((state) => state.lastVersionIndex);
  const setLastVersionIndex = useHistoryWorkspaceStore((state) => state.setLastVersionIndex);
  const tabs = useHistoryWorkspaceStore((state) => state.tabs);
  const activeKey = useHistoryWorkspaceStore((state) => state.activeKey);
  const setWorkspaceTabs = useHistoryWorkspaceStore((state) => state.setTabs);
  const isInspectorOpen = useHistoryWorkspaceStore(
    (state) => state.isInspectorOpen,
  );
  const setInspectorOpen = useHistoryWorkspaceStore(
    (state) => state.setInspectorOpen,
  );
  const inspectorMaximized = useHistoryWorkspaceStore(
    (state) => state.inspectorMaximized,
  );
  const setInspectorMaximized = useHistoryWorkspaceStore(
    (state) => state.setInspectorMaximized,
  );
  const overviewWidth = useHistoryWorkspaceStore((state) => state.overviewWidth);
  const setOverviewWidth = useHistoryWorkspaceStore((state) => state.setOverviewWidth);
  const tabState = { tabs, activeKey };
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const [isMobile, setIsMobile] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 700px)').matches,
  );
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const overviewPaneRef = useRef<HTMLElement | null>(null);
  const resizeStartRef = useRef<{ x: number; width: number } | null>(null);
  // Keyed by workspace tab key so closing and reopening a tab (or flipping it
  // between Diff and Formatted) restores the tree's expansion state.
  const entryJsonStatesRef = useRef<Map<string, EntryJsonState>>(new Map());
  const getEntryJsonState = useCallback(
    (key: string): EntryJsonState | undefined => entryJsonStatesRef.current.get(key),
    [],
  );
  const saveEntryJsonState = useCallback(
    (key: string, patch: Partial<EntryJsonState>): void => {
      const current = entryJsonStatesRef.current.get(key) ?? EMPTY_ENTRY_JSON_STATE;
      entryJsonStatesRef.current.set(key, { ...current, ...patch });
    },
    [],
  );

  const versions = useMemo(
    () => [...(index?.versions ?? [])].sort((a, b) => b.i - a.i),
    [index],
  );
  const activeVersionIndex =
    versions.find((version) => version.i === versionIndex)?.i ??
    (versionIndex === null
      ? versions.find((version) => version.i === lastVersionIndex)?.i
      : undefined) ??
    versions[0]?.i ??
    null;
  const activeVersion = versions.find((version) => version.i === activeVersionIndex) ?? null;
  const activeVersionPosition = versions.findIndex((version) => version.i === activeVersionIndex);
  const olderVersion = versions[activeVersionPosition + 1] ?? null;
  const newerVersion = activeVersionPosition > 0 ? versions[activeVersionPosition - 1] : null;
  const latestIndex = versions.reduce((maximum, version) => Math.max(maximum, version.i), 0);
  const historyRevision = getHistoryRevision(index);
  const minOverviewWidth = Math.min(352, workspaceWidth * 0.38);
  const maxOverviewWidth = Math.max(
    minOverviewWidth,
    Math.min(workspaceWidth * 0.65, workspaceWidth - 328),
  );
  const effectiveOverviewWidth =
    overviewWidth === null
      ? workspaceWidth * 0.42
      : Math.max(minOverviewWidth, Math.min(maxOverviewWidth, overviewWidth));

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width: 700px)');
    const update = (): void => setIsMobile(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    const isHere = (): boolean => /^\/history(\/|$)/.test(window.location.pathname);
    // Back from the Explorer mounts this page on a step that has a sheet.
    if (isHere() && readStep<HistoryStep>()?.sheet) restoreSheetStep();
    return onStep((event) => {
      if (!isHere()) return;
      if (event === 'moved') restoreSheetStep();
      else syncSheetStep();
    });
  }, []);

  const shownKey = isInspectorOpen ? activeKey : null;
  const lastShownKey = useRef(shownKey);
  useEffect(() => {
    const isKept = !isMobile && lastShownKey.current === shownKey;
    lastShownKey.current = shownKey;
    if (shownKey !== null) whenSettled(() => syncSheetStep(isKept));
  }, [isMobile, shownKey, versionIndex]);

  useEffect(() => {
    const workspace = workspaceRef.current;
    if (!workspace) return;
    const measure = (): void => setWorkspaceWidth(workspace.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(workspace);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  useEffect(() => {
    let active = true;
    void fetchHistoryVersionsIndex()
      .then((nextIndex) => {
        if (!active) return;
        setIndex(nextIndex);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadError(error instanceof Error ? error.message : 'Unable to load manifest history.');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (activeVersionIndex !== null) {
      setLastVersionIndex(activeVersionIndex);
    }
  }, [activeVersionIndex, setLastVersionIndex]);

  useEffect(() => {
    if (!versions.length) return;
    if (activeVersionIndex !== null && activeVersionIndex !== versionIndex) {
      onSelectVersion(activeVersionIndex, true);
    }
  }, [activeVersionIndex, onSelectVersion, versionIndex, versions.length]);

  useEffect(() => {
    if (activeVersionIndex === null || latestIndex === 0) return;
    let active = true;
    setRelease(null);
    setReleaseError(null);
    setReleaseLoading(true);
    void fetchManifestRelease(activeVersionIndex, latestIndex, historyRevision)
      .then((nextRelease) => {
        if (active) setRelease(nextRelease);
      })
      .catch((error: unknown) => {
        if (active) {
          setReleaseError(error instanceof Error ? error.message : 'Unable to load release changes.');
        }
      })
      .finally(() => {
        if (active) setReleaseLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeVersionIndex, historyRevision, latestIndex]);

  const openEntry = useCallback(
    (entry: ChangedEntry, focus = true) => {
      const alreadyOpen = tabs.some((tab) => tab.key === entry.key);
      setWorkspaceTabs(
        alreadyOpen ? tabs : [...tabs, entry],
        focus ? entry.key : activeKey ?? entry.key,
      );
      if (focus || !isMobile) setInspectorOpen(true);
    },
    [activeKey, isMobile, setInspectorOpen, setWorkspaceTabs, tabs],
  );

  const closeInspector = useCallback(() => {
    setInspectorOpen(false);
    whenSettled(() => {
      const { sheet, step = 0 } = readStep<HistoryStep>() ?? {};
      if (sheet?.releaseStep === step) replaceStep({});
      else if (sheet) travelBy(sheet.releaseStep - step);
    });
  }, [setInspectorOpen]);

  const closeEntry = useCallback(
    (key: string) => {
      const index = tabs.findIndex((entry) => entry.key === key);
      const nextTabs = tabs.filter((entry) => entry.key !== key);
      const nextActiveKey =
        activeKey === key ? nextTabs[Math.max(0, index - 1)]?.key ?? null : activeKey;
      setWorkspaceTabs(nextTabs, nextActiveKey);
      if (tabs.length <= 1) {
        closeInspector();
        setInspectorMaximized(false);
      }
    },
    [
      activeKey,
      closeInspector,
      setInspectorMaximized,
      setWorkspaceTabs,
      tabs,
    ],
  );

  const selectEntryTab = useCallback(
    (key: string) => {
      setWorkspaceTabs(tabs, key);
      setInspectorOpen(true);
    },
    [setInspectorOpen, setWorkspaceTabs, tabs],
  );

  const isInspectorShown = tabs.length > 0 && isInspectorOpen;
  const isOverviewHidden = isInspectorShown && (isMobile || inspectorMaximized);
  const openTabs = tabs.length > 0 ? (
    <OpenTabs
      tabs={tabs.map((entry) => ({
        id: entry.key,
        label: entry.name,
        detail: `${getShortTableName(entry.table)} · ${entry.hash} · ${formatDate(entry.date)}`,
        icon: <BungieIcon icon={entry.icon} size={28} />,
        isCurrent: entry.key === activeKey,
      }))}
      variant="counter"
      onSelect={selectEntryTab}
      onClose={closeEntry}
      onCloseOthers={() => setWorkspaceTabs(tabs.filter((entry) => entry.key === activeKey), activeKey)}
      onCloseAll={() => {
        setWorkspaceTabs([], null);
        closeInspector();
      }}
    />
  ) : null;

  const toggleInspectorMaximized = useCallback(() => {
    setInspectorMaximized(!inspectorMaximized);
  }, [inspectorMaximized, setInspectorMaximized]);

  const handleResizePointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const currentWidth =
      overviewPaneRef.current?.getBoundingClientRect().width ??
      workspaceRef.current?.getBoundingClientRect().width ?? 0;
    resizeStartRef.current = { x: event.clientX, width: currentWidth };
  }, []);

  const handleResizePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const start = resizeStartRef.current;
      if (!start) return;
      const proposed = start.width + event.clientX - start.x;
      setOverviewWidth(
        Math.max(minOverviewWidth, Math.min(maxOverviewWidth, proposed)),
      );
    },
    [maxOverviewWidth, minOverviewWidth, setOverviewWidth],
  );

  const handleResizePointerUp = useCallback(() => {
    resizeStartRef.current = null;
  }, []);

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const step = event.shiftKey ? 32 : 8;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const currentWidth = overviewWidth ?? effectiveOverviewWidth;
      const delta = event.key === 'ArrowRight' ? step : -step;
      setOverviewWidth(
        Math.max(minOverviewWidth, Math.min(maxOverviewWidth, currentWidth + delta)),
      );
    },
    [
      effectiveOverviewWidth,
      maxOverviewWidth,
      minOverviewWidth,
      overviewWidth,
      setOverviewWidth,
    ],
  );

  const versionOptions = useMemo(
    () =>
      versions.map((version) => {
        const releaseName = resolveManifestReleaseName(version.date);
        const patchNote = resolveManifestPatchNote(version.date);
        const buildLabel = version.version ?? version.id;
        const optionLabel =
          patchNote || releaseName
            ? [formatDate(version.date), patchNote?.label, releaseName]
                .filter(Boolean)
                .join(' · ')
            : `${formatDate(version.date)} · ${buildLabel}`;
        const counts = version.counts;
        const countRows = [
          { key: 'a', label: 'add', count: counts?.a ?? version.added ?? 0 },
          { key: 'm', label: 'mod', count: counts?.m ?? version.modified ?? 0 },
          { key: 'r', label: 'rem', count: counts?.r ?? version.removed ?? 0 },
        ] as const;
        return {
          value: String(version.i),
          label: optionLabel,
          keywords: [
            formatDate(version.date),
            version.date,
            version.version ?? '',
            version.id,
            version.i,
            manifestReleaseSearchTerms(version.date),
            manifestPatchNoteSearchTerms(version.date),
          ].join(' '),
          title: [
            formatDate(version.date),
            patchNote?.label,
            releaseName,
            `Bungie version ${buildLabel}`,
          ].filter(Boolean).join(' · '),
          renderOption: () => (
            <div className={styles.versionOption}>
              <span className={styles.versionOptionTop}>
                <span className={styles.versionOptionDate}>{formatDate(version.date)}</span>
                {releaseName && (
                  <span className={styles.versionOptionRelease}>{releaseName}</span>
                )}
                {patchNote && (
                  <span className={styles.versionOptionPatch}>{patchNote.label}</span>
                )}
                <span className={styles.versionOptionCounts}>
                  {countRows.map(({ key, label, count }) =>
                    count > 0 ? (
                      <span
                        className={`${styles.versionOptionCount} ${styles[`versionOptionCount${key.toUpperCase()}`]}`}
                        key={key}
                      >
                        {formatCount(count)} {label}
                      </span>
                    ) : null,
                  )}
                </span>
              </span>
              <span className={styles.versionOptionBuild}>
                {version.version ?? version.id}
              </span>
            </div>
          ),
        };
      }),
    [versions],
  );

  return (
    <section className={styles.historyPage} aria-label="Manifest history explorer">
      <main
        className={styles.historyWorkspace}
        ref={workspaceRef}
        data-mobile-inspector-open={isMobile && isInspectorShown ? 'true' : undefined}
      >
        <section
          ref={overviewPaneRef}
          className={
            isInspectorShown
              ? styles.overviewPane
              : `${styles.overviewPane} ${styles.overviewPaneFull}`
          }
          hidden={isOverviewHidden}
          style={
            !isMobile && isInspectorShown && !inspectorMaximized
              ? ({ '--history-overview-width': `${effectiveOverviewWidth}px` } as CSSProperties)
              : undefined
          }
          aria-label="Release changes"
        >
          <header className={styles.versionPickerBar}>
            <div className={styles.versionPickerGroup}>
              <button
                type="button"
                className={styles.versionStep}
                onClick={() => olderVersion && onSelectVersion(olderVersion.i)}
                disabled={!olderVersion}
                aria-label="Older release"
                title={olderVersion ? formatDate(olderVersion.date) : 'Oldest archived release'}
              >
                <ChevronLeftIcon size={15} />
              </button>
              <Select
                className={styles.versionSelect}
                value={String(activeVersionIndex ?? '')}
                onChange={(value) => onSelectVersion(Number(value))}
                options={versionOptions}
                searchable
                maxPopupWidth="34rem"
                searchPlaceholder="Search updates, releases, dates, or builds..."
                aria-label="Select manifest version"
                title={
                  versionOptions.find((option) => option.value === String(activeVersionIndex))
                    ?.title ?? 'Select manifest version'
                }
              />
              <button
                type="button"
                className={styles.versionStep}
                onClick={() => newerVersion && onSelectVersion(newerVersion.i)}
                disabled={!newerVersion}
                aria-label="Newer release"
                title={newerVersion ? formatDate(newerVersion.date) : 'Latest archived release'}
              >
                <ChevronRightIcon size={15} />
              </button>
            </div>
            {isInspectorShown ? null : openTabs}
          </header>
          <div className={styles.overviewContent}>
            {loadError ? (
              <div className={styles.pageState} role="alert">{loadError}</div>
            ) : !index ? (
              <div className={styles.pageState}>Loading archived manifest versions…</div>
            ) : releaseLoading ? (
              <div className={styles.pageState}>
                Loading changes for {activeVersion ? versionLabel(activeVersion) : 'selected version'}…
              </div>
            ) : releaseError ? (
              <div className={styles.pageState} role="alert">
                <strong>Release changes unavailable</strong>
                <span>{releaseError}</span>
              </div>
            ) : release ? (
              <ReleaseOverview
                key={release.v}
                release={release}
                activeVersion={activeVersion}
                onOpenEntry={openEntry}
                activeKey={tabState.activeKey}
                isActive={!isOverviewHidden}
              />
            ) : (
              <div className={styles.pageState}>Choose a manifest version to explore.</div>
            )}
          </div>
        </section>
        {isInspectorShown && !isMobile && !inspectorMaximized && (
          <div
            className={styles.resizeHandle}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize release changes pane"
            aria-valuemin={Math.round(minOverviewWidth)}
            aria-valuemax={Math.round(maxOverviewWidth)}
            aria-valuenow={Math.round(effectiveOverviewWidth)}
            tabIndex={0}
            onPointerDown={handleResizePointerDown}
            onPointerMove={handleResizePointerMove}
            onPointerUp={handleResizePointerUp}
            onKeyDown={handleResizeKeyDown}
          />
        )}
        {tabState.tabs.length > 0 && (
          <section
            hidden={!isInspectorShown}
            className={[
              styles.entryInspector,
              !isMobile && inspectorMaximized ? styles.entryInspectorMaximized : '',
              isMobile && isInspectorShown ? styles.entryInspectorMobileOpen : '',
            ].filter(Boolean).join(' ')}
            aria-label="History diff inspector"
          >
            <header className={styles.inspectorBar}>
              {isMobile && isInspectorShown && (
                <button
                  type="button"
                  className={styles.mobileBackButton}
                  onClick={closeInspector}
                  aria-label="Back to release changes"
                  title="Back to release changes"
                >
                  <ArrowLeftIcon size={15} />
                  <span>Changes</span>
                </button>
              )}
              {isMobile ? (isInspectorShown ? openTabs : null) : (
                <HistoryEntryTabs
                  tabs={tabState.tabs}
                  activeKey={tabState.activeKey}
                  onSelectEntry={selectEntryTab}
                  onCloseEntry={closeEntry}
                />
              )}
              {!isMobile && (
                <button
                  type="button"
                  className={styles.maximizeButton}
                  onClick={toggleInspectorMaximized}
                  aria-label={inspectorMaximized ? 'Restore split view' : 'Maximize inspector'}
                  title={inspectorMaximized ? 'Restore split view' : 'Maximize inspector'}
                >
                  {inspectorMaximized ? <MinimizeIcon size={14} /> : <MaximizeIcon size={14} />}
                </button>
              )}
            </header>
            <div className={styles.diffPanels}>
              {tabState.tabs.map((entry) => (
                <div
                  className={styles.diffPanelSlot}
                  hidden={tabState.activeKey !== entry.key}
                  key={entry.key}
                  role="tabpanel"
                >
                  <EntryDiffPanel
                    entry={entry}
                    overviewVersionIndex={activeVersionIndex}
                    onNavigateExplorer={onNavigateExplorer}
                    ensureManifestInitialized={ensureManifestInitialized}
                    initialJsonState={getEntryJsonState(entry.key)}
                    onJsonStateChange={saveEntryJsonState}
                  />
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </section>
  );
});
