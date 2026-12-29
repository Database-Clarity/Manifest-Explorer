import type { InspectorTab } from '../types/manifest';
import {
  hasStep,
  isTravelling,
  nearestView,
  passOver,
  previousStep,
  pushStep,
  readStep,
  replaceStep,
  stepAt,
  travelBy,
  whenSettled,
  type StepState,
} from '../utils/browserSteps';
import { readSession, writeSession } from '../utils/sessionJson';
import { useCollectorStore } from './collector';
import { useDiffBucketStore } from './diffBucket';
import { useExplorerStore, wasSessionClosed, type SearchView } from './explorer';

/** What the explorer shows, as saved in `history.state`. */
interface ExplorerView {
  /** Equal for two steps that show the same thing. */
  view: string;
  search?: SearchView;
  /** Modes that put a bar with "Done" above the phone results. */
  isPickingDiff?: boolean;
  isCollecting?: boolean;
  sessionId?: string;
  historyIndex?: number;
  table?: string;
  hash?: number;
  tab?: InspectorTab;
}

interface ExplorerStep extends StepState, ExplorerView {
  manifestExplorer: true;
  versionIndex: number | null;
  /** The results list this entry was opened from, however many links ago. */
  resultsStep?: number;
  workspace: number;
}

/**
 * Everything open at once. A pasted URL starts a new workspace, and Back across
 * it returns to the earlier one. Its latest tabs are kept here, because a step
 * only knows those that were open when it was last on screen.
 */
interface Workspace {
  id: number;
  url: string;
  tabs: string[];
}

const EXPLORER_LINK_PARAMS = ['item', 'diffBase', 'diffTarget', 'v'];

let wasNarrow: boolean | null = null;
let openCount = 0;

const WORKSPACES_KEY = 'clarity-manifest-explorer:workspaces';
let workspaces = readSession<Workspace[]>(WORKSPACES_KEY) ?? [];
let workspace = Date.now();

function saveWorkspace(): void {
  const { sessions, buildHashUrl } = useExplorerStore.getState();
  const saved: Workspace = { id: workspace, url: buildHashUrl(), tabs: sessions.map(({ id }) => id) };
  if (JSON.stringify(saved) === JSON.stringify(workspaces.at(-1))) return;
  // One per browser history entry at most, and browsers keep about 50 of those.
  workspaces = [...workspaces.filter(({ id }) => id !== workspace), saved].slice(-50);
  writeSession(WORKSPACES_KEY, workspaces);
}

/** Open a workspace again, or start one with what the address bar asks for. */
function openWorkspace(id = Math.max(Date.now(), workspace + 1)): void {
  workspace = id;
  const saved = workspaces.find((one) => one.id === id);
  useExplorerStore.getState().hydrateFromHashUrl(saved?.url ?? explorerLocationHash());
  const { sessions } = useExplorerStore.getState();
  if (saved?.tabs.length !== sessions.length) return;
  useExplorerStore.setState({
    sessions: sessions.map((session, index) => ({ ...session, id: saved.tabs[index]! })),
  });
}

function describeView(isNarrow: boolean): ExplorerView {
  const { sessions, activeSessionIndex, isInspectorOpen, query, deepSearch, filters } =
    useExplorerStore.getState();
  if (isInspectorOpen) {
    const { diffTabActive, diffTabOpen } = useDiffBucketStore.getState();
    const session = sessions[activeSessionIndex];
    const entry = session?.history[session.historyIndex];
    if (diffTabActive || (diffTabOpen && !entry)) return { view: 'diff' };
    if (session && entry) {
      const { table, hash, activeTab: tab } = entry;
      const { id: sessionId, historyIndex } = session;
      return { view: `${sessionId}/${historyIndex}/${table}:${hash}`, sessionId, historyIndex, table, hash, tab };
    }
  }
  const isPickingDiff = isNarrow && useDiffBucketStore.getState().diffTabOpen;
  const isCollecting = isNarrow && useCollectorStore.getState().collectMode;
  return {
    // Typing more letters refines one search, so only its start is a step. Side by
    // side, a search changes a list that stays in view, so it is no step at all.
    view: isNarrow
      ? `search/${filters.table}/${query.trim() ? 'query' : 'all'}` +
        `${isPickingDiff ? '+diff' : ''}${isCollecting ? '+collect' : ''}`
      : 'search',
    isPickingDiff,
    isCollecting,
    search: { query, deepSearch, table: filters.table, unnamedMode: filters.unnamedMode ?? 'auto' },
  };
}

function buildUrl(): URL {
  const { buildHashUrl, isInspectorOpen } = useExplorerStore.getState();
  const url = new URL(window.location.href);
  for (const name of EXPLORER_LINK_PARAMS) url.searchParams.delete(name);
  url.hash = buildHashUrl(isInspectorOpen ? undefined : { isSearchOnly: true });
  return url;
}

/** The hash URL, with parameters that a shared link carries in `location.search`. */
export function explorerLocationHash(): string {
  const { hash, search } = window.location;
  const locationParams = new URLSearchParams(search);
  if (!EXPLORER_LINK_PARAMS.some((name) => locationParams.has(name))) return hash;
  const marker = hash.indexOf('?');
  const path = (marker === -1 ? hash : hash.slice(0, marker)) || '#/';
  const params = new URLSearchParams(marker === -1 ? '' : hash.slice(marker + 1));
  for (const name of EXPLORER_LINK_PARAMS) {
    const value = locationParams.get(name);
    if (value !== null && !params.has(name)) params.set(name, value);
  }
  return `${path}?${params}`;
}

/** False once the tab this view belongs to has been closed. */
function isStillOpen({ search, sessionId }: ExplorerView): boolean {
  if (search) return true;
  if (sessionId === undefined) return useDiffBucketStore.getState().diffTabOpen;
  return !wasSessionClosed(sessionId);
}

/** Whether a step in the browser history belongs to a tab that was closed. */
function isClosedView(state: StepState | undefined): boolean {
  const { manifestExplorer, view, search, sessionId } = (state ?? {}) as Partial<ExplorerStep>;
  return manifestExplorer === true && view !== undefined && !isStillOpen({ view, search, sessionId });
}

function isSameView(a: Partial<ExplorerStep> | undefined, b: Partial<ExplorerStep> | null | undefined): boolean {
  return a?.view !== undefined && a.view === b?.view && a.tab === b.tab &&
    a.versionIndex === b.versionIndex && a.workspace === b.workspace;
}

/** The nearest earlier step that Back would stop at. */
function openViewBelow(at: number): number {
  let step = nearestView(at, -1);
  while (isClosedView(stepAt(step))) step = nearestView(step, -1);
  return step;
}

/** An earlier or later step that already shows `next`, so returning to it adds nothing to walk back through. */
function findStep(from: ExplorerStep, at: number, next: ExplorerView, isNarrow: boolean): number | undefined {
  const version = useExplorerStore.getState().selectedVersionIndex;
  const isSameList = (step: number): boolean => {
    const there = stepAt<ExplorerStep>(step);
    return there?.versionIndex === version && there.workspace === workspace &&
      (!isNarrow || JSON.stringify(there.search) === JSON.stringify(next.search));
  };
  const shows = (step: number): boolean =>
    stepAt<ExplorerStep>(step)?.view === next.view && isSameList(step);
  const { resultsStep } = from;
  if (next.search && resultsStep !== undefined && hasStep(resultsStep) && from.versionIndex === version) {
    // Without a record of it, it is still the list this entry came from.
    if (!stepAt(resultsStep) || isSameList(resultsStep)) return resultsStep;
  }
  const below = openViewBelow(at);
  const ahead = nearestView(at, 1);
  // Going down to an open tab would make Back skip the one that is on screen now.
  if (shows(below) && (next.search || !isStillOpen(from))) return below;
  if (shows(ahead)) return ahead;
  if (next.sessionId === undefined || next.sessionId !== from.sessionId) return undefined;
  for (const direction of [-1, 1] as const) {
    let step = nearestView(at, direction);
    while (stepAt<ExplorerStep>(step)?.sessionId === next.sessionId) {
      if (shows(step)) return step;
      step = nearestView(step, direction);
    }
  }
  return undefined;
}

/** How to record `next`: a new step, the current one, or the number of another one. */
function chooseStep(
  from: ExplorerStep | null,
  at: number,
  next: ExplorerView,
  isNarrow: boolean,
): 'push' | 'replace' | number {
  if (!from?.manifestExplorer || from.view === undefined) return 'replace';
  if (wasNarrow !== null && wasNarrow !== isNarrow) return 'replace';
  if (from.view === next.view) {
    // The step below shows the same once a jump to another subtab is undone or the
    // tabs between the two are closed.
    const below = openViewBelow(at);
    const isNewBelow = from.tab !== next.tab || below !== nearestView(at, -1);
    return isNewBelow && isSameView(stepAt(below), { ...from, ...next })
      ? below
      : 'replace';
  }
  const existing = findStep(from, at, next, isNarrow);
  if (existing !== undefined) return existing;
  const isModeDone = from.search && next.search && from.view.startsWith(next.view);
  return isStillOpen(from) && !isModeDone ? 'push' : 'replace';
}

function countOpenTabs(): number {
  return useExplorerStore.getState().sessions.length + (useDiffBucketStore.getState().diffTabOpen ? 1 : 0);
}

/** Side by side, there is room for whatever opens, even in the background. */
function showOpenedTabs(isNarrow: boolean): void {
  const count = countOpenTabs();
  if (!isNarrow && count > openCount) useExplorerStore.getState().setInspectorOpen(true);
  openCount = count;
}

/** Record what the explorer shows now in the browser history and the address bar. */
export function syncExplorerStep(isNarrow: boolean, mode?: 'push' | 'replace'): void {
  if (isTravelling()) {
    // Arriving syncs by itself, but would not know about an explicit push.
    if (mode === 'push') whenSettled(() => syncExplorerStep(isNarrow, mode));
    return;
  }
  showOpenedTabs(isNarrow);
  const from = readStep<ExplorerStep>();
  const current = from?.step ?? 0;
  const at = current - (from?.overlays ?? 0);
  const next = describeView(isNarrow);
  const choice = mode ?? chooseStep(from, at, next, isNarrow);
  wasNarrow = isNarrow;
  if (typeof choice === 'number') {
    travelBy(choice - current);
    return;
  }

  const url = buildUrl();
  const isPush = choice === 'push';
  const versionIndex = useExplorerStore.getState().selectedVersionIndex;
  const listStep = from?.search ? (isPush ? at : undefined) : from?.resultsStep;
  // The list of another manifest version is not this entry's list.
  const resultsStep = from?.versionIndex === versionIndex ? listStep : undefined;
  const state: Omit<ExplorerStep, keyof StepState> = {
    manifestExplorer: true,
    workspace,
    versionIndex,
    ...next,
    ...(next.search || resultsStep === undefined ? {} : { resultsStep }),
  };
  if (isPush) {
    pushStep(state, url);
  } else {
    const { step, overlays, ...saved } = from ?? {};
    const isSaved = step !== undefined && url.href === window.location.href &&
      JSON.stringify(saved) === JSON.stringify(state);
    if (!isSaved) replaceStep(state, url);
  }
  saveWorkspace();
}

function showEntry({ sessionId = '', historyIndex = -1, table = '', hash = -1, tab }: ExplorerStep): boolean {
  if (wasSessionClosed(sessionId)) return false;
  const explorer = useExplorerStore.getState();
  const isEntry = (entry?: { table: string; hash: number }): boolean =>
    entry?.table === table && entry.hash === hash;
  const session = explorer.sessions.find(({ id }) => id === sessionId) ??
    explorer.sessions.find(({ history }) => history.some(isEntry));
  if (!session) {
    // Without a record of its workspace, the step's own URL still has this entry.
    explorer.hydrateFromHashUrl(explorerLocationHash());
    return true;
  }
  const position = isEntry(session.history[historyIndex])
    ? historyIndex
    : session.history.findIndex(isEntry);
  useDiffBucketStore.getState().blurDiffTab();
  if (position >= 0) {
    explorer.restoreHistoryPoint(session.id, position);
  } else {
    // Another link replaced this entry in its tab since.
    explorer.switchSession(explorer.sessions.indexOf(session));
    explorer.navigateInTab({ table, hash }, undefined, tab);
  }
  if (tab && useExplorerStore.getState().activeTab !== tab) explorer.setActiveTab(tab);
  return true;
}

/** Show the view saved in the current history entry, after Back, Forward, a reload, or an edited URL. */
export function restoreExplorerStep(isNarrow: boolean): void {
  const state = readStep<ExplorerStep>();
  const isRecorded = state?.manifestExplorer && state.view !== undefined;
  if (!isRecorded || state.workspace !== workspace) openWorkspace(state?.workspace);
  const explorer = useExplorerStore.getState();
  const diff = useDiffBucketStore.getState();
  if (isRecorded) {
    if (state.search) {
      explorer.setInspectorOpen(false);
      if (isNarrow) explorer.restoreSearch(state.search);
      // Between two lists, Back also ends the modes started in between. Coming from
      // an entry, picking goes on if the bucket has something to compare with.
      const isFromList = isNarrow && stepAt<ExplorerStep>(previousStep())?.search !== undefined;
      if (!state.isPickingDiff && (isFromList || diff.items.length === 0)) diff.closeDiffTab();
      if (state.isPickingDiff && isFromList && !diff.diffTabOpen) diff.openDiffTab(false);
      if (isFromList) useCollectorStore.setState({ collectMode: state.isCollecting ?? false });
    } else if (state.sessionId === undefined && diff.diffTabOpen) {
      diff.focusDiffTab();
      explorer.setInspectorOpen(true);
    } else if (state.sessionId === undefined || !showEntry(state)) {
      // With that tab gone, the step behind it may only repeat what is on screen.
      const shown = stepAt<ExplorerStep>(previousStep());
      if (passOver((step) => isClosedView(step) || isSameView(step, shown)) || passOver(isClosedView)) return;
      explorer.setInspectorOpen(false);
    }
    // Back and Forward also walk archived manifest versions.
    if (state.versionIndex !== useExplorerStore.getState().selectedVersionIndex) {
      explorer.setSelectedVersionIndex(state.versionIndex);
    }
    // These tabs are not new, so they may stay behind the list.
    openCount = countOpenTabs();
  }
  syncExplorerStep(isNarrow, 'replace');
}
