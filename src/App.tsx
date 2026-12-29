import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  BungieLocale,
  ClarityDescriptionEntry,
  DefinitionDetailPayload,
  DefinitionRef,
  InspectorTab,
  ManifestSource,
  ReverseReferenceResponse,
  SearchResultItem,
  UnnamedMode,
  VariantItem,
} from './types/manifest';
import type { ChangelogDialogProps } from './components/ChangelogDialog';
import * as manifestClient from './manifest/client';
import type { HistoryVersionMeta } from './manifest/history';
import { fetchHistoryVersionsIndex } from './manifest/history';
import {
  findVersionByIndex,
  formatManifestVersionDate,
  hasFullArchiveManifest,
  parseVersionIndexParam,
} from './manifest/versionOptions';
import { canonicalTableName, extractTableEntrySummary, getShortTableName } from './manifest/tables';
import { useCollectorStore } from './stores/collector';
import { useDiffBucketStore } from './stores/diffBucket';
import { useHistoryWorkspaceStore } from './stores/historyWorkspace';
import { createDefaultFilters, normalizeTableName, useExplorerStore, type InspectorSession } from './stores/explorer';
import {
  clampResultsWidth,
  maxResultsWidth,
  useSettingsStore,
} from './stores/settings';
import { useSearchHistoryStore } from './stores/searchHistory';
import { Header } from './components/Header';
import { ResultsPane } from './components/ResultsPane';
import { StatusBar } from './components/StatusBar';
import { TableRail } from './components/TableRail';
import { NoticeStrip } from './ui/NoticeStrip';
import {
  checkForAppUpdate,
  startAppUpdateWatcher,
} from './utils/appUpdate';
import {
  LATEST_CHANGELOG_VERSION,
  hasUnseenChangelogMeta,
  readLastSeenChangelogVersion,
  shouldAutoOpenChangelog,
  writeLastSeenChangelogVersion,
} from './data/changelogMeta';
import {
  cacheKey,
  clarityCache,
  clearInspectorCaches,
  detailCache,
  evictInspectorEntry,
  referencesCache,
  variantsCache,
} from './utils/inspectorCache';
import { useOverviewData } from './components/inspector/useOverviewData';
import { isDeepSearchActive, stripDeepSearchPrefix } from './utils/queryTokens';
import styles from './App.module.scss';

const TAB_KEYS: readonly InspectorTab[] = [
  'pretty',
  'overview',
  'variants',
  'references',
  'raw',
];

const DEFAULT_SEARCH_LIMIT = 2500;
const DEFAULT_DEEP_SEARCH_LIMIT = 400;

const LazyManifestHistoryPage = lazy(() =>
  import('./components/history/ManifestHistoryPage').then((module) => ({
    default: module.ManifestHistoryPage,
  })),
);
type DefinitionInspectorModule = typeof import('./components/inspector/DefinitionInspector');
let definitionInspectorModulePromise: Promise<DefinitionInspectorModule> | null = null;
function loadDefinitionInspector(): Promise<DefinitionInspectorModule> {
  definitionInspectorModulePromise ??= import('./components/inspector/DefinitionInspector');
  return definitionInspectorModulePromise;
}
const LazyDefinitionInspector = lazy(async () => {
  const module = await loadDefinitionInspector();
  return { default: module.DefinitionInspector };
});
const LazyHelpDialog = lazy(() =>
  import('./components/HelpDialog').then((module) => ({
    default: module.HelpDialog,
  })),
);
const LazyChangelogDialog = lazy(async () => {
  const [{ ChangelogDialog }, { CHANGELOG }] = await Promise.all([
    import('./components/ChangelogDialog'),
    import('./data/changelog'),
  ]);
  const ChangelogDialogWithEntries = (
    props: Omit<ChangelogDialogProps, 'entries'>,
  ) => <ChangelogDialog {...props} entries={CHANGELOG} />;
  return { default: ChangelogDialogWithEntries };
});

let sessionSignatureSource: readonly InspectorSession[] | null = null;
let cachedSessionRefSignature = '';
const detailLoadedTableCounts = new Map<string, number>();
const detailRefreshInFlight = new Map<string, number>();

function getSessionRefSignature(sessions: readonly InspectorSession[]): string {
  if (sessions === sessionSignatureSource) return cachedSessionRefSignature;
  sessionSignatureSource = sessions;
  cachedSessionRefSignature = sessions
    .map((session) =>
      session.history.map((entry) => `${entry.table}:${entry.hash}`).join(','),
    )
    .join('|');
  return cachedSessionRefSignature;
}

function initialResultLimit(isDeepSearch: boolean): number {
  return isDeepSearch ? DEFAULT_DEEP_SEARCH_LIMIT : DEFAULT_SEARCH_LIMIT;
}

interface HistoryTabState {
  manifestExplorer: true;
  sessionId?: string;
  historyIndex?: number;
  mobileInspector?: true;
  mobileResultsBack?: true;
  diffActive?: true;
  versionIndex?: number | null;
}

const EXPLORER_LINK_PARAMS = ['item', 'diffBase', 'diffTarget', 'v'];

function isHistoryPath(pathname: string): boolean {
  return pathname === '/history' || pathname.startsWith('/history/');
}

function explorerLocationHash(): string {
  const { hash, search } = window.location;
  const locationParams = new URLSearchParams(search);
  if (!EXPLORER_LINK_PARAMS.some((name) => locationParams.has(name))) return hash;
  const marker = hash.indexOf('?');
  const path = (marker === -1 ? hash : hash.slice(0, marker)) || '#/';
  const query = marker === -1 ? '' : hash.slice(marker + 1);
  const params = new URLSearchParams(query);
  for (const name of EXPLORER_LINK_PARAMS) {
    const value = locationParams.get(name);
    if (value !== null && !params.has(name)) params.set(name, value);
  }
  return `${path}?${params}`;
}

function buildSearchHashUrl(
  query: string,
  deepSearch: boolean,
  table: string,
  unnamedMode: UnnamedMode | undefined,
  selectedVersionIndex: number | null,
): string {
  const params = new URLSearchParams();
  if (query.length > 0) {
    params.set('q', query);
  }
  if (deepSearch) {
    params.set('deep', '1');
  }
  if (table.length > 0 && table !== 'all') {
    params.set('table', table);
  }
  if (unnamedMode && unnamedMode !== 'auto') {
    params.set('unnamedMode', unnamedMode);
  }
  if (selectedVersionIndex !== null) {
    params.set('v', String(selectedVersionIndex));
  }
  const queryString = params.toString();
  return queryString.length > 0 ? `#/?${queryString}` : '#/';
}

/** Read `v` from a hash URL (`#/?v=200`, `#/i/Table:1?v=200`). */
function versionIndexFromHash(hash: string): number | null {
  const marker = hash.indexOf('?');
  if (marker === -1) return null;
  return parseVersionIndexParam(new URLSearchParams(hash.slice(marker + 1)).get('v'));
}

function manifestBootKey(
  locale: BungieLocale,
  apiKey: string,
  source: ManifestSource,
  forceRefresh: boolean,
): string {
  const refresh = forceRefresh ? ':refresh' : '';
  if (source.kind === 'archive') {
    return `archive:${source.versionId}${refresh}`;
  }
  return `live:${locale}:${apiKey}${refresh}`;
}

function archiveSourceFromVersion(
  version: HistoryVersionMeta,
): Extract<ManifestSource, { kind: 'archive' }> {
  return {
    kind: 'archive',
    versionIndex: version.i,
    versionId: version.id,
    version: version.version ?? version.id,
    date: version.date,
  };
}

interface ManifestBootRecord {
  key: string;
  source: ManifestSource;
  promise: Promise<void>;
}

function isTextInputTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.closest('[data-select-trigger], [data-select-popup], [role="combobox"]')) {
    return true;
  }
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || target.isContentEditable) {
    return true;
  }
  if (tag === 'INPUT') {
    const input = target as HTMLInputElement;
    const nonTextTypes = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range']);
    return !nonTextTypes.has(input.type);
  }
  return Boolean(target.closest('[contenteditable="true"]'));
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (isTextInputTarget(target)) {
    return true;
  }
  return target instanceof HTMLElement && target.tagName === 'SELECT';
}

const INTERACTIVE_CONTROL =
  'button, a[href], input, textarea, select, summary, [role="button"], [role="switch"], ' +
  '[role="menuitem"], [role="option"], [role="tab"], [contenteditable]';

type DiffSide = 'base' | 'target';

interface DiffSideState {
  key: string;
  detail: DefinitionDetailPayload | null;
  loading: boolean;
  error?: string | null;
}

function nextVisibleResultIndex(
  index: number,
  direction: -1 | 1,
  results: readonly SearchResultItem[],
  groupBy: 'none' | 'table',
  groups: readonly { key: string }[],
  collapsedGroups: Record<string, true>,
): number {
  if (results.length === 0) return 0;
  const collapsedTables =
    groupBy === 'table'
      ? new Set(
          groups
            .filter((group) => collapsedGroups[group.key])
            .map((group) => canonicalTableName(group.key)),
        )
      : new Set<string>();
  const isCollapsed = (resultIndex: number): boolean => {
    const item = results[resultIndex];
    return item !== undefined && collapsedTables.has(canonicalTableName(item.table));
  };

  const scan = (start: number, step: -1 | 1): number | null => {
    for (let candidate = start; candidate >= 0 && candidate < results.length; candidate += step) {
      if (!isCollapsed(candidate)) return candidate;
    }
    return null;
  };
  const next = scan(index + direction, direction);
  if (next !== null) return next;
  if (!isCollapsed(index)) return index;

  const fallback = scan(index - direction, direction === 1 ? -1 : 1);
  return fallback ?? index;
}

function getHistoryVersionFromPath(pathname: string): number | null {
  const match = pathname.match(/^\/history\/(\d+)\/?$/);
  if (!match?.[1]) return null;
  const index = Number(match[1]);
  return Number.isSafeInteger(index) && index >= 0 ? index : null;
}

function flushActiveInspectorDomScroll(): void {
  const scroller = document.querySelector<HTMLElement>(
    'aside[aria-label="Definition inspector"] [data-inspector-panel-active="true"] [data-inspector-scroll="true"]',
  );
  if (!scroller) return;
  const st = useExplorerStore.getState();
  st.saveEntryScroll(st.activeTab, scroller.scrollTop);
}

function fillDiffBucketSummary(key: string, detail: DefinitionDetailPayload): void {
  const { items } = useDiffBucketStore.getState();
  const index = items.findIndex((item) => item.key === key);
  const item = items[index];
  if (!item || item.name.trim()) return;

  const { name, subtitle, icon } = extractTableEntrySummary(
    detail.table,
    String(detail.hash),
    detail.data,
  );
  if (!name.trim()) return;

  const nextItems = [...items];
  nextItems[index] = {
    ...item,
    name,
    subtitle,
    ...(icon && !item.icon ? { icon } : {}),
  };
  useDiffBucketStore.setState({ items: nextItems });
}

function cacheDefinition(
  payload: DefinitionDetailPayload,
  loadedTableCount = useExplorerStore.getState().manifestStatus.loadedTableCount,
): DefinitionDetailPayload {
  const key = cacheKey(payload.table, payload.hash);
  const cached = detailCache.get(key);
  if (cached && !cached.isLite && payload.isLite) {
    return cached;
  }
  detailCache.set(key, payload);
  // Monotonic: two background refreshes can resolve out of order, so never let
  // a slower, older refresh overwrite a higher stored table count.
  if (loadedTableCount > (detailLoadedTableCounts.get(key) ?? 0)) {
    detailLoadedTableCounts.set(key, loadedTableCount);
  }
  return payload;
}

export function App(): ReactNode {
  const searchInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [pathname, setPathname] = useState(
    () => (typeof window === 'undefined' ? '/' : window.location.pathname),
  );
  useEffect(() => {
    if (typeof window === 'undefined' || window.location.pathname !== '/') return;

    let idleHandle: number | null = null;
    let timeoutHandle: number | null = null;
    const prefetch = (): void => {
      void loadDefinitionInspector();
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (handle: number) => void;
    };

    if (idleWindow.requestIdleCallback) {
      idleHandle = idleWindow.requestIdleCallback(prefetch, { timeout: 250 });
    } else {
      timeoutHandle = window.setTimeout(prefetch, 250);
    }

    return () => {
      if (idleHandle !== null) idleWindow.cancelIdleCallback?.(idleHandle);
      if (timeoutHandle !== null) window.clearTimeout(timeoutHandle);
    };
  }, []);
  const searchSeqRef = useRef(0);
  const searchDebounceRef = useRef<number | null>(null);
  const detailSeqRef = useRef(0);
  const tableLoadsInFlight = useRef(new Set<string>());
  const initialUrlHydratedRef = useRef(false);
  const applyingPopStateRef = useRef(false);
  const lastHandledHashRef = useRef('');
  const lastSearchKeyRef = useRef('');
  const lastBaseKeyRef = useRef('');
  const lastResultLimitRef = useRef<number | null>(null);
  const lastLimitSearchKeyRef = useRef('');
  const maxPushedBySessionRef = useRef(new Map<string, number>());
  const queryHistoryTimerRef = useRef<number | null>(null);

  const [helpOpen, setHelpOpen] = useState(false);
  const [changelogState, setChangelogState] = useState(() => {
    const lastSeenVersion = readLastSeenChangelogVersion();
    return {
      shouldAutoOpen: shouldAutoOpenChangelog(lastSeenVersion),
      expandedVersions: [LATEST_CHANGELOG_VERSION],
      unseenVersions: hasUnseenChangelogMeta(lastSeenVersion)
        ? [LATEST_CHANGELOG_VERSION]
        : [],
    };
  });
  const [changelogOpen, setChangelogOpen] = useState(
    () => changelogState.shouldAutoOpen,
  );
  const [appUpdateAvailable, setAppUpdateAvailable] = useState(false);
  const [appUpdateDismissed, setAppUpdateDismissed] = useState(false);
  const [liveBuildVersion, setLiveBuildVersion] = useState('');
  const [historyVersionsState, setHistoryVersionsState] = useState<{
    versions: HistoryVersionMeta[] | null;
    loading: boolean;
    error: string | null;
  }>({ versions: null, loading: false, error: null });
  const [isNarrowLayout, setIsNarrowLayout] = useState(
    () =>
      typeof window !== 'undefined' &&
      window.matchMedia('(max-width: 900px)').matches,
  );
  const workspaceRef = useRef<HTMLElement | null>(null);
  const resultsPaneRef = useRef<HTMLElement | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(
    () => (typeof window === 'undefined' ? 0 : window.innerWidth),
  );
  const lastManifestVersionRef = useRef(
    useExplorerStore.getState().manifestStatus.versionSignature,
  );
  const historyVersionsRequestRef = useRef<Promise<void> | null>(null);
  const historyVersionsLoadedRef = useRef(false);
  const manifestActivationSeqRef = useRef(0);

  useEffect(() => {
    if (!changelogOpen) return;
    let active = true;
    void import('./data/changelog').then(({ computeChangelogOpenState }) => {
      if (active) {
        setChangelogState(
          computeChangelogOpenState(readLastSeenChangelogVersion()),
        );
      }
    });
    return () => {
      active = false;
    };
  }, [changelogOpen]);

  const markAppUpdateAvailable = useCallback((_latestBuildId: string) => {
    setAppUpdateAvailable(true);
    setAppUpdateDismissed(false);
  }, []);

  // Track the workspace width so the results pane can be clamped against the
  // tables rail and the inspector's 384px minimum while the window resizes.
  useLayoutEffect(() => {
    const element = workspaceRef.current;
    if (!element) {
      return;
    }
    const measure = (): void => setWorkspaceWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Settings
  const locale = useSettingsStore((s) => s.locale);
  const bungieApiKey = useSettingsStore((s) => s.bungieApiKey);
  const showClarityDescriptions = useSettingsStore((s) => s.showClarityDescriptions);
  const sortMode = useSettingsStore((s) => s.sortMode);
  const groupBy = useSettingsStore((s) => s.groupBy);
  const railCollapsed = useSettingsStore((s) => s.railCollapsed);
  const railWidth = useSettingsStore((s) => s.railWidth);
  const resultsWidth = useSettingsStore((s) => s.resultsWidth);
  const fuzzySearch = useSettingsStore((s) => s.fuzzySearch);
  const fuzziness = useSettingsStore((s) => s.fuzziness);
  const queryPrecedence = useSettingsStore((s) => s.queryPrecedence);
  const setLocale = useSettingsStore((s) => s.setLocale);
  const toggleRail = useSettingsStore((s) => s.toggleRail);
  const setRailWidth = useSettingsStore((s) => s.setRailWidth);
  const setResultsWidth = useSettingsStore((s) => s.setResultsWidth);

  // Explorer state
  const deepSearch = useExplorerStore((s) => s.deepSearch);
  const filters = useExplorerStore((s) => s.filters);
  const selectedTableStatus = useExplorerStore((s) =>
    s.filters.table === 'all'
      ? undefined
      : s.tables.find((table) => table.name === s.filters.table),
  );
  const manifestLocale = useExplorerStore((s) => s.manifestStatus.locale);
  const manifestPhase = useExplorerStore((s) => s.manifestStatus.phase);
  const manifestIndexedEntryCount = useExplorerStore(
    (s) => s.manifestStatus.indexedEntryCount,
  );
  const manifestLoadedTableCount = useExplorerStore(
    (s) => s.manifestStatus.loadedTableCount,
  );
  const manifestVersionSignature = useExplorerStore(
    (s) => s.manifestStatus.versionSignature,
  );
  const manifestVersion = useExplorerStore((s) => s.manifestStatus.version);
  const manifestVersionDate = useExplorerStore((s) => s.manifestStatus.versionDate);
  const manifestSource = useExplorerStore((s) => s.manifestStatus.source);
  const manifestActiveVersionIndex = useExplorerStore(
    (s) => s.manifestStatus.versionIndex,
  );
  const selectedVersionIndex = useExplorerStore((s) => s.selectedVersionIndex);
  const setSelectedVersionIndex = useExplorerStore((s) => s.setSelectedVersionIndex);
  const totalMatches = useExplorerStore((s) => s.totalMatches);
  const sessionsCount = useExplorerStore((s) => s.sessions.length);
  const sessionRefSignature = useExplorerStore((s) => getSessionRefSignature(s.sessions));
  const activeEntry = useExplorerStore((s) =>
    s.historyIndex >= 0 ? (s.history[s.historyIndex] ?? null) : null,
  );
  const historyIndex = useExplorerStore((s) => s.historyIndex);
  const activeTab = useExplorerStore((s) => s.activeTab);
  const mobileInspectorOpen = useExplorerStore((s) => s.mobileInspectorOpen);
  const diffTabOpen = useDiffBucketStore((s) => s.diffTabOpen);
  const diffTabActive = useDiffBucketStore((s) => s.diffTabActive);
  const diffBucketItems = useDiffBucketStore((s) => s.items);
  const diffBaseKey = useDiffBucketStore((s) => s.baseKey);
  const diffTargetKey = useDiffBucketStore((s) => s.targetKey);

  const setManifestStatus = useExplorerStore((s) => s.setManifestStatus);
  const setTables = useExplorerStore((s) => s.setTables);
  const setFilterCatalog = useExplorerStore((s) => s.setFilterCatalog);
  const setSearchResults = useExplorerStore((s) => s.setSearchResults);
  const setSearching = useExplorerStore((s) => s.setSearching);
  const setTableFilter = useExplorerStore((s) => s.setTableFilter);
  const navigateInTab = useExplorerStore((s) => s.navigateInTab);
  const openInNewTab = useExplorerStore((s) => s.openInNewTab);
  const switchSession = useExplorerStore((s) => s.switchSession);
  const closeSession = useExplorerStore((s) => s.closeSession);
  const updateEntryMeta = useExplorerStore((s) => s.updateEntryMeta);
  const hydrateEntrySummaries = useExplorerStore((s) => s.hydrateEntrySummaries);
  const inspectorMaximized = useExplorerStore((s) => s.inspectorMaximized);
  const activeSessionIndex = useExplorerStore((s) => s.activeSessionIndex);
  const jumpToHistoryIndex = useExplorerStore((s) => s.jumpToHistoryIndex);
  const restoreHistoryPoint = useExplorerStore((s) => s.restoreHistoryPoint);
  const closeInspector = useExplorerStore((s) => s.closeInspector);
  const setMobileInspectorOpen = useExplorerStore((s) => s.setMobileInspectorOpen);
  const setActiveTab = useExplorerStore((s) => s.setActiveTab);
  const pushNotice = useExplorerStore((s) => s.pushNotice);
  const hydrateFromHashUrl = useExplorerStore((s) => s.hydrateFromHashUrl);
  const buildHashUrl = useExplorerStore((s) => s.buildHashUrl);

  const [resultLimit, setResultLimit] = useState(() => {
    const { query, deepSearch: enabled } = useExplorerStore.getState();
    return initialResultLimit(
      isDeepSearchActive(query, enabled) && stripDeepSearchPrefix(query).trim().length > 0,
    );
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const isHistoryRoute = isHistoryPath(pathname);
  const historyVersionIndex = getHistoryVersionFromPath(pathname);

  const selectHistoryVersion = useCallback((index: number, replace = false) => {
    const path = `/history/${index}`;
    if (window.location.pathname === path) return;
    const currentState =
      isHistoryPath(window.location.pathname) &&
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};
    const { historyDiffSheet: _historyDiffSheet, ...nextState } = currentState;
    const historyState = Object.keys(nextState).length > 0 ? nextState : null;
    if (replace) {
      window.history.replaceState(historyState, '', path);
    } else {
      window.history.pushState(historyState, '', path);
    }
    setPathname(window.location.pathname);
  }, []);

  const currentRef: DefinitionRef | null = useMemo(
    () =>
      activeEntry
        ? {
            table: activeEntry.table,
            hash: activeEntry.hash,
            label: activeEntry.label,
            icon: activeEntry.icon,
          }
        : null,
    [
      activeEntry?.table,
      activeEntry?.hash,
      activeEntry?.label,
      activeEntry?.icon,
    ],
  );

  // Inspector detail states
  const [detail, setDetail] = useState<DefinitionDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [loadingFull, setLoadingFull] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [variants, setVariants] = useState<VariantItem[]>([]);
  const [variantsLoading, setVariantsLoading] = useState(false);

  const [references, setReferences] = useState<ReverseReferenceResponse | null>(null);
  const [referencesLoading, setReferencesLoading] = useState(false);
  const [refReloadCounter, setRefReloadCounter] = useState(0);

  const [baseDetailState, setBaseDetailState] = useState<DiffSideState>({
    key: '', detail: null, loading: false,
  });
  const [targetDetailState, setTargetDetailState] = useState<DiffSideState>({
    key: '', detail: null, loading: false,
  });
  const [diffRetries, setDiffRetries] = useState({ base: 0, target: 0 });
  const [tableLoadErrors, setTableLoadErrors] = useState<Record<string, string>>({});

  const [clarityEntry, setClarityEntry] = useState<ClarityDescriptionEntry | null>(null);
  const [clarityLoading, setClarityLoading] = useState(false);
  const [detailReloadCounter, setDetailReloadCounter] = useState(0);

  /** Drop a queued query-only URL write; direct sync calls flush the latest state now. */
  const cancelPendingQueryHistory = useCallback(() => {
    if (queryHistoryTimerRef.current !== null) {
      window.clearTimeout(queryHistoryTimerRef.current);
      queryHistoryTimerRef.current = null;
    }
  }, []);

  /**
   * Load `/api/history/versions` once. The archive tab and the version picker
   * share this promise; failures are retryable without a page reload.
   */
  const loadHistoryVersions = useCallback((): Promise<void> => {
    if (historyVersionsLoadedRef.current) return Promise.resolve();
    if (historyVersionsRequestRef.current) return historyVersionsRequestRef.current;
    setHistoryVersionsState((current) => ({ ...current, loading: true, error: null }));
    const request = fetchHistoryVersionsIndex()
      .then((index) => {
        const versions = [...index.versions];
        historyVersionsLoadedRef.current = true;
        setHistoryVersionsState({ versions, loading: false, error: null });
      })
      .catch((error: unknown) => {
        setHistoryVersionsState((current) => ({
          ...current,
          loading: false,
          error:
            error instanceof Error
              ? error.message
              : 'Unable to load archived manifest versions.',
        }));
      })
      .finally(() => {
        if (historyVersionsRequestRef.current === request) {
          historyVersionsRequestRef.current = null;
        }
      });
    historyVersionsRequestRef.current = request;
    return request;
  }, []);

  const retryHistoryVersions = useCallback((): void => {
    historyVersionsLoadedRef.current = false;
    historyVersionsRequestRef.current = null;
    void loadHistoryVersions();
  }, [loadHistoryVersions]);

  const syncBrowserHistory = useCallback((mode: 'replace' | 'push', fromResults = false) => {
    cancelPendingQueryHistory();
    if (isHistoryPath(window.location.pathname)) return;
    const st = useExplorerStore.getState();
    const nextHash =
      isNarrowLayout && !st.mobileInspectorOpen
        ? buildSearchHashUrl(
            st.query,
            st.deepSearch,
            st.filters.table,
            st.filters.unnamedMode,
            st.selectedVersionIndex,
          )
        : st.buildHashUrl();
    const active =
      st.activeSessionIndex >= 0 ? st.sessions[st.activeSessionIndex] : undefined;
    const previousState = window.history.state as HistoryTabState | null;
    const historyState: HistoryTabState = {
      manifestExplorer: true,
      versionIndex: st.selectedVersionIndex,
    };
    if (active && (!isNarrowLayout || st.mobileInspectorOpen)) {
      historyState.sessionId = active.id;
      historyState.historyIndex = active.historyIndex;
    }
    if (st.mobileInspectorOpen) {
      historyState.mobileInspector = true;
      if (fromResults || (mode === 'replace' && previousState?.mobileResultsBack)) {
        historyState.mobileResultsBack = true;
      }
    }
    if (useDiffBucketStore.getState().diffTabActive) historyState.diffActive = true;

    if (active) {
      if (isNarrowLayout && mode === 'replace') {
        // Mobile navigation stays on one inspector history entry, so those
        // replaced tab-history points are not browser-history destinations.
        maxPushedBySessionRef.current.delete(active.id);
      } else if (mode === 'push') {
        maxPushedBySessionRef.current.set(active.id, active.historyIndex);
      } else if (!maxPushedBySessionRef.current.has(active.id)) {
        maxPushedBySessionRef.current.set(active.id, active.historyIndex);
      }
    }

    lastHandledHashRef.current = nextHash;
    const url = new URL(window.location.href);
    for (const name of EXPLORER_LINK_PARAMS) url.searchParams.delete(name);
    url.hash = nextHash;
    if (mode === 'push') {
      window.history.pushState(historyState, '', url);
    } else {
      window.history.replaceState(historyState, '', url);
    }
  }, [isNarrowLayout, cancelPendingQueryHistory]);

  const navigatePage = useCallback((path: '/' | '/history') => {
    if (window.location.pathname === path) return;
    if (path === '/history') syncBrowserHistory('replace');
    window.history.pushState(null, '', path);
    if (path === '/') syncBrowserHistory('replace');
    setPathname(path);
  }, [syncBrowserHistory]);

  const navigateExplorerDefinition = useCallback((table: string, hash: number) => {
    openInNewTab({ table: canonicalTableName(normalizeTableName(table)), hash });
    if (isHistoryPath(window.location.pathname)) {
      navigatePage('/');
    } else {
      syncBrowserHistory('replace');
    }
  }, [navigatePage, openInNewTab, syncBrowserHistory]);

  const handleOpenHistoryRelease = useCallback((versionIndex: number) => {
    flushActiveInspectorDomScroll();
    syncBrowserHistory('replace');
    useHistoryWorkspaceStore.getState().setMobileInspectorOpen(false);
    selectHistoryVersion(versionIndex);
  }, [selectHistoryVersion, syncBrowserHistory]);

  const handleCloseMobileInspector = useCallback(() => {
    flushActiveInspectorDomScroll();
    const state = window.history.state as HistoryTabState | null;
    if (state?.mobileResultsBack) {
      window.history.back();
      return;
    }
    setMobileInspectorOpen(false);
    syncBrowserHistory('replace');
  }, [setMobileInspectorOpen, syncBrowserHistory]);

  const handleOpenDiffFromMenu = useCallback(() => {
    const diffStore = useDiffBucketStore.getState();
    const stayingOnResults = isNarrowLayout && diffStore.items.length < 2;
    if (!stayingOnResults) flushActiveInspectorDomScroll();
    diffStore.openDiffTab(!stayingOnResults);
    setMobileInspectorOpen(!stayingOnResults);
    if (isHistoryPath(window.location.pathname)) navigatePage('/');
  }, [isNarrowLayout, navigatePage, setMobileInspectorOpen]);

  /**
   * Query keystrokes only rewrite the hash once typing settles. Any other URL
   * change calls `syncBrowserHistory` directly, which cancels this timer and
   * writes the current query immediately, so the address bar is never stale.
   */
  const scheduleQueryHistorySync = useCallback(() => {
    cancelPendingQueryHistory();
    queryHistoryTimerRef.current = window.setTimeout(() => {
      queryHistoryTimerRef.current = null;
      syncBrowserHistory('replace');
    }, 400);
  }, [cancelPendingQueryHistory, syncBrowserHistory]);

  useEffect(() => () => cancelPendingQueryHistory(), [cancelPendingQueryHistory]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 900px)');
    const updateLayout = (): void => setIsNarrowLayout(media.matches);
    updateLayout();
    media.addEventListener('change', updateLayout);
    return () => media.removeEventListener('change', updateLayout);
  }, []);

  // Hydrate initial URL hash & unify browser back/forward with the tab's history/future
  useEffect(() => {
    if (!initialUrlHydratedRef.current) {
      initialUrlHydratedRef.current = true;
      if (!isHistoryPath(window.location.pathname)) {
        const hash = explorerLocationHash();
        if (hash) hydrateFromHashUrl(hash);
        syncBrowserHistory('replace');
      }
    }

    let popTimer: number | null = null;

    const onPopState = (event: PopStateEvent): void => {
      setPathname(window.location.pathname);
      cancelPendingQueryHistory();
      if (popTimer !== null) window.clearTimeout(popTimer);
      if (isHistoryPath(window.location.pathname)) {
        popTimer = null;
        applyingPopStateRef.current = false;
        return;
      }
      const isMobile = window.matchMedia('(max-width: 900px)').matches;
      flushActiveInspectorDomScroll();

      lastHandledHashRef.current = window.location.hash;
      applyingPopStateRef.current = true;

      const state = event.state as HistoryTabState | null;
      if (!state?.manifestExplorer) {
        hydrateFromHashUrl(explorerLocationHash());
      } else {
        if (isMobile && !state.mobileInspector) {
          // Results and inspector entries share the same workspace and tab group.
          setMobileInspectorOpen(false);
        } else {
          const restored = !state.sessionId || (typeof state.historyIndex === 'number' &&
            restoreHistoryPoint(state.sessionId, state.historyIndex));
          if (!restored) {
            hydrateFromHashUrl(explorerLocationHash());
          } else {
            const diff = useDiffBucketStore.getState();
            if (state.diffActive) diff.openDiffTab();
            else diff.blurDiffTab();
            if (isMobile) setMobileInspectorOpen(true);
          }
        }

        // Restore the pinned archive version with the rest of this history
        // point so browser Back/Forward walks manifest versions too. Entries
        // written before version switching existed fall back to the URL.
        const nextVersion =
          state.versionIndex === undefined
            ? versionIndexFromHash(window.location.hash)
            : state.versionIndex;
        if (nextVersion !== useExplorerStore.getState().selectedVersionIndex) {
          setSelectedVersionIndex(nextVersion);
        }
      }

      // Keep popstate guard active past Chromium's trailing macrotask hashchange event.
      popTimer = window.setTimeout(() => {
        popTimer = null;
        applyingPopStateRef.current = false;
      }, 50);
    };

    const onHashChange = (): void => {
      if (
        isHistoryPath(window.location.pathname) ||
        applyingPopStateRef.current ||
        window.location.hash === lastHandledHashRef.current
      ) {
        return;
      }
      lastHandledHashRef.current = window.location.hash;
      hydrateFromHashUrl(explorerLocationHash());
    };

    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', onHashChange);
    return () => {
      if (popTimer !== null) {
        window.clearTimeout(popTimer);
      }
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, [
    cancelPendingQueryHistory,
    hydrateFromHashUrl,
    restoreHistoryPoint,
    setMobileInspectorOpen,
    setSelectedVersionIndex,
    syncBrowserHistory,
  ]);

  // Keep URL hash synchronized without clobbering pushed tab history entries
  useEffect(() => {
    if (isHistoryRoute) return;
    if (applyingPopStateRef.current) {
      return;
    }
    const nextHash = isNarrowLayout && !mobileInspectorOpen
      ? buildSearchHashUrl(
          useExplorerStore.getState().query,
          deepSearch,
          filters.table,
          filters.unnamedMode,
          selectedVersionIndex,
        )
      : buildHashUrl();
    if (window.location.hash !== nextHash) {
      syncBrowserHistory('replace');
    }
  }, [
    isHistoryRoute,
    sessionsCount,
    activeSessionIndex,
    activeEntry,
    historyIndex,
    deepSearch,
    filters.table,
    filters.unnamedMode,
    diffTabActive,
    diffBaseKey,
    diffTargetKey,
    isNarrowLayout,
    mobileInspectorOpen,
    selectedVersionIndex,
    buildHashUrl,
    syncBrowserHistory,
  ]);

  // Keep query keystrokes out of App's render cycle. Only publish a debounced
  // query to React; URL synchronization can use the store's latest snapshot.
  const [committedSearch, setCommittedSearch] = useState(
    () => ({ query: useExplorerStore.getState().query }),
  );
  const { query: debouncedQuery } = committedSearch;

  const commitSearch = useCallback(() => {
    const { query } = useExplorerStore.getState();
    const hadPendingDraft = searchDebounceRef.current !== null;
    if (searchDebounceRef.current !== null) {
      window.clearTimeout(searchDebounceRef.current);
      searchDebounceRef.current = null;
    }
    setCommittedSearch((current) =>
      hadPendingDraft || current.query !== query ? { query } : current,
    );
  }, []);

  useEffect(() => {
    if (isHistoryRoute) return;
    commitSearch();
    const unsubscribe = useExplorerStore.subscribe((state, previousState) => {
      const queryChanged = state.query !== previousState.query;
      const wasDeep = isDeepSearchActive(previousState.query, previousState.deepSearch);
      const isDeep = isDeepSearchActive(state.query, state.deepSearch);
      const needsDeepTerm = isDeep && !stripDeepSearchPrefix(state.query).trim();
      if (queryChanged || wasDeep !== isDeep) {
        searchSeqRef.current++;
        if (wasDeep) manifestClient.cancelDeepSearch();
        setLoadingMore(false);
        if (state.manifestStatus.phase !== 'error') setSearching(!needsDeepTerm);
        if (needsDeepTerm || !queryChanged || !state.query.trim() || (wasDeep && !isDeep)) {
          commitSearch();
        } else {
          if (searchDebounceRef.current !== null) {
            window.clearTimeout(searchDebounceRef.current);
          }
          searchDebounceRef.current = window.setTimeout(commitSearch, isDeep ? 450 : 280);
        }
      }
      if (queryChanged) {
        if (state.query.length === 0) {
          // Clearing is an explicit action; drop the pending write and update now.
          syncBrowserHistory('replace');
        } else {
          scheduleQueryHistorySync();
        }
      }
    });
    return () => {
      unsubscribe();
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current);
        searchDebounceRef.current = null;
      }
    };
  }, [commitSearch, isHistoryRoute, setSearching, syncBrowserHistory, scheduleQueryHistorySync]);

  // Worker subscriptions + boot
  const manifestBootRef = useRef<ManifestBootRecord | null>(null);
  /** Source the worker actually finished booting last (not the optimistic UI). */
  const activeManifestSourceRef = useRef<ManifestSource>({ kind: 'live' });
  const archiveLocaleNoticeRef = useRef<number | null>(null);

  const bootManifest = useCallback(
    (
      targetLocale: BungieLocale,
      apiKey: string,
      forceRefresh = false,
      source: ManifestSource = { kind: 'live' },
    ): Promise<void> => {
      const trimmedKey = apiKey.trim();
      const key = manifestBootKey(targetLocale, trimmedKey, source, forceRefresh);
      const current = manifestBootRef.current;
      if (!forceRefresh && current?.key === key) {
        return current.promise;
      }
      const previous = current;
      let performed = false;
      const promise = (async () => {
        // The worker processes async init requests concurrently; serialize
        // boots so a fast second pick can never interleave with the first and
        // leave the engine on the wrong manifest.
        if (previous) await previous.promise.catch(() => undefined);
        // Yield once so the boot record below is installed before the first
        // (record-less) boot checks whether it is still the latest request.
        await Promise.resolve();
        // A newer pick replaced this queued boot: skip the stale download and
        // let the latest request run when its turn comes.
        if (manifestBootRef.current?.key !== key) return;
        performed = true;
        await manifestClient.init(
          targetLocale,
          trimmedKey || undefined,
          forceRefresh,
          source,
        );
      })();
      manifestBootRef.current = { key, source, promise };
      void promise
        .then(() => {
          if (performed) activeManifestSourceRef.current = source;
        })
        .catch((err: unknown) => {
          if (manifestBootRef.current?.promise !== promise) return;
          // Archive failures leave the worker's previous manifest untouched;
          // restoring the previous boot record keeps dedupe coherent while the
          // activation effect rolls the pinned version back.
          manifestBootRef.current = previous;
          if (source.kind !== 'live') return;
          const msg = err instanceof Error ? err.message : 'Failed to load manifest.';
          setManifestStatus({ phase: 'error', error: msg });
          setSearching(false);
          pushNotice({ tone: 'danger', message: msg });
        });
      return promise;
    },
    [pushNotice, setManifestStatus, setSearching],
  );

  const ensureLiveManifestInitialized = useCallback(
    () => bootManifest(locale, bungieApiKey, false, { kind: 'live' }),
    [bootManifest, bungieApiKey, locale],
  );

  useEffect(() => {
    const unsubStatus = manifestClient.onStatus((status) => {
      if (lastManifestVersionRef.current !== status.versionSignature) {
        lastManifestVersionRef.current = status.versionSignature;
        clearInspectorCaches();
        detailLoadedTableCounts.clear();
        detailRefreshInFlight.clear();
        setTableLoadErrors({});
      }
      setManifestStatus(status);
    });
    const unsubTables = manifestClient.onTables((tables) => {
      setTables(tables);
    });
    const unsubCatalog = manifestClient.onCatalog((catalog) => {
      setFilterCatalog(catalog);
    });
    return () => {
      unsubStatus();
      unsubTables();
      unsubCatalog();
    };
  }, [setManifestStatus, setTables, setFilterCatalog]);

  const selectedVersion = useMemo(
    () =>
      selectedVersionIndex !== null && historyVersionsState.versions
        ? findVersionByIndex(historyVersionsState.versions, selectedVersionIndex)
        : undefined,
    [historyVersionsState.versions, selectedVersionIndex],
  );
  const selectedVersionDate =
    selectedVersion?.date ??
    (manifestSource === 'archive' && manifestActiveVersionIndex === selectedVersionIndex
      ? manifestVersionDate ?? null
      : null);
  const selectedVersionBuild =
    selectedVersion?.version ??
    (manifestSource === 'archive' && manifestActiveVersionIndex === selectedVersionIndex
      ? manifestVersion || null
      : null);

  // Eagerly fetch the archive index when a shared `?v=` link is asking for a
  // version we cannot validate yet.
  useEffect(() => {
    if (selectedVersionIndex !== null) void loadHistoryVersions();
  }, [loadHistoryVersions, selectedVersionIndex]);

  // Gentle idle prefetch once the Live manifest is usable; the picker still
  // loads the index on demand if this has not finished.
  useEffect(() => {
    if (isHistoryRoute || selectedVersionIndex !== null) return;
    if (
      historyVersionsState.versions ||
      historyVersionsState.loading ||
      historyVersionsState.error
    ) {
      return;
    }
    if (manifestSource === 'archive' || manifestPhase !== 'ready' || manifestLocale !== locale) {
      return;
    }
    const idleWindow = window as Window & {
      requestIdleCallback?: (
        callback: () => void,
        options?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    let idleHandle: number | null = null;
    let timer: number | null = null;
    const prefetch = (): void => {
      void loadHistoryVersions();
    };
    if (idleWindow.requestIdleCallback) {
      idleHandle = idleWindow.requestIdleCallback(prefetch, { timeout: 2500 });
    } else {
      timer = window.setTimeout(prefetch, 1500);
    }
    return () => {
      if (idleHandle !== null) idleWindow.cancelIdleCallback?.(idleHandle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    historyVersionsState.error,
    historyVersionsState.loading,
    historyVersionsState.versions,
    isHistoryRoute,
    loadHistoryVersions,
    locale,
    manifestLocale,
    manifestPhase,
    manifestSource,
    selectedVersionIndex,
  ]);

  // A shared/pasted version must belong to the index AND ship a full snapshot.
  // Pre-February-2020 sqlite captures only have diff data, so they fall back to
  // Live with a notice that points at the History page.
  useEffect(() => {
    if (isHistoryRoute || selectedVersionIndex === null) return;
    if (!historyVersionsState.versions) {
      if (historyVersionsState.error) {
        setSelectedVersionIndex(null);
        syncBrowserHistory('replace');
        pushNotice({
          tone: 'warn',
          message:
            'Could not verify that archived manifest version — showing the Live manifest instead.',
        });
      }
      return;
    }
    const version = findVersionByIndex(historyVersionsState.versions, selectedVersionIndex);
    if (version && hasFullArchiveManifest(version)) return;
    setSelectedVersionIndex(null);
    syncBrowserHistory('replace');
    pushNotice({
      tone: 'warn',
      message: version
        ? `${formatManifestVersionDate(version.date)} only has diff data (pre-February 2020). Showing Live — open History to inspect that release.`
        : 'That archived manifest version is no longer available. Showing the Live manifest.',
    });
  }, [
    historyVersionsState.error,
    historyVersionsState.versions,
    isHistoryRoute,
    pushNotice,
    selectedVersionIndex,
    setSelectedVersionIndex,
    syncBrowserHistory,
  ]);

  // Keep the worker aligned with the pinned version (or Live). This also
  // re-activates an archive after the History page borrowed the worker for its
  // Live diff reconstruction.
  useEffect(() => {
    if (isHistoryRoute) return;
    const seq = ++manifestActivationSeqRef.current;
    // The URL hydration effect runs before this one in the same commit; read
    // the store so a shared `?v=` link never starts a throwaway Live boot.
    const targetVersionIndex = useExplorerStore.getState().selectedVersionIndex;

    if (targetVersionIndex === null) {
      archiveLocaleNoticeRef.current = null;
      void bootManifest(locale, bungieApiKey, false, { kind: 'live' }).catch(
        () => undefined,
      );
      return;
    }

    const versions = historyVersionsState.versions;
    if (!versions) {
      void loadHistoryVersions();
      return;
    }
    const version = findVersionByIndex(versions, targetVersionIndex);
    if (!version || !hasFullArchiveManifest(version)) return;

    const source = archiveSourceFromVersion(version);
    const activeSource = activeManifestSourceRef.current;
    const status = useExplorerStore.getState().manifestStatus;
    if (
      activeSource.kind === 'archive' &&
      activeSource.versionId === source.versionId &&
      status.source === 'archive' &&
      status.versionIndex === targetVersionIndex &&
      status.versionSignature.length > 0 &&
      status.phase !== 'error'
    ) {
      return;
    }

    if (status.source !== 'archive' || status.versionIndex !== targetVersionIndex) {
      // Revisions and diffs from the previous manifest are meaningless now.
      searchSeqRef.current++;
      const explorer = useExplorerStore.getState();
      if (isDeepSearchActive(explorer.query, explorer.deepSearch)) {
        manifestClient.cancelDeepSearch();
      }
      const diff = useDiffBucketStore.getState();
      diff.clearAll();
      if (diff.diffTabOpen) diff.closeDiffTab();
      // Results and dates belong to the outgoing manifest. Clear them now and
      // hold the boot skeleton until the new manifest has been searched, so
      // Live rows can never be read as if they came from the archive.
      explorer.setSearchResults([], 0, 0);
      setSearching(true);
    }

    void bootManifest('en', bungieApiKey, false, source)
      .then(() => {
        if (seq !== manifestActivationSeqRef.current) return;
        if (locale !== 'en' && archiveLocaleNoticeRef.current !== version.i) {
          archiveLocaleNoticeRef.current = version.i;
          pushNotice({
            tone: 'info',
            message:
              'Archived manifests are English-only — this version is shown in English.',
          });
        }
      })
      .catch((error: unknown) => {
        if (seq !== manifestActivationSeqRef.current) return;
        const previous = activeManifestSourceRef.current;
        const previousIndex = previous.kind === 'archive' ? previous.versionIndex : null;
        setSelectedVersionIndex(previousIndex);
        setSearching(false);
        syncBrowserHistory('replace');
        const reason = error instanceof Error ? error.message : '';
        pushNotice({
          tone: 'danger',
          message: `Could not load the ${formatManifestVersionDate(
            version.date,
          )} archived manifest${reason ? ` (${reason})` : ''}. Kept the previous manifest.`,
        });
        // The worker may have already reset its tables before a late archive
        // fetch failed. Re-boot the previous source to guarantee the kept
        // manifest is intact rather than trusting the old boot record.
        const previousLocale = previous.kind === 'archive' ? 'en' : locale;
        manifestBootRef.current = null;
        void bootManifest(previousLocale, bungieApiKey, false, previous).catch(
          (rollbackError: unknown) => {
            // Live failures already set the error state inside bootManifest.
            if (previous.kind !== 'archive') return;
            const detail =
              rollbackError instanceof Error ? rollbackError.message : '';
            setManifestStatus({
              phase: 'error',
              error: `Could not restore the previous archived manifest${detail ? ` (${detail})` : ''}.`,
            });
            pushNotice({
              tone: 'danger',
              message:
                'The previous manifest could not be restored. Reload the page to try again.',
            });
          },
        );
      });
  }, [
    bungieApiKey,
    bootManifest,
    historyVersionsState.versions,
    isHistoryRoute,
    loadHistoryVersions,
    locale,
    manifestActiveVersionIndex,
    manifestPhase,
    manifestSource,
    pushNotice,
    selectedVersionIndex,
    setManifestStatus,
    setSearching,
    setSelectedVersionIndex,
    syncBrowserHistory,
  ]);

  useEffect(
    () => startAppUpdateWatcher(markAppUpdateAvailable),
    [markAppUpdateAvailable],
  );

  // Remember the last Live build so the picker's Live row keeps useful context
  // while an archived version is active.
  useEffect(() => {
    if (manifestSource !== 'archive' && manifestVersion.length > 0) {
      setLiveBuildVersion((current) =>
        current === manifestVersion ? current : manifestVersion,
      );
    }
  }, [manifestSource, manifestVersion]);

  const manifestReady =
    !isHistoryRoute &&
    (selectedVersionIndex === null
      ? manifestSource !== 'archive' && manifestLocale === locale
      : manifestSource === 'archive' &&
        manifestActiveVersionIndex === selectedVersionIndex) &&
    (manifestIndexedEntryCount > 0 || manifestPhase === 'ready');

  const manifestSwitching =
    selectedVersionIndex === null
      ? manifestSource === 'archive'
      : manifestSource !== 'archive' ||
        manifestActiveVersionIndex !== selectedVersionIndex;

  useLayoutEffect(() => {
    if (lastManifestVersionRef.current === manifestVersionSignature) {
      return;
    }
    lastManifestVersionRef.current = manifestVersionSignature;
    clearInspectorCaches();
    detailLoadedTableCounts.clear();
    detailRefreshInFlight.clear();
  }, [manifestVersionSignature]);

  useEffect(() => {
    if (diffTabOpen && sessionsCount === 0 && !diffTabActive) {
      flushActiveInspectorDomScroll();
      useDiffBucketStore.getState().focusDiffTab();
    }
  }, [diffTabActive, diffTabOpen, sessionsCount]);

  // Background-resolve display names, icons & co-table flags for EVERY open tab
  // and EVERY history/future entry (including inactive tabs and hydrated URLs).
  // Re-runs when new tables finish loading so co-table disambiguation stays accurate.
  useEffect(() => {
    if (!manifestReady || !sessionRefSignature) {
      return;
    }
    const currentSessions = useExplorerStore.getState().sessions;
    const refsMap = new Map<string, { table: string; hash: number }>();
    for (const session of currentSessions) {
      for (const entry of session.history) {
        const key = `${entry.table}:${entry.hash}`;
        if (!refsMap.has(key)) {
          refsMap.set(key, { table: entry.table, hash: entry.hash });
        }
      }
    }
    if (refsMap.size === 0) {
      return;
    }
    let cancelled = false;
    void manifestClient
      .resolveSummaries([...refsMap.values()])
      .then((summaries) => {
        if (!cancelled && Object.keys(summaries).length > 0) {
          hydrateEntrySummaries(summaries);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [
    sessionRefSignature,
    manifestReady,
    manifestLoadedTableCount,
    hydrateEntrySummaries,
  ]);

  const deepSearchEnabled = isDeepSearchActive(debouncedQuery, deepSearch);
  const deepQuery = stripDeepSearchPrefix(debouncedQuery).trim();
  const useDeep = deepSearchEnabled && deepQuery.length > 0;
  const searchTable = filters.table;
  const regularSearchFilters = deepSearchEnabled ? null : filters;
  const effectiveSearchFilters = useMemo(
    () => regularSearchFilters ?? { ...createDefaultFilters(), table: searchTable },
    [regularSearchFilters, searchTable],
  );
  const effectiveSort = deepSearchEnabled ? 'relevance' : sortMode;
  const effectiveGrouping = deepSearchEnabled ? 'none' : groupBy;
  const effectivePrecedence = deepSearchEnabled ? 'standard' : queryPrecedence;
  const effectiveFuzziness = !deepSearchEnabled && fuzzySearch ? fuzziness : undefined;

  // Run committed searches and refresh them as indexed coverage grows.
  useEffect(() => {
    if (isHistoryRoute || (!manifestReady && (!deepSearchEnabled || useDeep))) return;
    const baseSearchKey = JSON.stringify(useDeep
      ? [debouncedQuery, useDeep, searchTable]
      : [debouncedQuery, deepSearchEnabled, effectiveSort, effectiveGrouping,
          effectiveSearchFilters, effectiveFuzziness !== undefined, effectivePrecedence]);
    const searchKey = useDeep ? baseSearchKey : `${baseSearchKey}|${effectiveFuzziness ?? ''}`;
    const baseChanged = baseSearchKey !== lastBaseKeyRef.current;
    lastBaseKeyRef.current = baseSearchKey;
    const initialLimit = initialResultLimit(useDeep);
    const limitSearchKeyChanged = searchKey !== lastLimitSearchKeyRef.current;
    const seq = ++searchSeqRef.current;

    if (limitSearchKeyChanged) {
      lastLimitSearchKeyRef.current = searchKey;
      if (resultLimit !== initialLimit) {
        setResultLimit(initialLimit);
        setLoadingMore(false);
        return;
      }
      setLoadingMore(false);
    }

    const limitChanged = resultLimit !== lastResultLimitRef.current;
    lastResultLimitRef.current = resultLimit;

    // The raw query can be ahead of its debounced search value. Do not issue a
    // second search for the previous query just because its result limit reset.
    if (useExplorerStore.getState().query !== debouncedQuery) {
      return;
    }

    const appliedSearch = { query: debouncedQuery, table: searchTable, deepSearch };
    if (deepSearchEnabled && !useDeep) {
      setSearchResults([], 0, 0, false, undefined, undefined, undefined, undefined, undefined, {
        appliedSearch,
      });
      return;
    }

    const isLimitExpansion = resultLimit > initialLimit;
    const isBackgroundIndexRefresh =
      !limitChanged && !useExplorerStore.getState().searching &&
      searchKey === lastSearchKeyRef.current;

    // Debounce only fuzziness-slider drags (~120ms) so it feels smooth; toggle
    // and every other change (query/filters/sort) runs immediately.
    const delay = isLimitExpansion
      ? 0
      : isBackgroundIndexRefresh
        ? 500
        : baseChanged || limitChanged || searchKey === lastSearchKeyRef.current
          ? 0
          : 120;

    const runSearch = (): void => {
      lastSearchKeyRef.current = searchKey;
      if (!isLimitExpansion && !isBackgroundIndexRefresh) {
        setSearching(true, useDeep);
      }

      const activeLimit = limitSearchKeyChanged ? initialLimit : resultLimit;
      const promise =
        useDeep
          ? manifestClient.deepSearch(deepQuery, effectiveSearchFilters, activeLimit)
          : manifestClient.search(
              debouncedQuery,
              effectiveSearchFilters,
              effectiveSort,
              activeLimit,
              effectiveFuzziness === undefined ? undefined : { enabled: true, threshold: effectiveFuzziness },
              effectivePrecedence,
              effectiveGrouping,
            );

      void promise
        .then((res) => {
          if (seq !== searchSeqRef.current) {
            return;
          }
          setSearchResults(
            res.items,
            res.totalMatches,
            res.durationMs,
            isBackgroundIndexRefresh || isLimitExpansion,
            res.hiddenUnnamedCount,
            res.scopeEntryCount,
            res.groups,
            res.versionDates,
            res.entryDatesStatus,
            {
              appliedSearch,
              hiddenUnnamedMatchCount: res.hiddenUnnamedMatchCount,
              deepSearchCoverage: res.deepSearchCoverage,
            },
          );
          setLoadingMore(false);
        })
        .catch(() => {
          if (seq === searchSeqRef.current) {
            setSearching(false);
            setLoadingMore(false);
          }
        });
    };

    if (delay === 0) {
      runSearch();
      return;
    }
    const timer = window.setTimeout(runSearch, delay);
    return () => window.clearTimeout(timer);
  }, [
    committedSearch,
    debouncedQuery,
    deepQuery,
    deepSearch,
    deepSearchEnabled,
    useDeep,
    searchTable,
    effectiveSearchFilters,
    effectiveSort,
    effectiveGrouping,
    effectiveFuzziness,
    effectivePrecedence,
    resultLimit,
    locale,
    isHistoryRoute,
    manifestReady,
    manifestIndexedEntryCount,
    manifestPhase,
    manifestVersionSignature,
    setSearchResults,
    setSearching,
  ]);

  useEffect(() => {
    if (!isHistoryRoute) return;
    searchSeqRef.current++;
    const { query, deepSearch: enabled } = useExplorerStore.getState();
    if (isDeepSearchActive(query, enabled)) manifestClient.cancelDeepSearch();
    setSearching(false);
    setLoadingMore(false);
  }, [isHistoryRoute, setSearching]);

  const loadMoreStep = useDeep ? 1000 : 10_000;

  const handleLoadMore = useCallback(() => {
    if (
      loadingMore ||
      useExplorerStore.getState().searching ||
      useExplorerStore.getState().query !== debouncedQuery ||
      resultLimit >= totalMatches
    ) {
      return;
    }
    const nextLimit = Math.min(totalMatches, resultLimit + loadMoreStep);
    if (nextLimit <= resultLimit) return;
    setLoadingMore(true);
    setResultLimit(nextLimit);
  }, [debouncedQuery, loadMoreStep, loadingMore, resultLimit, totalMatches]);

  const handleLoadAll = useCallback(() => {
    if (
      loadingMore ||
      useExplorerStore.getState().searching ||
      useExplorerStore.getState().query !== debouncedQuery ||
      resultLimit >= totalMatches
    ) {
      return;
    }
    setLoadingMore(true);
    setResultLimit(totalMatches);
  }, [debouncedQuery, loadingMore, resultLimit, totalMatches]);

  // Load selected definition progressively (instant cached/Lite -> full upgrade).
  const loadFullForCurrent = useCallback(
    (ref: DefinitionRef, seq: number) => {
      const cached = detailCache.get(cacheKey(ref.table, ref.hash));
      if (cached && !cached.isLite) {
        if (seq === detailSeqRef.current) {
          setDetail(cached);
          setDetailLoading(false);
          setLoadingFull(false);
        }
        return;
      }

      setLoadingFull(true);
      void manifestClient
        .getDefinition(ref.table, ref.hash, true)
        .then(async (payload) => {
          let full = cacheDefinition(payload);
          if (full.isLite) {
            // A preferred-full lookup can return its Lite fallback while the
            // item table is still streaming in the manifest worker. Wait for
            // that shared table load, then re-read the definition so this
            // inspector does not stay in a permanent “Loading full…” state.
            await manifestClient.loadTable(ref.table);
            full = cacheDefinition(
              await manifestClient.getDefinition(ref.table, ref.hash, true),
            );
          }
          if (seq !== detailSeqRef.current) {
            return;
          }
          setDetail(full);
          setDetailLoading(false);
          setLoadingFull(Boolean(full.isLite));
        })
        .catch(() => {
          if (seq === detailSeqRef.current) {
            setLoadingFull(false);
          }
        });
    },
    [],
  );

  useLayoutEffect(() => {
    const seq = ++detailSeqRef.current;
    if (!currentRef) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      setLoadingFull(false);
      setReferences(null);
      setReferencesLoading(false);
      setClarityEntry(null);
      setClarityLoading(false);
      return;
    }

    const key = cacheKey(currentRef.table, currentRef.hash);
    const cached = detailCache.get(key);
    const cachedRefs = referencesCache.get(key);
    setDetailError(null);
    setReferences(cachedRefs ? cachedRefs.data : null);
    setReferencesLoading(false);

    if (cached) {
      setDetail(cached);
      setDetailLoading(false);
      setLoadingFull(Boolean(cached.isLite && manifestReady));
      const dp = cached.data.displayProperties as
        | { name?: string; icon?: string }
        | undefined;
      const resolvedName =
        (typeof dp?.name === 'string' && dp.name.trim()) ||
        (typeof cached.data.statName === 'string' && cached.data.statName.trim()) ||
        (typeof cached.data.progressDescription === 'string' &&
          cached.data.progressDescription.trim()) ||
        '';
      updateEntryMeta(cached.table, cached.hash, {
        ...(resolvedName ? { label: resolvedName } : {}),
        ...(typeof dp?.icon === 'string' ? { icon: dp.icon } : {}),
        hasCoTables: cached.coTables.length > 0,
      });
      if (cached.isLite && manifestReady) {
        loadFullForCurrent(currentRef, seq);
      }
    } else {
      setDetail(null);
      setDetailLoading(true);
      setLoadingFull(false);
    }

    const clarityRelevant =
      currentRef.table === 'DestinyInventoryItemDefinition' ||
      currentRef.table === 'DestinySandboxPerkDefinition';
    if (showClarityDescriptions && clarityRelevant) {
      const cachedClarity = clarityCache.get(key);
      if (cachedClarity !== undefined) {
        setClarityEntry(cachedClarity);
        setClarityLoading(false);
      } else if (manifestReady) {
        setClarityEntry(null);
        setClarityLoading(true);
        void manifestClient
          .getClarityDescription(currentRef.hash)
          .then((entry) => {
            const value = entry ?? null;
            clarityCache.set(key, value);
            if (seq === detailSeqRef.current) {
              setClarityEntry(value);
              setClarityLoading(false);
            }
          })
          .catch(() => {
            if (seq === detailSeqRef.current) {
              setClarityLoading(false);
            }
          });
      } else {
        setClarityEntry(null);
        setClarityLoading(false);
      }
    } else {
      setClarityEntry(null);
      setClarityLoading(false);
    }

    if (cached || !manifestReady) {
      if (
        cached &&
        manifestReady &&
        (detailLoadedTableCounts.get(key) ?? 0) < manifestLoadedTableCount &&
        (detailRefreshInFlight.get(key) ?? -1) < manifestLoadedTableCount
      ) {
        const refreshCount = manifestLoadedTableCount;
        detailRefreshInFlight.set(key, refreshCount);
        void manifestClient
          .getDefinition(currentRef.table, currentRef.hash, true)
          .then((payload) => {
            cacheDefinition(payload, refreshCount);
            if (
              payload.isLite &&
              useExplorerStore.getState().manifestStatus.loadedTableCount > refreshCount
            ) {
              detailLoadedTableCounts.set(key, refreshCount);
            }
            if (seq === detailSeqRef.current) {
              const refreshed = detailCache.get(key);
              if (refreshed) setDetail(refreshed);
            }
          })
          .catch(() => undefined)
          .finally(() => {
            if (detailRefreshInFlight.get(key) === refreshCount) {
              detailRefreshInFlight.delete(key);
            }
          });
      }
      return;
    }

    void manifestClient
      .getDefinition(currentRef.table, currentRef.hash, false)
      .then((payload) => {
        const resolved = cacheDefinition(payload);
        if (seq !== detailSeqRef.current) {
          return;
        }
        setDetail(resolved);
        setDetailLoading(false);
        const dp = resolved.data.displayProperties as
          | { name?: string; icon?: string }
          | undefined;
        const resolvedName =
          (typeof dp?.name === 'string' && dp.name.trim()) ||
          (typeof resolved.data.statName === 'string' &&
            resolved.data.statName.trim()) ||
          (typeof resolved.data.progressDescription === 'string' &&
            resolved.data.progressDescription.trim()) ||
          '';
        updateEntryMeta(resolved.table, resolved.hash, {
          ...(resolvedName ? { label: resolvedName } : {}),
          ...(typeof dp?.icon === 'string' ? { icon: dp.icon } : {}),
          hasCoTables: resolved.coTables.length > 0,
        });
        if (resolved.isLite) {
          loadFullForCurrent(currentRef, seq);
        }
      })
      .catch((err: unknown) => {
        if (seq !== detailSeqRef.current) {
          return;
        }
        setDetail(null);
        setDetailLoading(false);
        setDetailError(
          err instanceof Error ? err.message : 'Unable to load this definition.',
        );
      });
  }, [
    currentRef?.table,
    currentRef?.hash,
    locale,
    manifestReady,
    manifestLoadedTableCount,
    manifestVersionSignature,
    showClarityDescriptions,
    detailReloadCounter,
    loadFullForCurrent,
    updateEntryMeta,
  ]);

  // Variants are deliberately scanned only when their sub-tab is selected.
  useLayoutEffect(() => {
    if (!currentRef) {
      setVariants([]);
      setVariantsLoading(false);
      return;
    }

    const key = cacheKey(currentRef.table, currentRef.hash);
    const cached = variantsCache.get(key);
    if (cached !== undefined) {
      setVariants(cached);
      setVariantsLoading(false);
      return;
    }

    setVariants([]);
    if (activeTab !== 'variants' || !manifestReady) {
      setVariantsLoading(false);
      return;
    }

    let cancelled = false;
    setVariantsLoading(true);
    void manifestClient
      .getVariants(currentRef.table, currentRef.hash)
      .then((list) => {
        variantsCache.set(key, list);
        if (!cancelled) {
          setVariants(list);
          setVariantsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setVariants([]);
          setVariantsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    currentRef?.table,
    currentRef?.hash,
    locale,
    activeTab,
    manifestReady,
    manifestVersionSignature,
    detailReloadCounter,
  ]);

  // Reverse references use stale-while-revalidate as additional tables load.
  useLayoutEffect(() => {
    if (!currentRef) {
      setReferences(null);
      setReferencesLoading(false);
      return;
    }

    const key = cacheKey(currentRef.table, currentRef.hash);
    const cached = referencesCache.get(key);
    if (activeTab !== 'references') {
      setReferences(cached ? cached.data : null);
      setReferencesLoading(false);
      return;
    }

    if (cached) {
      setReferences(cached.data);
      setReferencesLoading(false);
      if (
        cached.loadedTableCount === manifestLoadedTableCount ||
        !manifestReady
      ) {
        return;
      }
    } else {
      setReferences(null);
      if (!manifestReady) {
        setReferencesLoading(false);
        return;
      }
      setReferencesLoading(true);
    }

    let cancelled = false;
    const loadedTableCount = manifestLoadedTableCount;
    void manifestClient
      .getReverseReferences(currentRef.hash, currentRef.table)
      .then((data) => {
        referencesCache.set(key, { data, loadedTableCount });
        if (!cancelled) {
          setReferences(data);
          setReferencesLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setReferencesLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    currentRef?.table,
    currentRef?.hash,
    locale,
    activeTab,
    manifestLoadedTableCount,
    manifestVersionSignature,
    manifestReady,
    refReloadCounter,
    detailReloadCounter,
  ]);

  const hasAllItems = useExplorerStore((s) =>
    s.tables.some(({ name, hasFullData }) => name === 'DestinyInventoryItemDefinition' && hasFullData),
  );
  const overviewData = useOverviewData({
    target: currentRef,
    enabled: activeTab === 'overview' && !isHistoryRoute,
    ready: manifestReady && !manifestSwitching,
    loadedTableCount: manifestLoadedTableCount,
    isPartial: detail === null || detail.isLite === true,
    hasAllItems,
    detail,
    showClarity: showClarityDescriptions,
    scope: `${locale}:${manifestVersionSignature ?? ''}:${detailReloadCounter}`,
  });

  const activeBaseKey = diffBaseKey ?? '';
  const activeTargetKey = diffTargetKey ?? '';

  // Keep each cached side visible while its definition refreshes.
  const loadDiffSide = useCallback(
    (
      key: string,
      setSide: typeof setBaseDetailState,
    ): (() => void) | undefined => {
      if (!diffTabOpen || isHistoryRoute) return;
      const item = key ? useDiffBucketStore.getState().items.find((entry) => entry.key === key) : null;
      if (!item) {
        setSide({ key: '', detail: null, loading: false });
        return;
      }
      const cached = detailCache.get(key) ?? null;
      if (cached) fillDiffBucketSummary(key, cached);
      const cachedTableCount = detailLoadedTableCounts.get(key) ?? 0;
      const shouldRefresh =
        !cached || Boolean(cached.isLite) || cachedTableCount < manifestLoadedTableCount;
      setSide((previous) => {
        const detail = cached ?? (previous.key === key ? previous.detail : null);
        return { key, detail, loading: !detail && manifestReady };
      });
      if (!manifestReady || !shouldRefresh) return;

      let cancelled = false;
      const refreshCount = manifestLoadedTableCount;
      void manifestClient
        .getDefinition(item.table, item.hash, true)
        .then(async (payload) => {
          let full = cacheDefinition(payload, refreshCount);
          if (full.isLite) {
            await manifestClient.loadTable(item.table);
            full = cacheDefinition(
              await manifestClient.getDefinition(item.table, item.hash, true),
              useExplorerStore.getState().manifestStatus.loadedTableCount,
            );
          }
          if (!cancelled) {
            fillDiffBucketSummary(key, full);
            setSide({ key, detail: full, loading: false });
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setSide((previous) => {
              if (previous.key !== key) return previous;
              const detail = detailCache.get(key) ?? previous.detail;
              const error = detail
                ? null
                : err instanceof Error
                  ? err.message
                  : 'Could not load definition.';
              return { key, detail, loading: false, error };
            });
          }
        });
      return () => {
        cancelled = true;
      };
    },
    [diffTabOpen, isHistoryRoute, locale, manifestLoadedTableCount, manifestReady, manifestVersionSignature],
  );
  useEffect(
    () => loadDiffSide(activeBaseKey, setBaseDetailState),
    [activeBaseKey, diffRetries.base, loadDiffSide],
  );
  useEffect(
    () => loadDiffSide(activeTargetKey, setTargetDetailState),
    [activeTargetKey, diffRetries.target, loadDiffSide],
  );

  const handleRetryDiffSide = useCallback((side: DiffSide) => {
    const bucket = useDiffBucketStore.getState();
    if (bucket.baseKey !== diffBaseKey || bucket.targetKey !== diffTargetKey) return;
    setDiffRetries((current) => ({ ...current, [side]: current[side] + 1 }));
  }, [diffBaseKey, diffTargetKey]);

  // Actions
  const handleLoadTable = useCallback(
    (table: string, announce = true) => {
      if (tableLoadsInFlight.current.has(table)) return;
      tableLoadsInFlight.current.add(table);
      setTableLoadErrors((current) => {
        if (!(table in current)) return current;
        const next = { ...current };
        delete next[table];
        return next;
      });
      void manifestClient
        .loadTable(table)
        .then(() => {
          setRefReloadCounter((c) => c + 1);
          if (announce) {
            pushNotice({ tone: 'info', message: `Loaded ${getShortTableName(table)}` });
          }
        })
        .catch((err: unknown) => {
          const message = err instanceof Error
            ? err.message
            : `Failed to load ${getShortTableName(table)}.`;
          setTableLoadErrors((current) => ({ ...current, [table]: message }));
          pushNotice({ tone: 'danger', message });
        })
        .finally(() => {
          tableLoadsInFlight.current.delete(table);
        });
    },
    [pushNotice],
  );

  useEffect(() => {
    if (!manifestReady || !selectedTableStatus || selectedTableStatus.loaded ||
      selectedTableStatus.loading || tableLoadErrors[selectedTableStatus.name]) return;
    handleLoadTable(selectedTableStatus.name, false);
  }, [handleLoadTable, manifestReady, selectedTableStatus, tableLoadErrors]);

  const handleLoadAllTables = useCallback(() => {
    pushNotice({ tone: 'info', message: 'Loading remaining manifest tables…' });
    const ready = isHistoryRoute
      ? bootManifest(locale, bungieApiKey, false, { kind: 'live' })
      : Promise.resolve();
    void ready
      .then(() => manifestClient.loadAllTables())
      .then(() => {
        setRefReloadCounter((c) => c + 1);
        pushNotice({ tone: 'info', message: 'Loaded all manifest tables' });
      })
      .catch((err: unknown) => {
        pushNotice({
          tone: 'danger',
          message:
            err instanceof Error ? err.message : 'Failed loading all manifest tables.',
        });
      });
  }, [bootManifest, bungieApiKey, isHistoryRoute, locale, pushNotice]);

  const handleCheckUpdates = useCallback(() => {
    if (useExplorerStore.getState().manifestStatus.source === 'archive') {
      pushNotice({
        tone: 'info',
        message:
          'Archived manifests never update. Return to Live to check Bungie for a newer manifest.',
      });
      return;
    }
    void checkForAppUpdate().then((result) => {
      if (result.updateAvailable && result.latestBuildId) {
        markAppUpdateAvailable(result.latestBuildId);
      }
    });

    const ready = isHistoryRoute
      ? bootManifest(locale, bungieApiKey, false, { kind: 'live' })
      : Promise.resolve();
    void ready
      .then(() => manifestClient.checkForUpdates())
      .then((res) => {
        if (res.error) {
          pushNotice({ tone: 'warn', message: res.error });
        } else if (res.hasUpdate) {
          pushNotice({
            tone: 'info',
            message: 'New Destiny 2 manifest version available',
            actionLabel: 'Update now',
            onAction: () => {
              // Updating always means Live; an archived pin would otherwise
              // re-activate on the next effect pass and discard the refresh.
              const explorer = useExplorerStore.getState();
              if (explorer.selectedVersionIndex !== null) {
                explorer.setSelectedVersionIndex(null);
                syncBrowserHistory('replace');
              }
              void bootManifest(locale, bungieApiKey, true);
            },
          });
        } else {
          const currentVer = useExplorerStore.getState().manifestStatus.version;
          pushNotice({
            tone: 'info',
            message: `Manifest is up to date${currentVer ? ` (${currentVer})` : ''}`,
          });
        }
      })
      .catch((err: unknown) => {
        pushNotice({
          tone: 'warn',
          message: err instanceof Error ? err.message : 'Update check failed.',
        });
      });
  }, [
    bootManifest,
    bungieApiKey,
    isHistoryRoute,
    locale,
    markAppUpdateAvailable,
    pushNotice,
    syncBrowserHistory,
  ]);

  const handleReloadApp = useCallback(() => {
    // Reloading the current document naturally retains its URL hash.
    window.location.reload();
  }, []);

  const handleOpenChangelog = useCallback(() => {
    setChangelogState({
      shouldAutoOpen: false,
      expandedVersions: [LATEST_CHANGELOG_VERSION],
      unseenVersions: [],
    });
    setChangelogOpen(true);
  }, []);

  const handleCloseChangelog = useCallback(() => {
    writeLastSeenChangelogVersion(LATEST_CHANGELOG_VERSION);
    setChangelogState((state) => ({ ...state, unseenVersions: [] }));
    setChangelogOpen(false);
  }, []);

  const handleClearCache = useCallback(() => {
    clearInspectorCaches();
    detailLoadedTableCounts.clear();
    detailRefreshInFlight.clear();
    const source: ManifestSource = selectedVersion
      ? archiveSourceFromVersion(selectedVersion)
      : { kind: 'live' };
    const targetLocale = source.kind === 'archive' ? 'en' : locale;
    void manifestClient
      .clearCache()
      .then(() => {
        pushNotice({ tone: 'info', message: 'Cleared manifest cache' });
        void bootManifest(targetLocale, bungieApiKey, true, source).catch(() => undefined);
      })
      .catch(() => {
        pushNotice({ tone: 'danger', message: 'Failed to clear cache.' });
      });
  }, [bootManifest, bungieApiKey, locale, pushNotice, selectedVersion]);

  const handleLocaleChange = useCallback(
    (nextLocale: BungieLocale) => {
      clearInspectorCaches();
      detailLoadedTableCounts.clear();
      detailRefreshInFlight.clear();
      const explorer = useExplorerStore.getState();
      const leavingArchive = nextLocale !== 'en' && explorer.selectedVersionIndex !== null;
      if (leavingArchive) {
        explorer.setSelectedVersionIndex(null);
        syncBrowserHistory('replace');
      }
      setLocale(nextLocale);
      pushNotice({
        tone: 'info',
        message: leavingArchive
          ? `Switched to the Live manifest — archived versions are English-only (${nextLocale}).`
          : `Switched language to ${nextLocale}`,
      });
    },
    [pushNotice, setLocale, syncBrowserHistory],
  );

  /** Explicit version picks push a browser history point; fallbacks replace. */
  const handleSelectManifestVersion = useCallback(
    (versionIndex: number | null) => {
      const explorer = useExplorerStore.getState();
      if (versionIndex === explorer.selectedVersionIndex) return;
      if (versionIndex !== null) {
        const version = historyVersionsState.versions
          ? findVersionByIndex(historyVersionsState.versions, versionIndex)
          : undefined;
        if (version && !hasFullArchiveManifest(version)) {
          pushNotice({
            tone: 'warn',
            message: `${formatManifestVersionDate(version.date)} only has diff data (pre-February 2020). Open History to inspect that release.`,
          });
          return;
        }
      }
      explorer.setSelectedVersionIndex(versionIndex);
      syncBrowserHistory('push');
    },
    [historyVersionsState.versions, pushNotice, syncBrowserHistory],
  );

  const handleReturnToLiveManifest = useCallback(() => {
    const explorer = useExplorerStore.getState();
    if (explorer.selectedVersionIndex !== null) {
      handleSelectManifestVersion(null);
    }
    // The History page skips the explorer's activation effect and may leave the
    // worker on an archive even after the pin is gone. The button must always
    // mean "the worker serves Live", not merely "the URL has no `v`".
    if (explorer.manifestStatus.source === 'archive') {
      void bootManifest(locale, bungieApiKey, false, { kind: 'live' }).catch(
        () => undefined,
      );
    }
  }, [bootManifest, bungieApiKey, handleSelectManifestVersion, locale]);

  const handleOpenResult = useCallback(
    (item: SearchResultItem) => {
      const collector = useCollectorStore.getState();
      if (collector.collectMode) {
        const existed = collector.hasItem(item.table, item.hash);
        collector.toggleItem({
          table: item.table,
          hash: item.hash,
          name: item.name,
          subtitle: item.subtitle,
          icon: item.icon,
        });
        pushNotice({
          tone: 'info',
          message: existed
            ? `Removed ${item.name || item.hash}`
            : `Collected ${item.name || item.hash}`,
        });
        return;
      }

      const appliedSearch = useExplorerStore.getState().appliedSearch;
      if (appliedSearch) {
        const { query, table, deepSearch: appliedDeepSearch } = appliedSearch;
        useSearchHistoryStore.getState().recordSearch(
          query,
          { table, deepSearch: appliedDeepSearch },
          'result',
        );
      }

      const wasMobileInspectorOpen = useExplorerStore.getState().mobileInspectorOpen;
      const fromResults = isNarrowLayout && !wasMobileInspectorOpen;
      if (fromResults) syncBrowserHistory('replace');
      flushActiveInspectorDomScroll();
      const rawFilter = item.deepMatch && appliedSearch
        ? stripDeepSearchPrefix(appliedSearch.query).trim()
        : undefined;

      // Clicking any entry in the searchable results pane always opens a new tab on Pretty.
      openInNewTab(
        {
          table: item.table,
          hash: item.hash,
          label: item.name || undefined,
          icon: item.icon,
        },
        true,
        rawFilter && rawFilter.length > 0 ? rawFilter : undefined,
      );
      syncBrowserHistory(fromResults ? 'push' : 'replace', fromResults);
    },
    [isNarrowLayout, openInNewTab, pushNotice, syncBrowserHistory],
  );

  const handleNavigateRef = useCallback(
    (ref: DefinitionRef, inNewTab = false) => {
      flushActiveInspectorDomScroll();
      // Following links in the Overview keeps showing overviews.
      const tab = useExplorerStore.getState().activeTab === 'overview' ? 'overview' : undefined;

      if (inNewTab) {
        openInNewTab(ref, true, undefined, tab);
        syncBrowserHistory('replace');
        return;
      }

      const prevState = useExplorerStore.getState();
      const prevActive =
        prevState.activeSessionIndex >= 0
          ? prevState.sessions[prevState.activeSessionIndex]
          : undefined;
      const prevHistoryIndex = prevActive?.historyIndex ?? -1;

      if (prevActive) {
        const curHist = window.history.state as Partial<HistoryTabState> | null;
        if (
          !curHist?.manifestExplorer ||
          curHist.sessionId !== prevActive.id ||
          curHist.historyIndex !== prevActive.historyIndex
        ) {
          syncBrowserHistory('replace');
        }
      }

      navigateInTab(ref, undefined, tab);

      const nextState = useExplorerStore.getState();
      const nextActive =
        nextState.activeSessionIndex >= 0
          ? nextState.sessions[nextState.activeSessionIndex]
          : undefined;

      if (
        !isNarrowLayout &&
        nextActive &&
        prevActive &&
        nextActive.id === prevActive.id &&
        nextActive.historyIndex !== prevHistoryIndex
      ) {
        syncBrowserHistory('push');
      } else {
        syncBrowserHistory('replace');
      }
    },
    [isNarrowLayout, navigateInTab, openInNewTab, syncBrowserHistory],
  );

  // Unified Back / Forward / Timeline Jump — keeps browser history cursor in lockstep
  const handleJumpToHistoryIndex = useCallback(
    (targetIdx: number) => {
      const st = useExplorerStore.getState();
      const active =
        st.activeSessionIndex >= 0 ? st.sessions[st.activeSessionIndex] : undefined;
      if (
        !active ||
        targetIdx < 0 ||
        targetIdx >= active.history.length ||
        targetIdx === active.historyIndex
      ) {
        return;
      }

      flushActiveInspectorDomScroll();

      if (isNarrowLayout) {
        if (jumpToHistoryIndex(targetIdx)) {
          syncBrowserHistory('replace');
        }
        return;
      }

      const curHist = window.history.state as Partial<HistoryTabState> | null;
      const maxPushed = maxPushedBySessionRef.current.get(active.id) ?? -1;
      if (
        curHist?.manifestExplorer &&
        curHist.sessionId === active.id &&
        curHist.historyIndex === active.historyIndex &&
        targetIdx <= maxPushed
      ) {
        window.history.go(targetIdx - active.historyIndex);
        return;
      }

      if (jumpToHistoryIndex(targetIdx)) {
        syncBrowserHistory('replace');
      }
    },
    [isNarrowLayout, jumpToHistoryIndex, syncBrowserHistory],
  );

  const handleNavigateBack = useCallback(() => {
    const st = useExplorerStore.getState();
    const active =
      st.activeSessionIndex >= 0 ? st.sessions[st.activeSessionIndex] : undefined;
    if (!active || active.historyIndex <= 0) {
      return;
    }
    handleJumpToHistoryIndex(active.historyIndex - 1);
  }, [handleJumpToHistoryIndex]);

  const handleNavigateForward = useCallback(() => {
    const st = useExplorerStore.getState();
    const active =
      st.activeSessionIndex >= 0 ? st.sessions[st.activeSessionIndex] : undefined;
    if (!active || active.historyIndex >= active.history.length - 1) {
      return;
    }
    handleJumpToHistoryIndex(active.historyIndex + 1);
  }, [handleJumpToHistoryIndex]);

  const handleOpenHelp = useCallback(() => setHelpOpen(true), []);
  const handleRetryBoot = useCallback(() => {
    // Retry the version the URL/store currently asks for, not merely the last
    // source that happened to boot successfully.
    const selected = useExplorerStore.getState().selectedVersionIndex;
    const version =
      selected !== null && historyVersionsState.versions
        ? findVersionByIndex(historyVersionsState.versions, selected)
        : undefined;
    const source: ManifestSource =
      version && hasFullArchiveManifest(version)
        ? archiveSourceFromVersion(version)
        : { kind: 'live' };
    return bootManifest(
      source.kind === 'archive' ? 'en' : locale,
      bungieApiKey,
      true,
      source,
    );
  }, [bootManifest, bungieApiKey, historyVersionsState.versions, locale]);
  const handleLoadFullItem = useCallback(() => {
    if (currentRef) {
      loadFullForCurrent(currentRef, detailSeqRef.current);
    }
  }, [currentRef, loadFullForCurrent]);
  const handleRetryDetail = useCallback(() => {
    if (currentRef) {
      evictInspectorEntry(currentRef.table, currentRef.hash);
    }
    setDetailReloadCounter((count) => count + 1);
  }, [currentRef]);
  const handleToggleRail = useCallback(() => toggleRail(), [toggleRail]);
  const handleRailResize = useCallback((width: number) => setRailWidth(width), [setRailWidth]);
  const handleResultsResize = useCallback(
    (width: number) => setResultsWidth(width),
    [setResultsWidth],
  );

  const handleSwitchSession = useCallback(
    (index: number) => {
      flushActiveInspectorDomScroll();
      switchSession(index);
      syncBrowserHistory('replace');
    },
    [switchSession, syncBrowserHistory],
  );

  const handleResultKey = useCallback((key: string): boolean => {
    const state = useExplorerStore.getState();
    const { selectedResultIndex, results, resultGroups, collapsedResultGroups } = state;
    if (key === 'Enter' && results[selectedResultIndex]) {
      handleOpenResult(results[selectedResultIndex]);
      return true;
    }
    if (results.length === 0) return false;
    const direction = key === 'ArrowDown' || key === 'j' ? 1
      : key === 'ArrowUp' || key === 'k' ? -1
        : null;
    if (direction === null) return false;
    state.setSelectedResultIndex(
      nextVisibleResultIndex(
        selectedResultIndex,
        direction,
        results,
        groupBy,
        resultGroups,
        collapsedResultGroups,
      ),
    );
    return true;
  }, [groupBy, handleOpenResult]);

  // Capture the search shortcuts before the browser inserts text or opens its UI.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      const overlay = '[role="dialog"], [data-popover], [data-select-popup]';
      if (target?.closest(overlay)) return;
      if (event.key === 'Escape') {
        const owner = '[data-escape-owner="true"]';
        const activePanel = useDiffBucketStore.getState().diffTabActive
          ? 'aside[aria-label="Definition inspector"]'
          : '[data-inspector-panel-active="true"]';
        if (document.querySelector(overlay) || target?.closest(owner) ||
            workspaceRef.current?.querySelector(`${activePanel} ${owner}:not([hidden] *)`)) {
          return;
        }
      }
      const interactive = Boolean(target?.closest(INTERACTIVE_CONTROL));

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopPropagation();
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
        return;
      }

      if (!interactive && event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        handleNavigateBack();
        return;
      }

      if (!interactive && event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        handleNavigateForward();
        return;
      }

      const { diffTabOpen: liveDiffTabOpen, diffTabActive: liveDiffTabActive } =
        useDiffBucketStore.getState();

      if (event.altKey && event.key.toLowerCase() === 'w' && (currentRef || liveDiffTabOpen)) {
        event.preventDefault();
        if (liveDiffTabActive) {
          useDiffBucketStore.getState().closeDiffTab();
          if (sessionsCount === 0) setMobileInspectorOpen(false);
        } else if (sessionsCount > 1) {
          closeSession(activeSessionIndex);
        } else {
          closeInspector();
        }
        return;
      }

      if (
        (event.key === '/' || event.code === 'NumpadDivide') &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !isTextInputTarget(target)
      ) {
        event.preventDefault();
        event.stopPropagation();
        // Focus on the next frame so the browser never delivers '/' as text input.
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
        return;
      }

      if (isEditableTarget(target)) {
        if (target === searchInputRef.current) return;
        const isClosedSelectTrigger =
          target instanceof HTMLElement &&
          Boolean(target.closest('[data-select-trigger]')) &&
          !document.querySelector('[data-select-open]');
        if (!(event.key === 'Escape' && isClosedSelectTrigger)) {
          if (event.key === 'Escape') {
            (target as HTMLElement).blur();
          }
          return;
        }
      }

      if (isHistoryRoute) return;

      if (event.key === '?' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        setHelpOpen((prev) => !prev);
        return;
      }

      if (event.key === 'Escape') {
        if (helpOpen) {
          setHelpOpen(false);
          return;
        }
        if (liveDiffTabActive) {
          useDiffBucketStore.getState().closeDiffTab();
          if (sessionsCount === 0) setMobileInspectorOpen(false);
        } else if (currentRef) {
          closeInspector();
        }
        return;
      }

      if (interactive) return;
      if (!event.ctrlKey && !event.metaKey && !event.altKey && handleResultKey(event.key)) {
        event.preventDefault();
        return;
      }

      if (currentRef && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const digit = Number(event.key);
        if (digit >= 1 && digit <= TAB_KEYS.length) {
          const tab = TAB_KEYS[digit - 1];
          if (tab) {
            event.preventDefault();
            flushActiveInspectorDomScroll();
            setActiveTab(tab);
            return;
          }
        }

        if (event.key === 'c') {
          event.preventDefault();
          void navigator.clipboard
            .writeText(String(currentRef.hash))
            .then(() =>
              pushNotice({ tone: 'info', message: `Copied hash ${currentRef.hash}` }),
            );
          return;
        }

        if (event.key === 'C' && detail) {
          event.preventDefault();
          void navigator.clipboard
            .writeText(JSON.stringify(detail.data, null, 2))
            .then(() => pushNotice({ tone: 'info', message: 'Copied definition JSON' }));
          return;
        }

        if (event.key === 'a' && detail) {
          event.preventDefault();
          const dp = detail.data.displayProperties as
            | { name?: string; icon?: string }
            | undefined;
          const name = dp?.name || `${getShortTableName(currentRef.table)} ${currentRef.hash}`;
          const col = useCollectorStore.getState();
          const existed = col.hasItem(currentRef.table, currentRef.hash);
          col.toggleItem({
            table: currentRef.table,
            hash: currentRef.hash,
            name,
            subtitle: getShortTableName(currentRef.table),
            icon: dp?.icon,
          });
          pushNotice({
            tone: 'info',
            message: existed ? 'Removed from collector' : 'Added to collector',
          });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    activeSessionIndex,
    closeInspector,
    closeSession,
    currentRef,
    detail,
    handleNavigateBack,
    handleNavigateForward,
    handleResultKey,
    helpOpen,
    isHistoryRoute,
    pushNotice,
    sessionsCount,
    setActiveTab,
    setMobileInspectorOpen,
  ]);

  // The inspector owns the leftover width on desktop, so the results list keeps
  // its own persisted width and never shrinks when the tables rail opens.
  const inspectorOpen = Boolean(currentRef || diffTabOpen);
  const effectiveRailWidth = railCollapsed ? 16 : railWidth;
  const resultsMaxWidth = maxResultsWidth(workspaceWidth, effectiveRailWidth);
  const renderedResultsWidth = clampResultsWidth(resultsWidth, resultsMaxWidth);
  const resultsOwnedWidth = !isNarrowLayout && inspectorOpen && !inspectorMaximized;

  return (
    <div className={styles.shell}>
      <Header
        searchInputRef={searchInputRef}
        activePage={isHistoryRoute ? 'history' : 'explorer'}
        onNavigatePage={navigatePage}
        onCheckUpdates={handleCheckUpdates}
        onClearCache={handleClearCache}
        onLoadAllTables={handleLoadAllTables}
        onOpenHelp={handleOpenHelp}
        onOpenChangelog={handleOpenChangelog}
        onLocaleChange={handleLocaleChange}
        onSelectTable={setTableFilter}
        onSearchCommit={commitSearch}
        onResultKey={handleResultKey}
        diffCount={diffBucketItems.length}
        diffTabOpen={diffTabOpen}
        onOpenDiff={handleOpenDiffFromMenu}
        selectedVersionIndex={selectedVersionIndex}
        manifestVersions={historyVersionsState.versions}
        manifestVersionsLoading={historyVersionsState.loading}
        manifestVersionsError={historyVersionsState.error}
        onOpenManifestVersions={() => {
          void loadHistoryVersions();
        }}
        onRetryManifestVersions={retryHistoryVersions}
        onSelectManifestVersion={handleSelectManifestVersion}
        manifestVersionDate={selectedVersionDate}
        manifestVersionBuild={selectedVersionBuild}
        liveBuildVersion={liveBuildVersion}
        manifestSwitching={manifestSwitching}
        onSwitchToLiveManifest={handleReturnToLiveManifest}
      />

      {appUpdateAvailable &&
        !appUpdateDismissed &&
        manifestSource !== 'archive' && (
        <section className={styles.updateNotice} role="status" aria-live="polite">
          <p className={styles.updateNoticeMessage}>
            A new version of Manifest Explorer is available.
          </p>
          <button
            type="button"
            className={styles.updateReload}
            onClick={handleReloadApp}
          >
            Reload now
          </button>
          <button
            type="button"
            className={styles.updateDismiss}
            onClick={() => setAppUpdateDismissed(true)}
            aria-label="Dismiss update notice"
          >
            Dismiss
          </button>
        </section>
      )}

      <main ref={workspaceRef} className={styles.workspace}>
        {isHistoryRoute ? (
          <Suspense
            fallback={
              <div
                role="status"
                style={{ padding: '1rem', color: 'var(--text-muted)' }}
              >
                Loading manifest history…
              </div>
            }
          >
            <LazyManifestHistoryPage
              versionIndex={historyVersionIndex}
              onSelectVersion={selectHistoryVersion}
              onNavigateExplorer={navigateExplorerDefinition}
              ensureManifestInitialized={ensureLiveManifestInitialized}
            />
          </Suspense>
        ) : (
          <>
            <TableRail
              width={railWidth}
              collapsed={railCollapsed}
              onToggleCollapse={handleToggleRail}
              onResize={handleRailResize}
              onSelectTable={setTableFilter}
              onLoadTable={handleLoadTable}
              onLoadAllTables={handleLoadAllTables}
            />

            {(isNarrowLayout
              ? !mobileInspectorOpen
              : !inspectorMaximized) && (
              <ResultsPane
                paneRef={resultsPaneRef}
                width={renderedResultsWidth}
                maxWidth={resultsMaxWidth}
                ownedWidth={resultsOwnedWidth}
                onOpenItem={handleOpenResult}
                onRetryBoot={handleRetryBoot}
                onLoadMore={handleLoadMore}
                onLoadAll={handleLoadAll}
                loadMoreStep={loadMoreStep}
                loadingMore={loadingMore}
                selectedTableError={tableLoadErrors[filters.table]}
                onRetryTable={handleLoadTable}
                onBeforeFocusDiff={flushActiveInspectorDomScroll}
              />
            )}

            {(currentRef || diffTabOpen) && (!isNarrowLayout || mobileInspectorOpen) && (
              <Suspense fallback={null}>
                <LazyDefinitionInspector
                  width={renderedResultsWidth}
                  resultsMaxWidth={resultsMaxWidth}
                  resultsPaneRef={resultsPaneRef}
                  workspaceWidth={workspaceWidth}
                  railWidth={effectiveRailWidth}
                  onResize={handleResultsResize}
                  currentRef={currentRef}
                  detail={manifestSwitching ? null : detail}
                  loading={manifestSwitching || detailLoading}
                  loadingFull={loadingFull}
                  error={detailError}
                  variants={variants}
                  variantsLoading={variantsLoading}
                  references={references}
                  referencesLoading={referencesLoading}
                  overviewData={overviewData}
                  baseDetail={
                    baseDetailState.key === activeBaseKey
                      ? baseDetailState.detail
                      : null
                  }
                  targetDetail={
                    targetDetailState.key === activeTargetKey
                      ? targetDetailState.detail
                      : null
                  }
                  baseLoading={baseDetailState.key === activeBaseKey && baseDetailState.loading}
                  targetLoading={targetDetailState.key === activeTargetKey && targetDetailState.loading}
                  baseError={baseDetailState.key === activeBaseKey ? baseDetailState.error : null}
                  targetError={targetDetailState.key === activeTargetKey ? targetDetailState.error : null}
                  onRetrySide={handleRetryDiffSide}
                  clarityEntry={clarityEntry}
                  clarityLoading={clarityLoading}
                  showClarity={showClarityDescriptions}
                  onNavigateRef={handleNavigateRef}
                  onNavigateBack={handleNavigateBack}
                  onNavigateForward={handleNavigateForward}
                  onJumpToHistoryIndex={handleJumpToHistoryIndex}
                  onSwitchSession={handleSwitchSession}
                  onLoadFullItem={handleLoadFullItem}
                  onLoadPriorityTable={handleLoadTable}
                  onRetry={handleRetryDetail}
                  onOpenHistoryRelease={handleOpenHistoryRelease}
                  onCloseMobileInspector={handleCloseMobileInspector}
                  selectedVersionIndex={selectedVersionIndex}
                  selectedVersionDate={selectedVersionDate}
                  onReturnToLive={handleReturnToLiveManifest}
                />
              </Suspense>
            )}
          </>
        )}
      </main>

      <StatusBar
        onCheckUpdates={handleCheckUpdates}
        onOpenHelp={handleOpenHelp}
        appUpdateAvailable={appUpdateAvailable}
        onReloadApp={handleReloadApp}
        onOpenChangelog={handleOpenChangelog}
        hasUnseenChangelog={changelogState.unseenVersions.length > 0}
        archivedVersionDate={selectedVersionDate}
        onReturnToLive={handleReturnToLiveManifest}
      />

      {helpOpen && (
        <Suspense fallback={null}>
          <LazyHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
        </Suspense>
      )}
      {changelogOpen && (
        <Suspense fallback={null}>
          <LazyChangelogDialog
            open={changelogOpen}
            onClose={handleCloseChangelog}
            expandedVersions={changelogState.expandedVersions}
            unseenVersions={changelogState.unseenVersions}
          />
        </Suspense>
      )}
      <NoticeStrip />
    </div>
  );
}
