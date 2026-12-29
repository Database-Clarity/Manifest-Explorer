/// <reference types="vite/client" />
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  memo,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  CHANGELOG_SEEN_EVENT,
  hasUnseenChangelogMeta,
} from '../data/changelogMeta';
import type { BungieLocale } from '../types/manifest';
import { BUNGIE_LOCALES } from '../types/manifest';
import type { HistoryVersionMeta } from '../manifest/history';
import { useCollectorStore } from '../stores/collector';
import { useExplorerStore } from '../stores/explorer';
import { useSettingsStore } from '../stores/settings';
import {
  isRecordableSearch,
  MAX_QUERY_LENGTH,
  matchesSearchScope,
  normalizeSearchKey,
  useSearchHistoryStore,
  type SearchHistoryEntry,
  type SearchRecordSource,
  type SearchScope,
} from '../stores/searchHistory';
import { useBackDismiss } from '../utils/browserSteps';
import { countQueryFilterTokens, isDeepSearchActive, stripDeepSearchPrefix } from '../utils/queryTokens';
import {
  ArrowLeftIcon,
  BookmarkIcon,
  ClarityWordmark,
  CloseIcon,
  ChevronDownIcon,
  FilterIcon,
  HelpIcon,
  ManifestMark,
  SearchIcon,
  SettingsIcon,
  StarFilledIcon,
  StarIcon,
} from '../ui/Icons';
import {
  SearchAutocomplete,
  applySearchSuggestion,
  buildSearchSuggestions,
  type SearchMenuItem,
  type SearchSuggestion,
} from './SearchAutocomplete';
import { SearchHistoryPopover } from './SearchHistoryPopover';
import { afterPress, consumeOutsidePress } from '../ui/outsidePress';
import { Select } from '../ui/Select';
import { COVERING_QUERY } from '../ui/useMediaQuery';
import { ManifestVersionControl } from './version/ManifestVersionControl';
import { useChangelogDocked } from './changelogDock';
import dockStyles from './ChangelogDock.module.scss';
import styles from './Header.module.scss';

const LazyCollectorPopover = lazy(() =>
  import('./CollectorPopover').then((module) => ({
    default: module.CollectorPopover,
  })),
);
const LazyBrandMenuPopover = lazy(() =>
  import('./BrandMenuPopover').then((module) => ({
    default: module.BrandMenuPopover,
  })),
);
const LazyFiltersPopover = lazy(() =>
  import('./FiltersPopover').then((module) => ({
    default: module.FiltersPopover,
  })),
);
const LazySettingsPopover = lazy(() =>
  import('./SettingsPopover').then((module) => ({
    default: module.SettingsPopover,
  })),
);

export interface HeaderProps {
  searchInputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  activePage?: 'explorer' | 'history';
  onNavigatePage?: (path: '/' | '/history') => void;
  onCheckUpdates: () => void;
  onClearCache: () => void;
  onLoadAllTables: () => void;
  onOpenHelp: () => void;
  onOpenChangelog?: () => void;
  onLocaleChange: (locale: BungieLocale) => void;
  onSelectTable: (table: string) => void;
  onSearchCommit?: () => void;
  onResultKey?: (key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean;
  diffCount: number;
  diffTabOpen: boolean;
  onOpenDiff: () => void;
  /** Archived manifest pinned to the current Explorer session (`null` = Live). */
  selectedVersionIndex?: number | null;
  manifestVersions?: readonly HistoryVersionMeta[] | null;
  manifestVersionsLoading?: boolean;
  manifestVersionsError?: string | null;
  /** Lazy-load the archive index the first time the version picker opens. */
  onOpenManifestVersions?: () => void;
  onRetryManifestVersions?: () => void;
  onSelectManifestVersion?: (versionIndex: number | null) => void;
  manifestVersionDate?: string | null;
  manifestVersionBuild?: string | null;
  liveBuildVersion?: string;
  manifestSwitching?: boolean;
  onSwitchToLiveManifest?: () => void;
}

type MenuName = 'brand' | 'filters' | 'collector' | 'settings';
type MenuSource = 'desktop' | 'mobile' | 'settings' | 'brand';

interface MenuState {
  name: MenuName;
  source: MenuSource;
}

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join(' ');
}

/**
 * Active filter count for the Filters button badge: structured filter tokens
 * and unnamed definitions are regular search constraints. Deep Search scans
 * raw text and uses only the explicit table scope.
 */
function countActiveFilters(
  query: string,
  includeUnnamed: boolean,
  deepSearch: boolean,
  tableFilter: string,
  isMobileViewport: boolean,
): number {
  if (deepSearch) return tableFilter === 'all' ? 0 : 1;
  return (
    countQueryFilterTokens(query) +
    (includeUnnamed ? 1 : 0) +
    (isMobileViewport && tableFilter !== 'all' ? 1 : 0)
  );
}

function formatBadge(count: number): string {
  return count > 99 ? '99+' : String(count);
}

function formatSearchDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return '< 1 ms';
  if (milliseconds < 10) return `${milliseconds.toFixed(1)} ms`;
  if (milliseconds < 1000) return `${Math.round(milliseconds)} ms`;
  return `${(milliseconds / 1000).toFixed(2)} s`;
}

/** Stable empty list so the closed autocomplete state never allocates. */
const EMPTY_SUGGESTIONS: readonly SearchSuggestion[] = [];

function resizeSearchTextarea(input: HTMLTextAreaElement, focused: boolean): void {
  if (!focused) {
    input.style.height = '';
    input.style.overflowY = 'hidden';
    input.scrollTop = 0;
    return;
  }

  input.style.height = '0px';
  const maxHeight = Number.parseFloat(window.getComputedStyle(input).maxHeight) || 120;
  const contentHeight = input.scrollHeight;
  const desiredHeight = Math.min(contentHeight, maxHeight);
  input.style.height = `${desiredHeight}px`;
  input.style.overflowY = contentHeight > maxHeight ? 'auto' : 'hidden';
}

export const Header = memo(function Header({
  searchInputRef,
  activePage = 'explorer',
  onNavigatePage,
  onCheckUpdates,
  onClearCache,
  onLoadAllTables,
  onOpenHelp,
  onOpenChangelog,
  onLocaleChange,
  onSelectTable,
  onSearchCommit,
  onResultKey,
  diffCount,
  diffTabOpen,
  onOpenDiff,
  selectedVersionIndex = null,
  manifestVersions = null,
  manifestVersionsLoading = false,
  manifestVersionsError = null,
  onOpenManifestVersions,
  onRetryManifestVersions,
  onSelectManifestVersion,
  manifestVersionDate = null,
  manifestVersionBuild = null,
  liveBuildVersion = '',
  manifestSwitching = false,
  onSwitchToLiveManifest,
}: HeaderProps): ReactNode {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [hasUnseenChangelog, setHasUnseenChangelog] = useState(
    () => hasUnseenChangelogMeta(),
  );
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchComposing, setSearchComposing] = useState(false);
  const navigatingResultsRef = useRef(false);
  const enteredQueryRef = useRef<string | null>(null);
  const [historyPopoverOpen, setHistoryPopoverOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 700px)').matches,
  );
  const [searchCaret, setSearchCaret] = useState(0);
  const [undoQuery, setUndoQuery] = useState<string | null>(null);
  const [suggestionIndex, setSuggestionIndex] = useState(-1);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const suggestionListId = useId();

  const searchFieldRef = useRef<HTMLDivElement>(null);
  const suppressBlurRecordRef = useRef(false);
  const closeMenuOnFocusRef = useRef(false);
  const lastRunKeyRef = useRef('');
  const idlePendingRef = useRef(false);
  const idleTimerRef = useRef<ReturnType<typeof window.setTimeout> | null>(null);
  const [dropdownMaxHeight, setDropdownMaxHeight] = useState<number>();
  const brandRef = useRef<HTMLButtonElement>(null);
  const changelogDocked = useChangelogDocked(brandRef);
  const filtersDesktopRef = useRef<HTMLButtonElement>(null);
  const collectorDesktopRef = useRef<HTMLButtonElement>(null);
  const settingsRef = useRef<HTMLButtonElement>(null);

  const query = useExplorerStore((state) => state.query);
  const setQuery = useExplorerStore((state) => state.setQuery);
  const deepSearchToggle = useExplorerStore((state) => state.deepSearch);
  const deepSearch = isDeepSearchActive(query, deepSearchToggle);
  const setDeepSearch = useExplorerStore((state) => state.setDeepSearch);
  const filters = useExplorerStore((state) => state.filters);
  const tableFilter = useExplorerStore((state) => state.filters.table);
  const includeUnnamed = useExplorerStore((state) => state.filters.includeUnnamed);
  const searchDurationMs = useExplorerStore((state) => state.searchDurationMs);
  const totalMatches = useExplorerStore((state) => state.totalMatches);
  const searching = useExplorerStore((state) => state.searching);
  const setTableFilter = useExplorerStore((state) => state.setTableFilter);
  const setInspectorOpen = useExplorerStore((state) => state.setInspectorOpen);
  const tables = useExplorerStore((state) => state.tables);
  const filterCatalog = useExplorerStore((state) => state.filterCatalog);

  const locale = useSettingsStore((state) => state.locale);
  const historyEntries = useSearchHistoryStore((state) => state.entries);

  const collectedCount = useCollectorStore((state) => state.items.length);
  const collectMode = useCollectorStore((state) => state.collectMode);

  useEffect(() => {
    const syncUnseen = (): void => setHasUnseenChangelog(hasUnseenChangelogMeta());
    window.addEventListener(CHANGELOG_SEEN_EVENT, syncUnseen);
    window.addEventListener('storage', syncUnseen);
    return () => {
      window.removeEventListener(CHANGELOG_SEEN_EVENT, syncUnseen);
      window.removeEventListener('storage', syncUnseen);
    };
  }, []);

  const activeFilterCount = countActiveFilters(
    query,
    includeUnnamed,
    deepSearch,
    tableFilter,
    isMobileViewport,
  );
  const filtersLabel = [
    activeFilterCount > 0 ? `Filters, ${activeFilterCount} active` : 'Filters',
    deepSearch ? 'Deep Search on' : '',
  ].filter(Boolean).join(' · ');
  const hasNonDefaultFilters =
    filters.table !== 'all' ||
    filters.includeUnnamed ||
    filters.onlyRedacted ||
    filters.tierTypes.length > 0 ||
    filters.damageTypes.length > 0 ||
    filters.classTypes.length > 0 ||
    filters.itemTypes.length > 0 ||
    filters.itemCategoryHashes.length > 0 ||
    (filters.unnamedMode !== undefined && filters.unnamedMode !== 'auto');

  const currentScope: SearchScope = {
    table: tableFilter,
    deepSearch: deepSearchToggle,
  };

  const savedEntries = useMemo(
    () =>
      historyEntries
        .filter((entry) => entry.saved || Boolean(entry.name))
        .sort((a, b) => b.lastUsage - a.lastUsage),
    [historyEntries],
  );
  const recentEntries = useMemo(
    () =>
      historyEntries
        .filter((entry) => !entry.saved && !entry.name)
        .sort((a, b) => b.lastUsage - a.lastUsage),
    [historyEntries],
  );

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width: 700px)');
    const updateViewport = () => setIsMobileViewport(media.matches);
    updateViewport();
    media.addEventListener('change', updateViewport);
    return () => media.removeEventListener('change', updateViewport);
  }, []);

  useEffect(() => {
    if (activePage !== 'history') return;
    setSearchFocused(false);
    setHistoryPopoverOpen(false);
  }, [activePage]);

  // Typing anything new invalidates the snapshot taken by the clear button.
  useEffect(() => {
    if (query.length > 0 && undoQuery !== null) {
      setUndoQuery(null);
    }
  }, [query, undoQuery]);

  useLayoutEffect(() => {
    const input = searchInputRef.current;
    if (!(input instanceof HTMLTextAreaElement)) return;

    resizeSearchTextarea(input, searchFocused);
  }, [query, searchFocused, isMobileViewport, searchInputRef]);

  useEffect(() => {
    const input = searchInputRef.current;
    if (!(input instanceof HTMLTextAreaElement)) return;

    const resizeSearch = () =>
      resizeSearchTextarea(input, document.activeElement === input);
    window.addEventListener('resize', resizeSearch);
    return () => window.removeEventListener('resize', resizeSearch);
  }, [activePage, searchInputRef]);

  useEffect(() => {
    const field = searchFieldRef.current;
    if (!field) return;

    const updateDropdownSpace = (): void => {
      const rect = field.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewportBottom = viewport
        ? viewport.offsetTop + viewport.height
        : window.innerHeight;
      setDropdownMaxHeight(Math.max(0, viewportBottom - rect.bottom - 8));
    };

    updateDropdownSpace();
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(updateDropdownSpace);
    observer?.observe(field);
    window.visualViewport?.addEventListener('resize', updateDropdownSpace);
    window.visualViewport?.addEventListener('scroll', updateDropdownSpace);
    window.addEventListener('resize', updateDropdownSpace);
    return () => {
      observer?.disconnect();
      window.visualViewport?.removeEventListener('resize', updateDropdownSpace);
      window.visualViewport?.removeEventListener('scroll', updateDropdownSpace);
      window.removeEventListener('resize', updateDropdownSpace);
    };
  }, [activePage]);

  // Tokenizing the catalog (115 sources, 28 seasons, categories) only matters
  // while the dropdown can actually appear; skip it whenever the input is not
  // focused or the list was dismissed with Escape.
  const suggestions: readonly SearchSuggestion[] = useMemo(
    () =>
      searchFocused && !deepSearch
        ? buildSearchSuggestions(query, searchCaret, filterCatalog, tables)
        : EMPTY_SUGGESTIONS,
    [searchFocused, deepSearch, query, searchCaret, filterCatalog, tables],
  );
  const isEmptySearch = query.trim().length === 0;
  const normalizedQuery = normalizeSearchKey(query);
  const matchingHistoryItems = useMemo(() => {
    if (isEmptySearch) {
      return [
        ...savedEntries.slice(0, 4).map((entry) => ({ kind: 'saved' as const, entry })),
        ...recentEntries.slice(0, 6).map((entry) => ({ kind: 'recent' as const, entry })),
      ];
    }

    const queryText = query.trim().toLocaleLowerCase();
    const matches = (entry: SearchHistoryEntry): boolean =>
      !matchesSearchScope(entry, normalizedQuery, tableFilter) &&
      (entry.query.toLocaleLowerCase().includes(queryText) ||
        (entry.name?.toLocaleLowerCase().includes(queryText) ?? false) ||
        normalizeSearchKey(entry.query).includes(normalizedQuery) ||
        (entry.name ? normalizeSearchKey(entry.name).includes(normalizedQuery) : false));
    return [
      ...savedEntries.filter(matches).slice(0, 4).map((entry) => ({ kind: 'saved' as const, entry })),
      ...recentEntries.filter(matches).slice(0, 4).map((entry) => ({ kind: 'recent' as const, entry })),
    ].slice(0, 4);
  }, [isEmptySearch, savedEntries, recentEntries, query, normalizedQuery, tableFilter]);

  const menuItems: readonly SearchMenuItem[] = useMemo(() => {
    if (!searchFocused) return [];
    if (isEmptySearch) {
      return [
        ...matchingHistoryItems,
        { kind: 'history' },
        { kind: 'help' },
      ];
    }
    return [
      ...suggestions.map((suggestion) => ({ kind: 'filter' as const, suggestion })),
      ...matchingHistoryItems,
      ...(historyEntries.length > 0 ? [{ kind: 'history' as const }] : []),
    ];
  }, [searchFocused, isEmptySearch, matchingHistoryItems, suggestions, historyEntries.length]);
  const autocompleteOpen = searchFocused && !historyPopoverOpen &&
    !suggestionsDismissed && menuItems.length > 0;
  useBackDismiss(autocompleteOpen, () => {
    setSuggestionsDismissed(true);
    searchInputRef.current?.blur();
  });
  const activeSuggestionIndex =
    autocompleteOpen && suggestionIndex >= 0 && suggestionIndex < menuItems.length
      ? suggestionIndex
      : -1;
  const savedQueryKey = normalizeSearchKey(query.trim().slice(0, MAX_QUERY_LENGTH));
  const savedEntry = historyEntries.find(
    (entry) => entry.saved && matchesSearchScope(entry, savedQueryKey, tableFilter),
  );
  const isCurrentSaved = savedEntry !== undefined;
  const savedTitle = savedEntry
    ? savedEntry.name
      ? `Saved as "${savedEntry.name}" — click to unsave`
      : 'Saved search — click to unsave'
    : 'Save search';

  const hasTypedSearch = query.trim().length > 0;
  useEffect(() => {
    if (!isMobileViewport || !searchFocused || historyPopoverOpen) return;
    let releaseResultTap: (() => void) | null = null;
    const leaveSearch = (): void => {
      releaseResultTap?.();
      searchInputRef.current?.blur();
    };
    // Leaving the field shrinks the header and moves the results up, so it waits
    // for the click. Otherwise the tap would land on a different result.
    const letResultTapThrough = (press: PointerEvent): void => {
      const keepFocus = (event: globalThis.MouseEvent): void => event.preventDefault();
      window.addEventListener('mousedown', keepFocus, true);
      window.addEventListener('click', leaveSearch, true);
      releaseResultTap = () => {
        window.removeEventListener('mousedown', keepFocus, true);
        window.removeEventListener('click', leaveSearch, true);
        releaseResultTap = null;
      };
      afterPress(press, (isScroll) => {
        if (isScroll) leaveSearch();
      });
    };
    const dismissSearch = (event: PointerEvent): void => {
      // The press before this one may have ended without a click.
      releaseResultTap?.();
      if (!(event.target instanceof Element) || searchFieldRef.current?.contains(event.target)) return;
      if (hasTypedSearch && event.target.closest('[id^="results-option-"]')) {
        letResultTapThrough(event);
        return;
      }
      consumeOutsidePress(event);
      afterPress(event, leaveSearch);
    };
    document.addEventListener('pointerdown', dismissSearch, true);
    return () => {
      releaseResultTap?.();
      document.removeEventListener('pointerdown', dismissSearch, true);
    };
  }, [isMobileViewport, searchFocused, historyPopoverOpen, hasTypedSearch, searchInputRef]);

  const recordSearch = useCallback((value: string, scope: SearchScope, source: SearchRecordSource) => {
    if (!isRecordableSearch(value)) return;
    idlePendingRef.current = false;
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    useSearchHistoryStore.getState().recordSearch(value, scope, source);
    lastRunKeyRef.current = normalizeSearchKey(value);
  }, []);

  useEffect(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    if (
      !searchFocused ||
      searchComposing ||
      !idlePendingRef.current ||
      !isRecordableSearch(query)
    ) {
      return;
    }

    idleTimerRef.current = window.setTimeout(() => {
      idleTimerRef.current = null;
      idlePendingRef.current = false;
      if (normalizeSearchKey(query) === lastRunKeyRef.current) return;
      recordSearch(query, currentScope, 'idle');
    }, 2500);

    return () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [
    searchFocused,
    searchComposing,
    query,
    currentScope.table,
    currentScope.deepSearch,
    recordSearch,
  ]);

  const filtersAnchorRef = filtersDesktopRef;
  const filtersAlign = 'end';
  const collectorAnchorRef =
    menu?.name === 'collector'
      ? menu.source === 'settings'
        ? settingsRef
        : menu.source === 'brand'
          ? brandRef
          : collectorDesktopRef
      : collectorDesktopRef;

  function toggleMenu(name: MenuName, source: MenuSource): void {
    setMenu((current) =>
      current?.name === name && current.source === source ? null : { name, source },
    );
  }

  function closeMenu(): void {
    setMenu(null);
  }

  function handleBrandClick(): void {
    setMenu(null);
    setQuery('');
    setUndoQuery(null);
    setTableFilter('all');
    if (window.matchMedia(COVERING_QUERY).matches) setInspectorOpen(false);
    onNavigatePage?.('/');
  }

  function handleClearSearch(): void {
    if (query.length > 0) {
      setUndoQuery(query);
    }
    setQuery('');
    searchInputRef.current?.focus({ preventScroll: true });
  }

  /** Restores the snapshot taken by the clear button and keeps the caret at the end. */
  function restoreClearedSearch(restored: string): void {
    setQuery(restored);
    setUndoQuery(null);
    setSearchCaret(restored.length);
    setSuggestionIndex(-1);
    const input = searchInputRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      window.requestAnimationFrame(() => {
        input.setSelectionRange(restored.length, restored.length);
      });
    }
  }

  /** Keeps the tracked caret in sync without resetting the highlight needlessly. */
  function syncSearchCaret(input: HTMLInputElement | HTMLTextAreaElement): number {
    const caret = input.selectionStart ?? input.value.length;
    if (caret !== searchCaret) {
      setSearchCaret(caret);
      setSuggestionIndex(-1);
    }
    return caret;
  }

  function handleSearchChange(event: ChangeEvent<HTMLTextAreaElement>): void {
    const value = event.target.value;
    navigatingResultsRef.current = false;
    enteredQueryRef.current = null;
    idlePendingRef.current = true;
    setQuery(value);
    setSearchCaret(Math.min(event.target.selectionStart ?? value.length, value.length));
    setSuggestionIndex(-1);
    setSuggestionsDismissed(false);
  }

  function handleSearchFocus(event: FocusEvent<HTMLTextAreaElement>): void {
    if (historyPopoverOpen) setHistoryPopoverOpen(false);
    setSearchFocused(true);
    setSearchCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length);
    if (closeMenuOnFocusRef.current) {
      closeMenuOnFocusRef.current = false;
      setSuggestionsDismissed(true);
    } else {
      setSuggestionsDismissed(false);
    }
  }

  function handleSearchBlur(): void {
    navigatingResultsRef.current = false;
    enteredQueryRef.current = null;
    const { searching: pending, appliedSearch } = useExplorerStore.getState();
    if (suppressBlurRecordRef.current || historyPopoverOpen) {
      suppressBlurRecordRef.current = false;
    } else if (!pending || appliedSearch?.query === query) {
      recordSearch(query, currentScope, 'blur');
    }
    setSearchFocused(false);
    setSearchComposing(false);
    idlePendingRef.current = false;
    setSuggestionIndex(-1);
    setSuggestionsDismissed(false);
  }

  function handleSearchClick(event: MouseEvent<HTMLTextAreaElement>): void {
    if (historyPopoverOpen) {
      setHistoryPopoverOpen(false);
    }
    setSuggestionsDismissed(false);
    syncSearchCaret(event.currentTarget);
  }

  function closeSearchHistory(): void {
    closeMenuOnFocusRef.current = !isMobileViewport && document.activeElement !== searchInputRef.current;
    window.requestAnimationFrame(() => { closeMenuOnFocusRef.current = false; });
    setHistoryPopoverOpen(false);
    suppressBlurRecordRef.current = false;
  }

  function handleSearchKeyUp(event: KeyboardEvent<HTMLTextAreaElement>): void {
    // These keys are handled in keydown; accepting moves the caret on the next
    // frame, so resyncing here would overwrite it with the stale position.
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Tab' ||
      event.key === 'Enter' ||
      event.key === 'Escape'
    ) {
      return;
    }
    syncSearchCaret(event.currentTarget);
  }

  const acceptSuggestion = useCallback((suggestion: SearchSuggestion): void => {
    const input = searchInputRef.current;
    const caret = input?.selectionStart ?? searchCaret;
    const result = applySearchSuggestion(query, caret, suggestion);

    navigatingResultsRef.current = false;
    setQuery(result.query);
    setSearchCaret(result.caret);
    setSuggestionIndex(-1);
    setSuggestionsDismissed(false);

    if (input) {
      input.focus({ preventScroll: true });
      window.requestAnimationFrame(() => {
        input.setSelectionRange(result.caret, result.caret);
      });
    }
  }, [query, searchCaret]);

  const runHistoryEntry = useCallback((entry: SearchHistoryEntry): void => {
    navigatingResultsRef.current = false;
    setHistoryPopoverOpen(false);
    setQuery(entry.query);
    setDeepSearch(entry.scope.deepSearch);
    setTableFilter(entry.scope.table);
    onSearchCommit?.();
    setUndoQuery(null);
    setSearchCaret(entry.query.length);
    setSuggestionIndex(-1);
    recordSearch(entry.query, entry.scope, 'menu');

    const input = searchInputRef.current;
    if (input && isMobileViewport) {
      suppressBlurRecordRef.current = document.activeElement === input;
      input.blur();
      window.requestAnimationFrame(() => {
        input.setSelectionRange(entry.query.length, entry.query.length);
      });
    } else if (input) {
      closeMenuOnFocusRef.current = document.activeElement !== input;
      input.focus({ preventScroll: true });
      window.requestAnimationFrame(() => {
        input.setSelectionRange(entry.query.length, entry.query.length);
      });
    }
    setSuggestionsDismissed(true);
  }, [isMobileViewport, onSearchCommit, recordSearch, setDeepSearch, setQuery, setTableFilter]);

  function openSearchHistory(): void {
    setMenu(null);
    setSuggestionsDismissed(true);
    setSuggestionIndex(-1);
    setHistoryPopoverOpen(true);
    suppressBlurRecordRef.current = true;
    if (isMobileViewport) {
      searchInputRef.current?.blur();
    }
  }

  function handleAcceptMenuItem(item: SearchMenuItem): void {
    if (item.kind === 'filter') {
      acceptSuggestion(item.suggestion);
      return;
    }
    if (item.kind === 'saved' || item.kind === 'recent') {
      runHistoryEntry(item.entry);
      return;
    }
    if (item.kind === 'history') {
      openSearchHistory();
      return;
    }
    setSuggestionsDismissed(true);
    setSuggestionIndex(-1);
    onOpenHelp();
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.nativeEvent.isComposing || searchComposing) return;
    const input = event.currentTarget;
    if (event.key !== 'Enter' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      navigatingResultsRef.current = false;
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'z' &&
      query.length === 0 &&
      undoQuery !== null
    ) {
      event.preventDefault();
      restoreClearedSearch(undoQuery);
      return;
    }

    const caret = input.selectionStart ?? input.value.length;
    const currentSuggestions =
      caret === searchCaret
        ? suggestions
        : deepSearch ? EMPTY_SUGGESTIONS : buildSearchSuggestions(query, caret, filterCatalog, tables);
    const current =
      caret === searchCaret
        ? menuItems
        : [
            ...currentSuggestions.map((suggestion) => ({
              kind: 'filter' as const,
              suggestion,
            })),
            ...menuItems.filter((item) => item.kind !== 'filter'),
          ];
    const open = searchFocused && !historyPopoverOpen && !suggestionsDismissed && current.length > 0;

    if (event.key === 'Escape') {
      if (open) {
        // Dismiss only the dropdown; leave the query and other dialogs alone.
        event.stopPropagation();
        setSuggestionsDismissed(true);
        setSuggestionIndex(-1);
      } else {
        input.blur();
      }
      return;
    }

    if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      event.shiftKey &&
      suggestionIndex >= 0 &&
      current[suggestionIndex]?.kind === 'recent'
    ) {
      event.preventDefault();
      event.stopPropagation();
      const selected = current[suggestionIndex];
      if (selected?.kind === 'recent') {
        useSearchHistoryStore.getState().remove(selected.entry.id);
      }
      setSuggestionIndex(-1);
      return;
    }

    if (event.key === 'Enter') {
      if (open && suggestionIndex >= 0 && suggestionIndex < current.length) {
        const chosen = current[suggestionIndex];
        if (chosen) {
          event.preventDefault();
          event.stopPropagation();
          handleAcceptMenuItem(chosen);
          return;
        }
      }
      event.preventDefault();
      const { searching: pending, appliedSearch } = useExplorerStore.getState();
      if (
        activePage === 'explorer' &&
        navigatingResultsRef.current &&
        !pending &&
        appliedSearch?.query === query &&
        onResultKey?.('Enter')
      ) {
        navigatingResultsRef.current = false;
        return;
      }
      onSearchCommit?.();
      recordSearch(query, currentScope, 'enter');
      if (isMobileViewport) {
        suppressBlurRecordRef.current = true;
        input.blur();
      } else if (onResultKey) {
        enteredQueryRef.current = query;
        setSuggestionsDismissed(true);
        setSuggestionIndex(-1);
      }
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const reopenSuggestions =
        suggestionsDismissed && event.key === 'ArrowDown' && searchFocused && current.length > 0;
      const { searching: pending, appliedSearch } = useExplorerStore.getState();
      const enteredResultsReady =
        enteredQueryRef.current === query && !pending && appliedSearch?.query === query;
      if (
        activePage === 'explorer' &&
        (enteredResultsReady || (!open && !reopenSuggestions)) &&
        !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
        !input.value.includes('\n') &&
        onResultKey?.(event.key)
      ) {
        event.preventDefault();
        navigatingResultsRef.current = true;
        return;
      }
      if (reopenSuggestions) {
        event.preventDefault();
        event.stopPropagation();
        setSuggestionsDismissed(false);
        setSuggestionIndex(0);
        return;
      }
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      const forward = event.key === 'ArrowDown';
      setSuggestionIndex((index) => {
        const base = index >= 0 && index < current.length ? index : -1;
        if (forward) return base < 0 ? 0 : (base + 1) % current.length;
        return base < 0 ? current.length - 1 : (base - 1 + current.length) % current.length;
      });
      return;
    }

    if (event.key === 'Tab') {
      if (!open || event.shiftKey) return;
      const chosen =
        suggestionIndex >= 0 && suggestionIndex < current.length
          ? current[suggestionIndex]
          : current.find((item) => item.kind === 'filter');
      if (chosen?.kind !== 'filter') return;
      event.preventDefault();
      event.stopPropagation();
      acceptSuggestion(chosen.suggestion);
    }
  }

  const filtersOpen = menu?.name === 'filters';
  const brandOpen = menu?.name === 'brand';
  const collectorOpen = menu?.name === 'collector';
  const settingsOpen = menu?.name === 'settings';
  const isHistoryMobile = activePage === 'history' && isMobileViewport;

  return (
    <>
      <header className={styles.header}>
        <div
          className={cx(
            styles.bar,
            searchFocused && isMobileViewport && styles.barSearchFocused,
            isHistoryMobile && styles.barHistoryMobile,
          )}
        >
          <button
            ref={brandRef}
            type="button"
            className={cx(
              styles.brand,
              isHistoryMobile && styles.brandHistory,
              changelogDocked && dockStyles.changelogDocked,
            )}
            onClick={() =>
              isMobileViewport ? toggleMenu('brand', 'mobile') : handleBrandClick()
            }
            aria-label={isMobileViewport ? 'Navigation and links' : 'Manifest Explorer home'}
            aria-haspopup={isMobileViewport ? 'dialog' : undefined}
            aria-expanded={isMobileViewport ? brandOpen : undefined}
            data-changelog-target={isMobileViewport && onOpenChangelog ? 'brand' : undefined}
            title="Manifest Explorer"
          >
            <span className={styles.brandMark}>
              <ManifestMark size={22} />
            </span>
            <span className={styles.brandText}>Manifest Explorer</span>
            {isMobileViewport && (
              <span className={styles.brandMenuAffordance} aria-hidden="true">
                <ChevronDownIcon size={10} />
                {hasUnseenChangelog && !brandOpen && <span className={styles.brandNewDot} />}
              </span>
            )}
          </button>

          <a
            className={styles.clarityAttribution}
            href="https://d2clarity.com"
            target="_blank"
            rel="noopener noreferrer"
            title="A Clarity project — visit d2clarity.com"
          >
            by <ClarityWordmark height={15} aria-label="Clarity" />
          </a>

          {isHistoryMobile && (
            <button
              type="button"
              className={styles.historyBack}
              onClick={() => {
                setMenu(null);
                onNavigatePage?.('/');
              }}
              aria-label="Back to Explorer"
            >
              <ArrowLeftIcon size={14} />
              <span>Explorer</span>
            </button>
          )}

          <nav className={styles.pageNav} aria-label="Main navigation">
            <button
              type="button"
              className={activePage === 'explorer' ? styles.pageNavActive : styles.pageNavLink}
              aria-current={activePage === 'explorer' ? 'page' : undefined}
              onClick={() => {
                setMenu(null);
                onNavigatePage?.('/');
              }}
            >
              Explorer
            </button>
            <button
              type="button"
              className={activePage === 'history' ? styles.pageNavActive : styles.pageNavLink}
              aria-current={activePage === 'history' ? 'page' : undefined}
              onClick={() => {
                setMenu(null);
                onNavigatePage?.('/history');
              }}
            >
              History
            </button>
          </nav>

          {activePage !== 'history' && (
          <div className={styles.searchCluster}>
            <div
              ref={searchFieldRef}
              className={cx(styles.searchField, searchFocused && styles.searchFieldFocused)}
            >
              <span className={styles.searchIconWrap} aria-hidden="true">
                <SearchIcon size={14} className={styles.searchIcon} />
              </span>
              <textarea
                ref={searchInputRef as RefObject<HTMLTextAreaElement | null>}
                rows={1}
                className={styles.searchInput}
                value={query}
                onChange={handleSearchChange}
                onFocus={handleSearchFocus}
                onBlur={handleSearchBlur}
                onClick={handleSearchClick}
                onKeyDown={handleSearchKeyDown}
                onKeyUp={handleSearchKeyUp}
                onCompositionStart={() => setSearchComposing(true)}
                onCompositionEnd={() => setSearchComposing(false)}
                placeholder={
                  isMobileViewport
                    ? deepSearch
                      ? 'Deep search JSON…'
                      : 'Search name/hash…'
                    : deepSearch
                      ? 'Deep search inside JSON keys & values…'
                      : 'Search name, hash, or (element:solar or element:arc) tier:exotic…'
                }
                aria-label={deepSearch ? 'Deep search inside manifest JSON' : 'Search the manifest'}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={autocompleteOpen}
                aria-controls={autocompleteOpen ? `${suggestionListId}-list` : undefined}
                aria-activedescendant={
                  activeSuggestionIndex >= 0
                    ? `${suggestionListId}-option-${activeSuggestionIndex}`
                    : undefined
                }
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-gramm="false"
                data-gramm_editor="false"
                data-enable-grammarly="false"
                data-lt-active="false"
                enterKeyHint="search"
                wrap="soft"
              />
              <div className={styles.searchActions}>
                {query.trim().length > 0 && (
                  <button
                    type="button"
                    className={styles.saveSearch}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      useSearchHistoryStore.getState().toggleSaveQuery(query, currentScope)
                    }
                    aria-pressed={isCurrentSaved}
                    aria-label={savedTitle}
                    title={savedTitle}
                  >
                    {isCurrentSaved ? <StarFilledIcon size={13} /> : <StarIcon size={13} />}
                  </button>
                )}
                {query.length > 0 ? (
                  <button
                    type="button"
                    className={styles.clearSearch}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={handleClearSearch}
                    aria-label="Clear search"
                    title="Clear search"
                  >
                    <CloseIcon size={12} />
                  </button>
                ) : (
                  <kbd
                    className={styles.kbd}
                    aria-hidden="true"
                    title="Shortcut: press / when not typing to jump here"
                  >
                    /
                  </kbd>
                )}
                <button
                  ref={filtersDesktopRef}
                  type="button"
                  data-popover-switch
                  className={cx(
                    styles.filtersBtn,
                    (activeFilterCount > 0 || deepSearch) && styles.filtersBtnOn,
                  )}
                  onClick={() => toggleMenu('filters', isMobileViewport ? 'mobile' : 'desktop')}
                  aria-label={filtersLabel}
                  aria-expanded={filtersOpen}
                  aria-haspopup="dialog"
                  title={deepSearch ? filtersLabel : 'Filters — table scope and search tokens like is:enhanced'}
                >
                  <FilterIcon size={15} />
                  {deepSearch && <span className={styles.deepSearchIndicator} aria-hidden="true" />}
                  {activeFilterCount > 0 && (
                    <span className={styles.filterCount} aria-hidden="true">
                      {formatBadge(activeFilterCount)}
                    </span>
                  )}
                </button>
                {searchFocused && isMobileViewport && (
                  <button
                    type="button"
                    className={styles.searchDone}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setSuggestionsDismissed(true);
                      searchInputRef.current?.blur();
                      window.requestAnimationFrame(() => filtersDesktopRef.current?.focus({ preventScroll: true }));
                    }}
                  >
                    Done
                  </button>
                )}
              </div>
              {autocompleteOpen && (
                <SearchAutocomplete
                  id={suggestionListId}
                  items={menuItems}
                  highlightIndex={activeSuggestionIndex}
                  onHighlight={setSuggestionIndex}
                  onAccept={handleAcceptMenuItem}
                  onDeleteRecent={(entry) => useSearchHistoryStore.getState().remove(entry.id)}
                  historyCount={historyEntries.length}
                  maxHeight={dropdownMaxHeight}
                />
              )}
            </div>
          </div>
          )}
          {activePage !== 'history' &&
            !searching &&
            totalMatches >= 0 &&
            (!deepSearch || stripDeepSearchPrefix(query).trim().length > 0) &&
            (query.trim().length > 0 || hasNonDefaultFilters || deepSearch) && (
              <span className={styles.searchDuration} aria-label="Search duration">
                {formatSearchDuration(searchDurationMs)}
              </span>
            )}

          <Select<BungieLocale>
            align="end"
            className={cx(styles.locale, styles.desktopOnly)}
            minPopupWidth="10rem"
            value={locale}
            onChange={onLocaleChange}
            options={BUNGIE_LOCALES.map((option) => ({
              value: option.code,
              label: option.label,
            }))}
            aria-label="Manifest language"
            title="Manifest language"
          />

          {activePage !== 'history' && onSelectManifestVersion && (
            <>
              <ManifestVersionControl
                variant="desktop"
                className={styles.versionControl}
                selectedVersionIndex={selectedVersionIndex}
                versions={manifestVersions}
                versionsLoading={manifestVersionsLoading}
                versionsError={manifestVersionsError}
                activeVersionDate={manifestVersionDate}
                activeVersionBuild={manifestVersionBuild}
                liveBuildVersion={liveBuildVersion}
                switching={manifestSwitching}
                onSelect={onSelectManifestVersion}
                onOpen={onOpenManifestVersions ?? (() => {})}
                onRetry={onRetryManifestVersions ?? (() => {})}
              />
              <ManifestVersionControl
                variant="compact"
                className={styles.versionControl}
                selectedVersionIndex={selectedVersionIndex}
                versions={manifestVersions}
                versionsLoading={manifestVersionsLoading}
                versionsError={manifestVersionsError}
                activeVersionDate={manifestVersionDate}
                activeVersionBuild={manifestVersionBuild}
                liveBuildVersion={liveBuildVersion}
                switching={manifestSwitching}
                onSelect={onSelectManifestVersion}
                onOpen={onOpenManifestVersions ?? (() => {})}
                onRetry={onRetryManifestVersions ?? (() => {})}
              />
            </>
          )}

          <button
            ref={collectorDesktopRef}
            type="button"
            data-popover-switch
            className={cx(styles.iconBtn, styles.desktopOnly, collectMode && styles.iconBtnOn)}
            onClick={() => toggleMenu('collector', 'desktop')}
            aria-label={
              collectedCount > 0 ? `Collected items, ${collectedCount}` : 'Collected items'
            }
            aria-expanded={collectorOpen}
            aria-haspopup="dialog"
            title="Collected items"
          >
            <BookmarkIcon size={15} />
            {collectedCount > 0 && (
              <span className={styles.badge} aria-hidden="true">
                {formatBadge(collectedCount)}
              </span>
            )}
          </button>

          <button
            type="button"
            data-popover-switch
            className={cx(styles.iconBtn, styles.desktopOnly)}
            onClick={() => {
              setMenu(null);
              onOpenHelp();
            }}
            aria-label="Keyboard shortcuts and search help"
            title="Keyboard shortcuts and search help"
          >
            <HelpIcon size={15} />
          </button>

          <button
            ref={settingsRef}
            type="button"
            data-popover-switch
            className={cx(styles.iconBtn, styles.settingsBtn)}
            onClick={() => toggleMenu('settings', 'desktop')}
            aria-label="Settings"
            aria-expanded={settingsOpen}
            aria-haspopup="dialog"
            title="Settings"
          >
            <SettingsIcon size={15} />
          </button>
        </div>

      </header>

      <SearchHistoryPopover
        open={historyPopoverOpen}
        onClose={closeSearchHistory}
        anchorRef={searchFieldRef}
        returnFocusRef={isMobileViewport ? filtersDesktopRef : searchInputRef}
        onRunEntry={runHistoryEntry}
        onOpenHelp={onOpenHelp}
      />

      {brandOpen && isMobileViewport && (
        <Suspense fallback={null}>
          <LazyBrandMenuPopover
            open={brandOpen}
            onClose={closeMenu}
            anchorRef={brandRef}
            activePage={activePage}
            onNavigatePage={onNavigatePage}
            onNavigateExplorer={() => {
              setInspectorOpen(false);
              onNavigatePage?.('/');
            }}
            onOpenCollector={() => setMenu({ name: 'collector', source: 'brand' })}
            onOpenDiff={onOpenDiff}
            diffCount={diffCount}
            diffTabOpen={diffTabOpen}
            onOpenHelp={onOpenHelp}
            onOpenChangelog={onOpenChangelog}
            hasUnseenChangelog={hasUnseenChangelog}
          />
        </Suspense>
      )}

      {filtersOpen && (
        <Suspense fallback={null}>
          <LazyFiltersPopover
            open={filtersOpen}
            onClose={closeMenu}
            anchorRef={filtersAnchorRef}
            align={filtersAlign}
            onSelectTable={onSelectTable}
            onLoadAllTables={onLoadAllTables}
          />
        </Suspense>
      )}

      {collectorOpen && (
        <Suspense fallback={null}>
          <LazyCollectorPopover
            open={collectorOpen}
            onClose={closeMenu}
            anchorRef={collectorAnchorRef}
          />
        </Suspense>
      )}

      {settingsOpen && (
        <Suspense fallback={null}>
          <LazySettingsPopover
            open={settingsOpen}
            onClose={closeMenu}
            anchorRef={settingsRef}
            onCheckUpdates={onCheckUpdates}
            onClearCache={onClearCache}
            onLoadAllTables={onLoadAllTables}
            onLocaleChange={onLocaleChange}
            onSwitchToLive={onSwitchToLiveManifest ?? (() => {})}
          />
        </Suspense>
      )}
    </>
  );
});
