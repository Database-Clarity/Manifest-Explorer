import { create } from 'zustand';
import type {
  DefinitionRef,
  FilterCatalog,
  InspectorTab,
  ManifestStatus,
  ResolvedSummaryEntry,
  SearchFilters,
  SearchResponse,
  SearchResultGroup,
  SearchResultItem,
  TableStatus,
  UnnamedMode,
} from '../types/manifest';
import { hasPositiveTableScopeInQuery } from '../manifest/query';
import { ARTIFACT_PERKS_TABLE, TABLE_METADATA, getShortTableName } from '../manifest/tables';
import { parseVersionIndexParam } from '../manifest/versionOptions';
import { stripDeepSearchPrefix } from '../utils/queryTokens';
import { readSession, writeSession } from '../utils/sessionJson';
import { useDiffBucketStore } from './diffBucket';

export type NoticeTone = 'info' | 'warn' | 'danger';

export interface AppNotice {
  id: string;
  tone: NoticeTone;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
}

export type NoticeInput = Omit<AppNotice, 'id'> & { id?: string };

/**
 * Toolbar-wide expansion state for the Formatted JSON tree. `expand` and
 * `collapse` are sticky modes: they apply to every node (and disable array
 * chunking for `expand`) until the next manual toggle overrides a path.
 */
export type JsonExpandMode = 'default' | 'expand' | 'collapse';

/**
 * One point in a tab's back/forward history timeline, preserving both display
 * identity and view state (active sub-tab, scroll positions, JSON filter &
 * expanded nodes).
 */
export interface TabHistoryEntry {
  table: string;
  hash: number;
  /** Resolved human display name (overrides Table:Hash everywhere). */
  label?: string;
  icon?: string;
  /** True when the same unsigned hash appears in multiple manifest tables/categories. */
  hasCoTables?: boolean;
  activeTab: InspectorTab;
  scrollByTab: Partial<Record<InspectorTab, number>>;
  jsonFilter?: string;
  jsonExpanded?: Record<string, boolean>;
  /** Persisted Expand all / Collapse all toolbar mode. */
  jsonExpandMode?: JsonExpandMode;
}

export interface InspectorSession {
  id: string;
  history: TabHistoryEntry[];
  historyIndex: number;
}

export interface AppliedSearch {
  query: string;
  table: string;
  deepSearch: boolean;
}

const EMPTY_COLLAPSED_GROUPS: Record<string, true> = Object.freeze({});

/** Optional overrides for the explorer's hash-URL builders. */
export interface HashUrlOptions {
  /**
   * Override the archived version index embedded as the `v` query parameter.
   * Omitted → use the store's `selectedVersionIndex`; explicit `null` → build
   * a Live URL with `v` removed entirely.
   */
  selectedVersionIndex?: number | null;
  /** Leave the open entries out, for a URL that opens the results list. */
  isSearchOnly?: boolean;
}

/** The parts of a search that a URL and a browser history step carry. */
export interface SearchView {
  query: string;
  deepSearch: boolean;
  table: string;
  unnamedMode: UnnamedMode;
}

export interface ExplorerState {
  query: string;
  deepSearch: boolean;
  filters: SearchFilters;
  manifestStatus: ManifestStatus;
  tables: TableStatus[];
  filterCatalog: FilterCatalog;
  results: SearchResultItem[];
  totalMatches: number;
  searchDurationMs: number;
  scopeEntryCount: number;
  hiddenUnnamedCount: number;
  hiddenUnnamedMatchCount?: number;
  deepSearchCoverage?: SearchResponse['deepSearchCoverage'];
  appliedSearch: AppliedSearch | null;
  resultGroups: SearchResultGroup[];
  collapsedResultGroups: Record<string, true>;
  versionDates: number[];
  entryDatesStatus: 'idle' | 'loading' | 'ready' | 'unavailable';
  searching: boolean;
  deepScanRunning: boolean;
  selectedResultIndex: number;
  /**
   * Archived manifest version pinned to this session, persisted as the `v`
   * hash-URL query parameter. `null` means the Live manifest and keeps every
   * generated URL identical to before version selection existed.
   */
  selectedVersionIndex: number | null;

  sessions: InspectorSession[];
  activeSessionIndex: number;
  /** Active tab's full history + future timeline. */
  history: TabHistoryEntry[];
  historyIndex: number;
  activeTab: InspectorTab;
  /** The open tabs are on screen. If not, the results list is there alone and the tabs wait. */
  isInspectorOpen: boolean;
  inspectorMaximized: boolean;

  notices: AppNotice[];

  setQuery: (query: string) => void;
  setDeepSearch: (enabled: boolean) => void;
  disableDeepSearch: () => void;
  toggleDeepSearch: () => void;
  setFilters: (filters: Partial<SearchFilters>) => void;
  resetFilters: () => void;
  setTableFilter: (table: string) => void;
  restoreSearch: (search: SearchView) => void;
  setSearchResults: (
    items: SearchResultItem[],
    totalMatches: number,
    durationMs: number,
    preserveCursor?: boolean,
    hiddenUnnamedCount?: number,
    scopeEntryCount?: number,
    resultGroups?: SearchResultGroup[],
    versionDates?: number[],
    entryDatesStatus?: 'idle' | 'loading' | 'ready' | 'unavailable',
    metadata?: Pick<SearchResponse, 'hiddenUnnamedMatchCount' | 'deepSearchCoverage'> & {
      appliedSearch: AppliedSearch;
    },
  ) => void;
  setSearching: (searching: boolean, deepScanRunning?: boolean) => void;
  setManifestStatus: (status: Partial<ManifestStatus>) => void;
  setTables: (tables: TableStatus[]) => void;
  setFilterCatalog: (catalog: FilterCatalog) => void;
  setSelectedResultIndex: (index: number) => void;
  setSelectedVersionIndex: (versionIndex: number | null) => void;
  toggleResultGroup: (key: string) => void;
  setCollapsedResultGroups: (keys: Record<string, true>) => void;
  clearCollapsedResultGroups: () => void;

  /**
   * Navigate in-place within the active tab: pushes a fresh entry onto this
   * tab's history (trimming any forward branch beyond historyIndex) and opens
   * the new entry on the Pretty tab. Preserves the prior entry's saved state.
   */
  navigateInTab: (ref: DefinitionRef, jsonFilter?: string, tab?: InspectorTab) => void;
  /**
   * Always open in a new tab (or focus an existing tab already showing that
   * exact definition) on the Pretty tab, unless `tab` names another one.
   */
  openInNewTab: (
    ref: DefinitionRef,
    focus?: boolean,
    jsonFilter?: string,
    tab?: InspectorTab,
  ) => void;
  switchSession: (index: number) => void;
  closeSession: (index: number) => void;
  closeOtherSessions: (index: number) => void;
  toggleInspectorMaximized: () => void;

  /** Step backward / forward / jump directly inside the active tab's history+future timeline without discarding future entries. */
  navigateBack: () => boolean;
  navigateForward: () => boolean;
  jumpToHistoryIndex: (index: number) => boolean;
  restoreHistoryPoint: (sessionId: string, targetHistoryIndex: number) => boolean;

  /** Persist per-entry view state & resolved display metadata. */
  setActiveTab: (tab: InspectorTab) => void;
  getEntryScroll: (tab: InspectorTab) => number;
  saveEntryScroll: (tab: InspectorTab, scrollTop: number) => void;
  saveEntryJsonState: (patch: {
    jsonFilter?: string;
    jsonExpanded?: Record<string, boolean>;
    jsonExpandMode?: JsonExpandMode;
  }) => void;
  updateEntryMeta: (
    table: string,
    hash: number,
    meta: { label?: string; icon?: string; hasCoTables?: boolean },
  ) => void;
  hydrateEntrySummaries: (summaries: Record<string, ResolvedSummaryEntry>) => void;

  closeInspector: () => void;
  setInspectorOpen: (open: boolean) => void;

  pushNotice: (notice: NoticeInput) => void;
  dismissNotice: (id: string) => void;

  hydrateFromHashUrl: (hashPath: string) => void;
  buildHashUrl: (options?: HashUrlOptions) => string;
  buildTabGroupShareUrl: (options?: HashUrlOptions) => string;
}

export const DEFAULT_MANIFEST_STATUS: ManifestStatus = {
  phase: 'idle',
  version: '',
  versionSignature: '',
  locale: 'en',
  fromCache: false,
  loadedTableCount: 0,
  totalTableCount: 0,
  indexedEntryCount: 0,
};

export function createDefaultFilters(): SearchFilters {
  return {
    table: 'all',
    tierTypes: [],
    damageTypes: [],
    classTypes: [],
    itemTypes: [],
    itemCategoryHashes: [],
    includeUnnamed: false,
    unnamedMode: 'auto',
    onlyRedacted: false,
  };
}

/**
 * Hard cap on simultaneously visible notices. Rapid actions (e.g. tapping
 * several result rows into the Diff bucket) must never stack a wall of cards
 * over the content the user is interacting with.
 */
export const MAX_VISIBLE_NOTICES = 2;

const NOTICE_TIMEOUTS: Record<NoticeTone, number> = {
  info: 3200,
  warn: 6000,
  danger: 6000,
};

const NOTICE_TIMERS = new Map<string, ReturnType<typeof setTimeout>>();
let noticeCounter = 0;
let sessionCounter = 0;
const ENTRY_SCROLL_BY_TAB = new Map<
  string,
  Partial<Record<InspectorTab, number>>
>();

function entryScrollKey(sessionId: string, historyIndex: number): string {
  return `${sessionId}:${historyIndex}`;
}

function clearSessionEntryScroll(sessionId: string): void {
  const prefix = `${sessionId}:`;
  for (const key of ENTRY_SCROLL_BY_TAB.keys()) {
    if (key.startsWith(prefix)) ENTRY_SCROLL_BY_TAB.delete(key);
  }
}

function clearAllEntryScroll(): void {
  ENTRY_SCROLL_BY_TAB.clear();
}

function clearForwardEntryScroll(sessionId: string, historyIndex: number): void {
  const prefix = `${sessionId}:`;
  for (const key of ENTRY_SCROLL_BY_TAB.keys()) {
    if (!key.startsWith(prefix)) continue;
    const entryIndex = Number(key.slice(prefix.length));
    if (Number.isInteger(entryIndex) && entryIndex > historyIndex) {
      ENTRY_SCROLL_BY_TAB.delete(key);
    }
  }
}

function createNoticeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  noticeCounter += 1;
  return `notice-${Date.now()}-${noticeCounter}`;
}

const CLOSED_TABS_KEY = 'clarity-manifest-explorer:closed-tabs';
/** Tabs the user closed, unlike those a new URL replaced. */
const closedSessionIds = new Set<string>(readSession<string[]>(CLOSED_TABS_KEY));

function markClosed(sessions: readonly InspectorSession[]): void {
  for (const { id } of sessions) closedSessionIds.add(id);
  writeSession(CLOSED_TABS_KEY, [...closedSessionIds].slice(-500));
}

export function wasSessionClosed(id: string): boolean {
  return closedSessionIds.has(id);
}

function createSessionId(): string {
  sessionCounter += 1;
  return `tab-${Date.now()}-${sessionCounter}`;
}

export function normalizeTableName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const lookup = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (lookup === 'artifactperks') {
    return ARTIFACT_PERKS_TABLE;
  }
  const tables = Object.keys(TABLE_METADATA);
  const exactTable = tables.find(
    (table) => table.toLowerCase().replace(/[^a-z0-9]/g, '') === lookup,
  );
  if (exactTable) {
    return exactTable;
  }

  const shortNameMatches = tables.filter(
    (table) =>
      getShortTableName(table).toLowerCase().replace(/[^a-z0-9]/g, '') === lookup,
  );
  const knownTable =
    shortNameMatches.find((table) => table !== 'DestinyInventoryItemLiteDefinition') ??
    shortNameMatches[0];
  if (knownTable) {
    return knownTable;
  }
  if (/^Destiny/i.test(trimmed)) {
    return trimmed;
  }
  if (/Definition$/i.test(trimmed)) {
    return `Destiny${trimmed}`;
  }
  return `Destiny${trimmed}Definition`;
}

function isKnownTableName(table: string): boolean {
  if (table === ARTIFACT_PERKS_TABLE) return true;
  return Object.prototype.hasOwnProperty.call(TABLE_METADATA, table);
}

export function shortTableName(name: string): string {
  if (!name.startsWith('Destiny')) {
    return name;
  }
  const rest = name.slice('Destiny'.length);
  return rest.endsWith('Definition') ? rest.slice(0, -'Definition'.length) : rest;
}

/** Address that opens one definition, in the given archived release if there is one. */
export function buildDefinitionUrl(
  ref: { table: string; hash: number },
  versionIndex: number | null = null,
): string {
  const url = `#/i/${encodeURIComponent(shortTableName(ref.table))}:${ref.hash}`;
  return versionIndex === null ? url : `${url}?v=${versionIndex}`;
}

export function fallbackEntryLabel(ref: { table: string; hash: number }): string {
  return `${shortTableName(ref.table)}:${ref.hash}`;
}

function createHistoryEntry(
  ref: DefinitionRef,
  jsonFilter?: string,
  activeTab: InspectorTab = 'pretty',
): TabHistoryEntry {
  const label = ref.label?.trim();
  return {
    table: ref.table,
    hash: ref.hash >>> 0,
    ...(label && label.length > 0 ? { label } : {}),
    ...(ref.icon ? { icon: ref.icon } : {}),
    activeTab,
    scrollByTab: {},
    ...(jsonFilter && jsonFilter.length > 0 ? { jsonFilter } : {}),
  };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parseRefSegment(segment: string): DefinitionRef | null {
  const colon = segment.lastIndexOf(':');
  if (colon <= 0 || colon === segment.length - 1) {
    return null;
  }

  const table = normalizeTableName(safeDecode(segment.slice(0, colon)));
  if (table.length === 0) {
    return null;
  }

  const hashText = safeDecode(segment.slice(colon + 1));
  if (!/^-?\d+$/.test(hashText)) {
    return null;
  }

  const hash = Number.parseInt(hashText, 10);
  if (!Number.isSafeInteger(hash)) {
    return null;
  }

  return { table, hash: hash >>> 0 };
}

function stripHash(hashPath: string): string {
  const marker = hashPath.indexOf('#');
  return marker >= 0 ? hashPath.slice(marker + 1) : hashPath;
}

function syncActiveSession(
  sessions: InspectorSession[],
  activeSessionIndex: number,
): {
  sessions: InspectorSession[];
  activeSessionIndex: number;
  history: TabHistoryEntry[];
  historyIndex: number;
  activeTab: InspectorTab;
} {
  if (sessions.length === 0 || activeSessionIndex < 0) {
    return {
      sessions,
      activeSessionIndex: -1,
      history: [],
      historyIndex: -1,
      activeTab: 'pretty',
    };
  }
  const clamped = Math.max(0, Math.min(activeSessionIndex, sessions.length - 1));
  const active = sessions[clamped]!;
  const current = active.history[active.historyIndex];
  return {
    sessions,
    activeSessionIndex: clamped,
    history: active.history,
    historyIndex: active.historyIndex,
    activeTab: current?.activeTab === 'diff' ? 'pretty' : current?.activeTab ?? 'pretty',
  };
}

export const useExplorerStore = create<ExplorerState>()((set, get) => ({
  query: '',
  deepSearch: false,
  filters: createDefaultFilters(),
  manifestStatus: DEFAULT_MANIFEST_STATUS,
  tables: [],
  filterCatalog: { categories: [] },
  results: [],
  totalMatches: 0,
  searchDurationMs: 0,
  scopeEntryCount: 0,
  hiddenUnnamedCount: 0,
  appliedSearch: null,
  resultGroups: [],
  collapsedResultGroups: EMPTY_COLLAPSED_GROUPS,
  versionDates: [],
  entryDatesStatus: 'idle',
  searching: false,
  deepScanRunning: false,
  selectedResultIndex: 0,
  selectedVersionIndex: null,

  sessions: [],
  activeSessionIndex: -1,
  history: [],
  historyIndex: -1,
  activeTab: 'pretty',
  isInspectorOpen: false,
  inspectorMaximized: false,

  notices: [],

  setQuery: (query) =>
    set((state) => (query === state.query ? state : { query })),

  setDeepSearch: (deepSearch) =>
    set((state) => ({
      deepSearch,
      selectedResultIndex: 0,
      ...(deepSearch !== state.deepSearch ? { collapsedResultGroups: EMPTY_COLLAPSED_GROUPS } : {}),
    })),

  disableDeepSearch: () =>
    set((state) => ({
      deepSearch: false,
      query: stripDeepSearchPrefix(state.query),
    })),

  toggleDeepSearch: () =>
    set((state) => ({
      deepSearch: !state.deepSearch,
      selectedResultIndex: 0,
      collapsedResultGroups: EMPTY_COLLAPSED_GROUPS,
    })),

  setFilters: (filters) =>
    set((state) => {
      const nextFilters = { ...state.filters, ...filters };
      if (filters.unnamedMode !== undefined) {
        nextFilters.includeUnnamed = filters.unnamedMode === 'always';
      } else if (filters.includeUnnamed !== undefined) {
        const currentlyTableScoped =
          state.filters.table !== 'all' || hasPositiveTableScopeInQuery(state.query);
        nextFilters.unnamedMode = filters.includeUnnamed
          ? 'always'
          : currentlyTableScoped
            ? 'never'
            : 'auto';
      }
      return {
        filters: nextFilters,
        selectedResultIndex: 0,
        collapsedResultGroups: EMPTY_COLLAPSED_GROUPS,
      };
    }),

  resetFilters: () =>
    set({
      filters: createDefaultFilters(),
      selectedResultIndex: 0,
      collapsedResultGroups: EMPTY_COLLAPSED_GROUPS,
    }),

  setTableFilter: (table) =>
    set((state) => {
      const resetUnnamedOverride = table === 'all' && state.filters.unnamedMode === 'never';
      return {
        filters: {
          ...state.filters,
          table,
          ...(resetUnnamedOverride ? { unnamedMode: 'auto' as const, includeUnnamed: false } : {}),
        },
        selectedResultIndex: 0,
        collapsedResultGroups: EMPTY_COLLAPSED_GROUPS,
      };
    }),

  restoreSearch: ({ query, deepSearch, table, unnamedMode }) =>
    set((state) => {
      const { filters } = state;
      if (query === state.query && deepSearch === state.deepSearch && table === filters.table &&
          unnamedMode === (filters.unnamedMode ?? 'auto')) return state;
      return {
        query,
        deepSearch,
        filters: { ...filters, table, unnamedMode, includeUnnamed: unnamedMode === 'always' },
        selectedResultIndex: 0,
        collapsedResultGroups: EMPTY_COLLAPSED_GROUPS,
      };
    }),

  setSearchResults: (
    items,
    totalMatches,
    durationMs,
    preserveCursor = false,
    hiddenUnnamedCount = 0,
    scopeEntryCount = 0,
    resultGroups = [],
    versionDates = [],
    entryDatesStatus = 'idle',
    metadata,
  ) =>
    set((state) => ({
      results: items,
      totalMatches: Math.max(0, totalMatches),
      searchDurationMs: Math.max(0, durationMs),
      hiddenUnnamedCount: Math.max(0, hiddenUnnamedCount),
      hiddenUnnamedMatchCount: metadata?.hiddenUnnamedMatchCount,
      deepSearchCoverage: metadata?.deepSearchCoverage,
      appliedSearch: metadata?.appliedSearch ?? state.appliedSearch,
      scopeEntryCount: Math.max(0, scopeEntryCount),
      resultGroups,
      versionDates,
      entryDatesStatus,
      searching: false,
      deepScanRunning: false,
      collapsedResultGroups: preserveCursor
        ? state.collapsedResultGroups
        : EMPTY_COLLAPSED_GROUPS,
      selectedResultIndex: preserveCursor
        ? Math.min(state.selectedResultIndex, Math.max(0, items.length - 1))
        : 0,
    })),

  setSearching: (searching, deepScanRunning = false) =>
    set((state) => searching === state.searching && deepScanRunning === state.deepScanRunning
      ? state
      : { searching, deepScanRunning }),

  setManifestStatus: (status) =>
    set((state) => ({
      manifestStatus: { ...state.manifestStatus, ...status },
    })),

  setTables: (tables) => set({ tables }),

  setFilterCatalog: (filterCatalog) => set({ filterCatalog }),

  setSelectedResultIndex: (index) =>
    set((state) => {
      if (state.results.length === 0) {
        return { selectedResultIndex: 0 };
      }
      const clamped = Math.max(0, Math.min(index, state.results.length - 1));
      return { selectedResultIndex: clamped };
    }),

  setSelectedVersionIndex: (selectedVersionIndex) =>
    set((state) =>
      state.selectedVersionIndex === selectedVersionIndex
        ? state
        : { selectedVersionIndex },
    ),

  toggleResultGroup: (key) =>
    set((state) => {
      const next = { ...state.collapsedResultGroups };
      if (next[key]) {
        delete next[key];
      } else {
        next[key] = true;
      }
      return { collapsedResultGroups: next };
    }),

  setCollapsedResultGroups: (collapsedResultGroups) =>
    set({ collapsedResultGroups }),

  clearCollapsedResultGroups: () =>
    set((state) =>
      Object.keys(state.collapsedResultGroups).length > 0
        ? { collapsedResultGroups: EMPTY_COLLAPSED_GROUPS }
        : state,
    ),

  navigateInTab: (ref, jsonFilter, tab) => {
    useDiffBucketStore.getState().blurDiffTab();
    const state = get();
    const entry = createHistoryEntry(ref, jsonFilter, tab);

    if (state.activeSessionIndex < 0 || state.sessions.length === 0) {
      const session: InspectorSession = {
        id: createSessionId(),
        history: [entry],
        historyIndex: 0,
      };
      set({
        ...syncActiveSession([session], 0),
        isInspectorOpen: true,
      });
      return;
    }

    const active = state.sessions[state.activeSessionIndex]!;
    const current = active.history[active.historyIndex];

    if (current && current.table === entry.table && current.hash === entry.hash) {
      const nextHistory = active.history.map((item, idx) =>
        idx === active.historyIndex
          ? {
              ...item,
              label: entry.label ?? item.label,
              icon: entry.icon ?? item.icon,
              ...(jsonFilter !== undefined ? { jsonFilter } : {}),
            }
          : item,
      );
      const nextSessions = state.sessions.map((s, idx) =>
        idx === state.activeSessionIndex ? { ...s, history: nextHistory } : s,
      );
      set({
        ...syncActiveSession(nextSessions, state.activeSessionIndex),
        isInspectorOpen: true,
      });
      return;
    }

    const nextHistory = [...active.history.slice(0, active.historyIndex + 1), entry];
    clearForwardEntryScroll(active.id, active.historyIndex);
    const nextSessions = state.sessions.map((s, idx) =>
      idx === state.activeSessionIndex
        ? {
            ...s,
            history: nextHistory,
            historyIndex: nextHistory.length - 1,
          }
        : s,
    );
    set({
      ...syncActiveSession(nextSessions, state.activeSessionIndex),
      isInspectorOpen: true,
    });
  },

  openInNewTab: (ref, focus = true, jsonFilter, tab) => {
    useDiffBucketStore.getState().blurDiffTab();
    const state = get();
    const unsigned = ref.hash >>> 0;
    const existingIdx = state.sessions.findIndex((s) => {
      const cur = s.history[s.historyIndex];
      return cur !== undefined && cur.table === ref.table && cur.hash === unsigned;
    });

    if (existingIdx >= 0) {
      const nextSessions = state.sessions.map((s, idx) => {
        if (idx !== existingIdx) return s;
        const nextHistory = s.history.map((item, hIdx) =>
          hIdx === s.historyIndex
            ? {
                ...item,
                label: ref.label?.trim() || item.label,
                icon: ref.icon ?? item.icon,
                ...(jsonFilter !== undefined
                  ? { activeTab: 'pretty' as const, jsonFilter }
                  : {}),
              }
            : item,
        );
        return { ...s, history: nextHistory };
      });
      if (focus) {
        set({
          ...syncActiveSession(nextSessions, existingIdx),
          isInspectorOpen: true,
        });
      } else {
        set({ sessions: nextSessions });
      }
      return;
    }

    const session: InspectorSession = {
      id: createSessionId(),
      history: [createHistoryEntry(ref, jsonFilter, tab)],
      historyIndex: 0,
    };
    const nextSessions = [...state.sessions, session];
    const nextIndex =
      focus || state.activeSessionIndex < 0
        ? nextSessions.length - 1
        : state.activeSessionIndex;
    set({
      ...syncActiveSession(nextSessions, nextIndex),
      isInspectorOpen: focus ? true : state.isInspectorOpen,
    });
  },

  switchSession: (index) =>
    set((state) => {
      if (index < 0 || index >= state.sessions.length) {
        return {};
      }
      useDiffBucketStore.getState().blurDiffTab();
      return {
        ...syncActiveSession(state.sessions, index),
        isInspectorOpen: true,
      };
    }),

  closeSession: (index) => {
    let emptied = false;
    set((state) => {
      if (index < 0 || index >= state.sessions.length) {
        return {};
      }
      const closedSession = state.sessions[index];
      if (closedSession) {
        clearSessionEntryScroll(closedSession.id);
        markClosed([closedSession]);
      }
      const nextSessions = state.sessions.filter((_, idx) => idx !== index);
      if (nextSessions.length === 0) {
        emptied = true;
        return {
          ...syncActiveSession([], -1),
          isInspectorOpen: false,
          inspectorMaximized: false,
        };
      }
      let nextActive = state.activeSessionIndex;
      if (index < state.activeSessionIndex) {
        nextActive = state.activeSessionIndex - 1;
      } else if (index === state.activeSessionIndex) {
        nextActive = Math.min(index, nextSessions.length - 1);
      }
      return syncActiveSession(nextSessions, nextActive);
    });
    if (emptied && useDiffBucketStore.getState().diffTabOpen) {
      useDiffBucketStore.getState().focusDiffTab();
      set({ isInspectorOpen: true });
    }
  },

  closeOtherSessions: (index) =>
    set((state) => {
      const keep = state.sessions[index];
      if (!keep) {
        return {};
      }
      const closed = state.sessions.filter(({ id }) => id !== keep.id);
      for (const { id } of closed) clearSessionEntryScroll(id);
      markClosed(closed);
      return syncActiveSession([keep], 0);
    }),

  toggleInspectorMaximized: () =>
    set((state) => ({ inspectorMaximized: !state.inspectorMaximized })),

  navigateBack: () => {
    const state = get();
    if (state.activeSessionIndex < 0) {
      return false;
    }
    const active = state.sessions[state.activeSessionIndex];
    if (!active || active.historyIndex <= 0) {
      return false;
    }
    const nextIdx = active.historyIndex - 1;
    const nextSessions = state.sessions.map((s, idx) =>
      idx === state.activeSessionIndex ? { ...s, historyIndex: nextIdx } : s,
    );
    set(syncActiveSession(nextSessions, state.activeSessionIndex));
    return true;
  },

  navigateForward: () => {
    const state = get();
    if (state.activeSessionIndex < 0) {
      return false;
    }
    const active = state.sessions[state.activeSessionIndex];
    if (!active || active.historyIndex >= active.history.length - 1) {
      return false;
    }
    const nextIdx = active.historyIndex + 1;
    const nextSessions = state.sessions.map((s, idx) =>
      idx === state.activeSessionIndex ? { ...s, historyIndex: nextIdx } : s,
    );
    set(syncActiveSession(nextSessions, state.activeSessionIndex));
    return true;
  },

  jumpToHistoryIndex: (index) => {
    const state = get();
    if (state.activeSessionIndex < 0) {
      return false;
    }
    const active = state.sessions[state.activeSessionIndex];
    if (!active || index < 0 || index >= active.history.length) {
      return false;
    }
    if (index === active.historyIndex) {
      return false;
    }
    const nextSessions = state.sessions.map((s, idx) =>
      idx === state.activeSessionIndex ? { ...s, historyIndex: index } : s,
    );
    set({
      ...syncActiveSession(nextSessions, state.activeSessionIndex),
      isInspectorOpen: true,
    });
    return true;
  },

  restoreHistoryPoint: (sessionId, targetHistoryIndex) => {
    const state = get();
    const sIdx = state.sessions.findIndex((s) => s.id === sessionId);
    if (sIdx < 0) {
      return false;
    }
    const session = state.sessions[sIdx]!;
    if (targetHistoryIndex < 0 || targetHistoryIndex >= session.history.length) {
      return false;
    }
    const nextSessions = state.sessions.map((s, idx) =>
      idx === sIdx ? { ...s, historyIndex: targetHistoryIndex } : s,
    );
    set({
      ...syncActiveSession(nextSessions, sIdx),
      isInspectorOpen: true,
    });
    return true;
  },

  setActiveTab: (activeTab) =>
    set((state) => {
      useDiffBucketStore.getState().blurDiffTab();
      const safeActiveTab = activeTab === 'diff' ? 'pretty' : activeTab;
      if (state.activeSessionIndex < 0) {
        return { activeTab: safeActiveTab };
      }
      const nextSessions = state.sessions.map((s, idx) => {
        if (idx !== state.activeSessionIndex) return s;
        const nextHistory = s.history.map((item, hIdx) =>
          hIdx === s.historyIndex ? { ...item, activeTab: safeActiveTab } : item,
        );
        return { ...s, history: nextHistory };
      });
      return syncActiveSession(nextSessions, state.activeSessionIndex);
    }),

  getEntryScroll: (tab) => {
    const state = get();
    if (state.activeSessionIndex < 0) return 0;
    const active = state.sessions[state.activeSessionIndex];
    if (!active || active.historyIndex < 0) return 0;
    const key = entryScrollKey(active.id, active.historyIndex);
    return ENTRY_SCROLL_BY_TAB.get(key)?.[tab] ??
      active.history[active.historyIndex]?.scrollByTab[tab] ??
      0;
  },

  saveEntryScroll: (tab, scrollTop) => {
    const state = get();
    if (state.activeSessionIndex < 0) return;
    const active = state.sessions[state.activeSessionIndex];
    if (!active || active.historyIndex < 0) return;
    const current = active.history[active.historyIndex];
    if (!current) return;
    const rounded = Math.max(0, Math.round(scrollTop));
    const key = entryScrollKey(active.id, active.historyIndex);
    const offsets = ENTRY_SCROLL_BY_TAB.get(key) ?? {};
    if ((offsets[tab] ?? current.scrollByTab[tab] ?? 0) === rounded) return;
    ENTRY_SCROLL_BY_TAB.set(key, { ...offsets, [tab]: rounded });
  },

  saveEntryJsonState: (patch) =>
    set((state) => {
      if (state.activeSessionIndex < 0) return {};
      const active = state.sessions[state.activeSessionIndex];
      const current = active?.history[active.historyIndex];
      if (!active || !current) return {};

      const nextSessions = state.sessions.map((s, idx) => {
        if (idx !== state.activeSessionIndex) return s;
        const nextHistory = s.history.map((item, hIdx) =>
          hIdx === s.historyIndex
            ? {
                ...item,
                ...(patch.jsonFilter !== undefined ? { jsonFilter: patch.jsonFilter } : {}),
                ...(patch.jsonExpanded !== undefined
                  ? { jsonExpanded: patch.jsonExpanded }
                  : {}),
                ...(patch.jsonExpandMode !== undefined
                  ? { jsonExpandMode: patch.jsonExpandMode }
                  : {}),
              }
            : item,
        );
        return { ...s, history: nextHistory };
      });
      return syncActiveSession(nextSessions, state.activeSessionIndex);
    }),

  updateEntryMeta: (table, hash, meta) =>
    set((state) => {
      const unsigned = hash >>> 0;
      const trimmedLabel = meta.label?.trim();
      let changed = false;

      const nextSessions = state.sessions.map((s) => {
        let sessionChanged = false;
        const nextHistory = s.history.map((item) => {
          if (item.table !== table || item.hash !== unsigned) return item;
          const nextLabel = trimmedLabel && trimmedLabel.length > 0 ? trimmedLabel : item.label;
          const nextIcon = meta.icon ?? item.icon;
          const nextCo = meta.hasCoTables ?? item.hasCoTables;
          if (
            nextLabel === item.label &&
            nextIcon === item.icon &&
            nextCo === item.hasCoTables
          ) {
            return item;
          }
          sessionChanged = true;
          changed = true;
          return {
            ...item,
            ...(nextLabel ? { label: nextLabel } : {}),
            ...(nextIcon ? { icon: nextIcon } : {}),
            ...(nextCo !== undefined ? { hasCoTables: nextCo } : {}),
          };
        });
        return sessionChanged ? { ...s, history: nextHistory } : s;
      });

      if (!changed) return {};
      return syncActiveSession(nextSessions, state.activeSessionIndex);
    }),

  hydrateEntrySummaries: (summaries) =>
    set((state) => {
      let changed = false;
      const nextSessions = state.sessions.map((s) => {
        let sessionChanged = false;
        const nextHistory = s.history.map((item) => {
          const summary = summaries[`${item.table}:${item.hash}`];
          if (!summary) return item;
          const nextLabel = summary.name?.trim() || item.label;
          const nextIcon = summary.icon ?? item.icon;
          const nextCo = summary.hasCoTables ?? item.hasCoTables;
          if (
            nextLabel === item.label &&
            nextIcon === item.icon &&
            nextCo === item.hasCoTables
          ) {
            return item;
          }
          sessionChanged = true;
          changed = true;
          return {
            ...item,
            ...(nextLabel ? { label: nextLabel } : {}),
            ...(nextIcon ? { icon: nextIcon } : {}),
            ...(nextCo !== undefined ? { hasCoTables: nextCo } : {}),
          };
        });
        return sessionChanged ? { ...s, history: nextHistory } : s;
      });

      if (!changed) return {};
      return syncActiveSession(nextSessions, state.activeSessionIndex);
    }),

  closeInspector: () => {
    clearAllEntryScroll();
    markClosed(get().sessions);
    useDiffBucketStore.getState().closeDiffTab();
    set({
      sessions: [],
      activeSessionIndex: -1,
      history: [],
      historyIndex: -1,
      activeTab: 'pretty',
      isInspectorOpen: false,
      inspectorMaximized: false,
    });
  },

  setInspectorOpen: (isInspectorOpen) => set({ isInspectorOpen }),

  pushNotice: (notice) => {
    const id = notice.id ?? createNoticeId();
    const entry: AppNotice = { ...notice, id };

    const existingTimer = NOTICE_TIMERS.get(id);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
      NOTICE_TIMERS.delete(id);
    }

    set((state) => {
      const nextNotices = [...state.notices.filter((item) => item.id !== id), entry];
      if (nextNotices.length > MAX_VISIBLE_NOTICES) {
        const evicted = nextNotices.splice(0, nextNotices.length - MAX_VISIBLE_NOTICES);
        for (const noticeItem of evicted) {
          const evictedTimer = NOTICE_TIMERS.get(noticeItem.id);
          if (evictedTimer !== undefined) {
            clearTimeout(evictedTimer);
            NOTICE_TIMERS.delete(noticeItem.id);
          }
        }
      }
      return { notices: nextNotices };
    });

    const timer = setTimeout(() => {
      NOTICE_TIMERS.delete(id);
      get().dismissNotice(id);
    }, NOTICE_TIMEOUTS[notice.tone]);

    NOTICE_TIMERS.set(id, timer);
  },

  dismissNotice: (id) => {
    const timer = NOTICE_TIMERS.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      NOTICE_TIMERS.delete(id);
    }
    set((state) => ({
      notices: state.notices.filter((notice) => notice.id !== id),
    }));
  },

  hydrateFromHashUrl: (hashPath) => {
    clearAllEntryScroll();
    const raw = stripHash(hashPath);
    const queryMarker = raw.indexOf('?');
    const pathPart = queryMarker >= 0 ? raw.slice(0, queryMarker) : raw;
    const queryPart = queryMarker >= 0 ? raw.slice(queryMarker + 1) : '';
    const params = new URLSearchParams(queryPart);

    const segments = pathPart.split('/').filter((segment) => segment.length > 0);
    const query = params.get('q') ?? '';
    const deepSearch = params.get('deep') === '1';
    const selectedVersionIndex = parseVersionIndexParam(params.get('v'));
    const tableParam = params.get('table');
    const tableCandidate =
      tableParam && tableParam !== 'all' ? normalizeTableName(tableParam) : 'all';
    const table = isKnownTableName(tableCandidate) ? tableCandidate : 'all';
    const unnamedModeParam = params.get('unnamedMode');
    const unnamedMode: UnnamedMode =
      unnamedModeParam === 'always' || unnamedModeParam === 'never'
        ? unnamedModeParam
        : 'auto';

    let sessions: InspectorSession[] = [];
    let activeIdx = -1;

    if (segments[0] === 't' && segments[1]) {
      const rawRefs = segments[1].split(',').map(parseRefSegment);
      const validRefs = rawRefs.filter((r): r is DefinitionRef => r !== null);
      sessions = validRefs.map((ref) => ({
        id: createSessionId(),
        history: [createHistoryEntry(ref)],
        historyIndex: 0,
      }));
      const activeParam = Number.parseInt(params.get('active') ?? '0', 10);
      activeIdx =
        sessions.length > 0
          ? Math.max(0, Math.min(Number.isFinite(activeParam) ? activeParam : 0, sessions.length - 1))
          : -1;
    } else if (segments[0] === 'i') {
      const refs = segments.slice(1).map(parseRefSegment);
      const history = refs
        .filter((ref): ref is DefinitionRef => ref !== null)
        .map((ref) => createHistoryEntry(ref));
      if (history.length > 0) {
        sessions = [
          {
            id: createSessionId(),
            history,
            historyIndex: history.length - 1,
          },
        ];
        activeIdx = 0;
      }
    } else {
      const item = params.get('item');
      const ref = item ? parseRefSegment(item) : null;
      if (ref) {
        sessions = [{ id: createSessionId(), history: [createHistoryEntry(ref)], historyIndex: 0 }];
        activeIdx = 0;
      }
    }

    const baseParam = params.get('diffBase');
    const targetParam = params.get('diffTarget');
    const diffBase = baseParam ? parseRefSegment(baseParam) : null;
    const diffTarget = targetParam ? parseRefSegment(targetParam) : null;
    const diff = useDiffBucketStore.getState();
    if (diffBase && diffTarget) {
      diff.openPairInDiff(
        { ...diffBase, name: '', subtitle: shortTableName(diffBase.table) },
        { ...diffTarget, name: '', subtitle: shortTableName(diffTarget.table) },
      );
    } else {
      diff.blurDiffTab();
    }
    set((state) => ({
      query,
      deepSearch,
      selectedVersionIndex,
      filters: {
        ...state.filters,
        table,
        unnamedMode,
        includeUnnamed: unnamedMode === 'always',
      },
      ...syncActiveSession(sessions, activeIdx),
      isInspectorOpen: sessions.length > 0 || Boolean(diffBase && diffTarget),
      selectedResultIndex: 0,
      collapsedResultGroups: EMPTY_COLLAPSED_GROUPS,
    }));
  },

  buildHashUrl: (options) => {
    const state = get();
    const { sessions, activeSessionIndex, query, deepSearch, filters } = state;
    const selectedVersionIndex =
      options?.selectedVersionIndex !== undefined
        ? options.selectedVersionIndex
        : state.selectedVersionIndex;
    const params = new URLSearchParams();
    if (query.length > 0) {
      params.set('q', query);
    }
    if (deepSearch) {
      params.set('deep', '1');
    }
    if (filters.table.length > 0 && filters.table !== 'all') {
      params.set('table', filters.table);
    }
    if (filters.unnamedMode && filters.unnamedMode !== 'auto') {
      params.set('unnamedMode', filters.unnamedMode);
    }
    if (selectedVersionIndex !== null) {
      params.set('v', String(selectedVersionIndex));
    }
    const diff = useDiffBucketStore.getState();
    if (diff.diffTabActive && !options?.isSearchOnly) {
      const base = diff.items.find((item) => item.key === diff.baseKey);
      const target = diff.items.find((item) => item.key === diff.targetKey);
      if (base && target) {
        params.set('diffBase', `${shortTableName(base.table)}:${base.hash}`);
        params.set('diffTarget', `${shortTableName(target.table)}:${target.hash}`);
      }
    }

    let base = '#/';
    if (options?.isSearchOnly) {
      // The list itself.
    } else if (sessions.length > 1) {
      const tabTokens = sessions
        .map((s) => s.history[s.historyIndex])
        .filter((r): r is TabHistoryEntry => r !== undefined)
        .map((ref) => `${encodeURIComponent(shortTableName(ref.table))}:${ref.hash}`);
      if (tabTokens.length > 0) {
        base = `#/t/${tabTokens.join(',')}`;
        if (activeSessionIndex > 0) {
          params.set('active', String(activeSessionIndex));
        }
      }
    } else if (sessions.length === 1) {
      const s = sessions[0]!;
      const cur = s.history[s.historyIndex];
      if (cur) {
        base = buildDefinitionUrl(cur);
      }
    }

    const queryString = params.toString();
    return queryString.length > 0 ? `${base}?${queryString}` : base;
  },

  buildTabGroupShareUrl: (options) => {
    const state = get();
    const { sessions, activeSessionIndex } = state;
    const selectedVersionIndex =
      options?.selectedVersionIndex !== undefined
        ? options.selectedVersionIndex
        : state.selectedVersionIndex;
    const tabTokens = sessions
      .map((s) => s.history[s.historyIndex])
      .filter((r): r is TabHistoryEntry => r !== undefined)
      .map((ref) => `${encodeURIComponent(shortTableName(ref.table))}:${ref.hash}`);

    const origin =
      typeof window !== 'undefined'
        ? `${window.location.origin}${window.location.pathname}`
        : '';
    if (tabTokens.length === 0) {
      return selectedVersionIndex !== null ? `${origin}#/?v=${selectedVersionIndex}` : `${origin}#/`;
    }
    const params = new URLSearchParams();
    if (activeSessionIndex > 0) {
      params.set('active', String(activeSessionIndex));
    }
    if (selectedVersionIndex !== null) {
      params.set('v', String(selectedVersionIndex));
    }
    const queryString = params.toString();
    const suffix = queryString.length > 0 ? `?${queryString}` : '';
    return `${origin}#/t/${tabTokens.join(',')}${suffix}`;
  },
}));
