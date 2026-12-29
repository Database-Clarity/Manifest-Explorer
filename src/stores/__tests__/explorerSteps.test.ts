import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Node exposes its own localStorage accessor; the stores need one that works.
vi.hoisted(() => {
  const items = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    },
  });
});

const ITEM = 'DestinyInventoryItemDefinition';
const isPhone = { current: true };
let stop: () => void;

async function loadApp() {
  return {
    ...(await import('../../utils/browserSteps')),
    ...(await import('../../utils/__tests__/stepsSettled')),
    ...(await import('../collector')),
    ...(await import('../diffBucket')),
    ...(await import('../explorer')),
    ...(await import('../explorerSteps')),
  };
}
let app = await loadApp();

const store = () => app.useExplorerStore.getState();
const readStep = () => app.readStep();
const settle = (): Promise<void> => app.stepsSettled();
const sync = (): void => app.syncExplorerStep(isPhone.current);

function listen(): void {
  stop = app.onStep((event) => {
    if (event === 'moved') app.restoreExplorerStep(isPhone.current);
    else sync();
  });
}

/** Only what the browser keeps outlives this: its history and the storages. */
async function reload(): Promise<void> {
  stop();
  vi.resetModules();
  app = await loadApp();
  listen();
  app.restoreExplorerStep(isPhone.current);
  await settle();
}

/** The entry on screen, or the results list. */
function screen(): string {
  const { isInspectorOpen, sessions, activeSessionIndex, query, filters } = store();
  if (!isInspectorOpen) return `list ${filters.table} "${query}"`;
  if (app.useDiffBucketStore.getState().diffTabActive) return 'diff';
  const session = sessions[activeSessionIndex];
  return String(session?.history[session.historyIndex]?.hash ?? 'none');
}

async function back(delta = -1): Promise<string> {
  window.history.go(delta);
  await settle();
  return screen();
}
async function open(hash: number): Promise<void> {
  store().openInNewTab({ table: ITEM, hash });
  sync();
  await settle();
}
async function switchTo(index: number): Promise<void> {
  store().switchSession(index);
  sync();
  await settle();
}
async function follow(hash: number): Promise<void> {
  store().navigateInTab({ table: ITEM, hash });
  sync();
  await settle();
}

beforeEach(() => {
  isPhone.current = true;
  store().closeInspector();
  store().restoreSearch({ query: '', deepSearch: false, table: 'all', unnamedMode: 'auto' });
  store().setSelectedVersionIndex(null);
  // The page the visitor came from, so the closed tabs of earlier tests are out of reach.
  app.pushStep({ page: 'before' });
  window.history.pushState(null, '', '/#/');
  app.syncExplorerStep(true, 'replace');
  listen();
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
});

describe('phone browser history', () => {
  it('steps back through links to the list', async () => {
    await open(1);
    await follow(2);
    await follow(3);
    expect(await back()).toBe('2');
    expect(await back()).toBe('1');
    expect(await back()).toBe('list all ""');
    expect(await back(1)).toBe('1');
    expect(await back(2)).toBe('3');
  });

  it('returns to the entry a new tab was opened from', async () => {
    await open(1);
    await open(2);
    expect(await back()).toBe('1');
    expect(store().sessions).toHaveLength(2);
  });

  it('returns to the tab that was on screen before each switch', async () => {
    await open(1);
    await open(2);
    await open(3);
    await switchTo(1);
    await switchTo(0);
    expect([await back(), await back(), await back(), await back()]).toEqual(['2', '3', '2', '1']);
  });

  it('goes to the list in one step from any depth', async () => {
    const list = readStep()!.step;
    await open(1);
    await follow(2);
    await open(3);
    store().setInspectorOpen(false);
    sync();
    await settle();
    expect(screen()).toBe('list all ""');
    expect(readStep()!.step).toBe(list);
  });

  it('returns from the list to a shared entry that never had one', async () => {
    // Tells the list below this test apart from the one it opens.
    store().setTableFilter('DestinyLoreDefinition');
    app.syncExplorerStep(true, 'replace');
    window.history.pushState(null, '', '/#/i/InventoryItem:7');
    app.restoreExplorerStep(true);
    store().setInspectorOpen(false);
    sync();
    expect(screen()).toBe('list all ""');
    expect(await back()).toBe('7');
  });

  it('passes over a tab that was closed', async () => {
    await open(1);
    await open(2);
    await open(3);
    store().closeSession(1);
    sync();
    expect(await back()).toBe('1');
  });

  it('goes down to the same view once the tab between the two is closed', async () => {
    await open(1);
    const { step } = readStep()!;
    await open(2);
    await switchTo(0);
    store().closeSession(1);
    sync();
    await settle();
    expect([screen(), readStep()!.step]).toEqual(['1', step]);
    expect(await back()).toBe('list all ""');
  });

  it('skips a view that repeats behind a closed tab', async () => {
    await open(1);
    await open(2);
    await switchTo(0);
    await open(3);
    store().closeSession(1);
    sync();
    expect([await back(), await back()]).toEqual(['1', 'list all ""']);
  });

  it('shows the list when every earlier tab was closed', async () => {
    // The first step of the app, so there is nothing below it.
    window.history.pushState({ step: 1 }, '', '/#/i/InventoryItem:7');
    app.restoreExplorerStep(true);
    await open(8);
    store().closeSession(0);
    sync();
    expect(await back()).toMatch(/^list/);
    expect(store().sessions).toHaveLength(1);
  });

  it('leaves no dead step after closing the tab on screen', async () => {
    await open(1);
    await open(2);
    store().closeSession(1);
    sync();
    await settle();
    expect(screen()).toBe('1');
    expect(await back()).toBe('list all ""');
  });

  it('undoes a search and a table pick', async () => {
    store().setQuery('s');
    sync();
    store().setQuery('sunshot');
    sync();
    store().setTableFilter('DestinyLoreDefinition');
    sync();
    await open(1);
    expect(await back()).toBe('list DestinyLoreDefinition "sunshot"');
    expect(await back()).toBe('list all "sunshot"');
    expect(await back()).toBe('list all ""');
  });

  it('returns to the subtab a jump into the JSON started from', async () => {
    await open(1);
    store().setActiveTab('overview');
    sync();
    store().setActiveTab('pretty');
    app.syncExplorerStep(true, 'push');
    await back();
    expect([screen(), store().activeTab]).toEqual(['1', 'overview']);
  });

  it('follows the arrows inside a tab', async () => {
    await open(1);
    await follow(2);
    const { step } = readStep()!;
    store().jumpToHistoryIndex(0);
    sync();
    await settle();
    expect([screen(), readStep()!.step]).toEqual(['1', step! - 1]);
    store().jumpToHistoryIndex(1);
    sync();
    await settle();
    expect([screen(), readStep()!.step]).toEqual(['2', step]);
  });

  it('shows an entry again after another link replaced it in its tab', async () => {
    await open(1);
    await follow(2);
    await open(9);
    store().switchSession(0);
    store().jumpToHistoryIndex(0);
    sync();
    await settle();
    await follow(3);
    expect(await back()).toBe('1');
    expect(await back()).toBe('9');
    expect(await back()).toBe('2');
  });

  it('keeps the address bar in line after Back', async () => {
    await open(1);
    await follow(2);
    await back();
    expect(window.location.hash).toBe('#/i/InventoryItem:1');
    await back();
    expect(window.location.hash).toBe('#/');
  });

  it('ends picking for Diff and collecting with Back', async () => {
    const diff = app.useDiffBucketStore.getState;
    diff().openDiffTab(false);
    sync();
    await open(1);
    expect(await back()).toBe('list all ""');
    expect(diff().diffTabOpen).toBe(true);
    app.useCollectorStore.getState().toggleCollectMode();
    sync();
    await back();
    expect([diff().diffTabOpen, app.useCollectorStore.getState().collectMode]).toEqual([true, false]);
    await back();
    expect(diff().diffTabOpen).toBe(false);
    await back(1);
    expect(diff().diffTabOpen).toBe(true);
  });

  it('drops an empty Diff bucket on the way back to the list', async () => {
    await open(1);
    app.useDiffBucketStore.getState().openDiffTab(true);
    sync();
    await back();
    await back();
    expect(screen()).toBe('list all ""');
    expect(app.useDiffBucketStore.getState().diffTabOpen).toBe(false);
  });

  it('adds no step when a mode ends with Done', async () => {
    // Tells this list apart from those of the tests before it.
    store().setTableFilter('DestinyLoreDefinition');
    app.syncExplorerStep(true, 'replace');
    const { step } = readStep()!;
    const { openDiffTab, closeDiffTab } = app.useDiffBucketStore.getState();
    openDiffTab(false);
    sync();
    closeDiffTab();
    sync();
    await settle();
    expect(readStep()!.step).toBe(step);
  });

  it('closes and reopens Diff', async () => {
    await open(1);
    app.useDiffBucketStore.getState().openDiffTab(true);
    sync();
    expect(await back()).toBe('1');
    expect(await back(1)).toBe('diff');
  });
});

describe('phone browser history around reloads, new URLs and versions', () => {
  it('shows a pasted entry and goes back to the one before it', async () => {
    await open(1);
    window.location.hash = '#/i/InventoryItem:7';
    await settle();
    expect(screen()).toBe('7');
    expect(await back()).toBe('1');
    expect(await back()).toBe('list all ""');
    expect(await back(2)).toBe('7');
  });

  it.each([true, false])('returns to the search and tabs a pasted entry replaced (phone: %s)', async (isNarrow) => {
    isPhone.current = isNarrow;
    sync();
    store().setQuery('ace');
    sync();
    await open(1);
    await open(2);
    await open(3);
    store().closeSession(1);
    sync();
    while (!(await back()).startsWith('list'));
    window.location.hash = '#/i/InventoryItem:7';
    await settle();
    expect([screen(), store().sessions.length]).toEqual(['7', 1]);
    expect(await back()).toBe('list all "ace"');
    expect(store().sessions).toHaveLength(2);
    expect(await back(1)).toBe('7');
    expect(store().sessions).toHaveLength(1);
    expect(await back()).toBe('list all "ace"');
    expect(store().sessions.map(({ history }) => history[0]!.hash)).toEqual([1, 3]);
  });

  it('finds every tab after a jump across a pasted entry', async () => {
    isPhone.current = false;
    sync();
    await open(1);
    await open(2);
    window.location.hash = '#/i/InventoryItem:7';
    await settle();
    expect(await back(-3)).toBe('list all ""');
    expect(store().sessions).toHaveLength(2);
    expect(await back(1)).toBe('1');
    expect(await back(2)).toBe('7');
    expect(await back(-2)).toBe('1');
    expect(store().sessions).toHaveLength(2);
  });

  it('adds a list of its own for a pasted entry', async () => {
    await open(1);
    await back();
    window.location.hash = '#/i/InventoryItem:7';
    await settle();
    const { step } = readStep()!;
    store().setInspectorOpen(false);
    sync();
    await settle();
    expect(readStep()!.step).toBe(step! + 1);
    expect(await back(-2)).toBe('list all ""');
    expect(store().sessions[0]!.history[0]!.hash).toBe(1);
  });

  it('walks both ways after a reload, without losing tabs', async () => {
    await open(1);
    await open(2);
    await reload();
    expect(screen()).toBe('2');
    expect(await back()).toBe('1');
    expect(store().sessions).toHaveLength(2);
    expect(await back(1)).toBe('2');
  });

  it('passes over a tab that was closed after a reload and keeps the other one', async () => {
    await open(1);
    await open(2);
    await reload();
    store().closeSession(0);
    sync();
    expect(await back()).toBe('list all ""');
    expect(store().sessions).toHaveLength(1);
    expect(await back(1)).toBe('2');
  });

  it('leaves no repeated step after a reload when the tab on screen is closed', async () => {
    await open(1);
    await open(2);
    const { step } = readStep()!;
    await reload();
    store().closeSession(1);
    sync();
    await settle();
    expect([screen(), readStep()!.step]).toEqual(['1', step! - 1]);
  });

  it.each([true, false])('keeps the tabs behind the list after a reload (phone: %s)', async (isNarrow) => {
    isPhone.current = isNarrow;
    sync();
    await open(1);
    await open(2);
    await back(isNarrow ? -1 : -2);
    if (isNarrow) await back();
    await reload();
    expect(screen()).toBe('list all ""');
    expect(window.location.hash).toBe('#/');
    expect(store().sessions).toHaveLength(2);
    expect(await back(1)).toBe('1');
    expect(store().sessions).toHaveLength(2);
  });

  it('shows Diff again after a reload', async () => {
    await open(1);
    app.useDiffBucketStore.getState().openDiffTab(true);
    sync();
    await reload();
    expect(screen()).toBe('diff');
    expect(await back()).toBe('1');
  });

  it('adds a new list step once the browser dropped the old one', async () => {
    await open(1);
    await open(2);
    await open(3);
    const { step } = readStep()!;
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(3);
    store().setInspectorOpen(false);
    sync();
    await settle();
    expect([screen(), readStep()!.step]).toEqual(['list all ""', step! + 1]);
    expect(await back()).toBe('3');
  });

  it('keeps the live list below an archived version', async () => {
    const list = readStep()!.step;
    await open(1);
    store().setSelectedVersionIndex(12);
    app.syncExplorerStep(true, 'push');
    store().setInspectorOpen(false);
    sync();
    await settle();
    expect(readStep()).toMatchObject({ versionIndex: 12, step: list! + 3 });
    await back();
    expect([screen(), store().selectedVersionIndex]).toEqual(['1', 12]);
    await back();
    expect([screen(), store().selectedVersionIndex]).toEqual(['1', null]);
    await back();
    expect([screen(), store().selectedVersionIndex]).toEqual(['list all ""', null]);
  });

  it('adds a step for another search instead of overwriting the earlier one', async () => {
    store().setQuery('ace');
    sync();
    await open(1);
    store().restoreSearch({ query: 'sun', deepSearch: false, table: 'all', unnamedMode: 'auto' });
    store().setInspectorOpen(false);
    sync();
    await settle();
    expect(await back()).toBe('1');
    store().restoreSearch({ query: 'ace', deepSearch: false, table: 'all', unnamedMode: 'auto' });
    expect(await back()).toBe('list all "ace"');
  });
});

describe('open tabs list on phones', () => {
  let root: Root;
  const show = async (isOpen: boolean): Promise<void> => {
    act(() => root.render(createElement(Overlay, { isOpen })));
    await act(settle);
  };
  function Overlay({ isOpen }: { isOpen: boolean }): null {
    app.useBackDismiss(isOpen, () => root.render(createElement(Overlay, { isOpen: false })));
    return null;
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    root = createRoot(document.createElement('div'));
  });
  afterEach(async () => {
    await show(false);
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('opens a tab that Back had just left', async () => {
    await open(1);
    await open(2);
    const { step } = readStep()!;
    expect(await back()).toBe('1');
    await show(true);
    let arrivals = 0;
    const count = app.onStep(() => { arrivals += 1; });
    store().switchSession(1);
    sync();
    await show(false);
    await settle();
    count();
    expect(arrivals).toBeLessThan(3);
    expect([screen(), readStep()!.step]).toEqual(['2', step]);
    expect(await back()).toBe('1');
    expect(await back()).toBe('list all ""');
  });

  it('returns to the tab the list was opened on', async () => {
    await open(1);
    await open(2);
    const { step } = readStep()!;
    await show(true);
    store().switchSession(0);
    sync();
    await show(false);
    await settle();
    // The step of the list itself became the one of the tab chosen in it.
    expect([screen(), readStep()!.step]).toEqual(['1', step! + 1]);
    expect(await back()).toBe('2');
  });

  it('goes on to a closed tab’s neighbour when it is closed from the list', async () => {
    await open(1);
    await open(2);
    await show(true);
    store().closeSession(1);
    sync();
    await settle();
    await show(false);
    expect(screen()).toBe('1');
    expect(await back()).toBe('list all ""');
  });
});

describe('side-by-side browser history', () => {
  beforeEach(() => {
    isPhone.current = false;
    sync();
  });

  it('undoes opened entries, links and tab switches down to the list alone', async () => {
    await open(1);
    await open(2);
    await follow(3);
    await switchTo(0);
    expect([await back(), await back(), await back()]).toEqual(['3', '2', '1']);
    expect(await back()).toBe('list all ""');
    expect(window.location.hash).toBe('#/');
    expect(store().sessions).toHaveLength(2);
    expect(await back(1)).toBe('1');
  });

  it('adds no step for a search and keeps it on the way back', async () => {
    const { step } = readStep()!;
    store().setQuery('ace');
    sync();
    store().setTableFilter('DestinyLoreDefinition');
    sync();
    expect(readStep()!.step).toBe(step);
    await open(1);
    store().setQuery('sun');
    sync();
    expect(readStep()!.step).toBe(step! + 1);
    expect(await back()).toBe('list DestinyLoreDefinition "sun"');
    expect(window.location.hash).toContain('q=sun');
  });

  it('shows a tab opened in the background', async () => {
    store().openInNewTab({ table: ITEM, hash: 1 }, false);
    sync();
    expect(screen()).toBe('1');
    expect(await back()).toMatch(/^list/);
    store().openInNewTab({ table: ITEM, hash: 2 }, false);
    sync();
    expect(screen()).toBe('1');
    expect(await back()).toMatch(/^list/);
  });

  it('keeps the list alone when a waiting tab is closed from there', async () => {
    await open(1);
    await open(2);
    await back(-2);
    store().closeSession(0);
    sync();
    expect(screen()).toMatch(/^list/);
    expect(await back(2)).toBe('2');
  });

  it('goes back to the list step when the last tab is closed', async () => {
    const { step } = readStep()!;
    await open(1);
    await open(2);
    store().closeInspector();
    sync();
    await settle();
    expect(readStep()!.step).toBe(step);
  });

  it('drops an empty Diff bucket on the way back to the list', async () => {
    await open(1);
    app.useDiffBucketStore.getState().openDiffTab(true);
    sync();
    expect([await back(), await back()]).toEqual(['1', 'list all ""']);
    expect(app.useDiffBucketStore.getState().diffTabOpen).toBe(false);
  });

  it('starts with an open Diff tab and returns to it', async () => {
    app.useDiffBucketStore.getState().openDiffTab(false);
    sync();
    const { step } = readStep()!;
    await open(1);
    expect(await back()).toBe('diff');
    expect(readStep()!.step).toBe(step);
  });

  it('keeps the list and its step when the window gets narrow and wide again', async () => {
    await open(1);
    await back();
    for (const isNarrow of [true, false]) {
      isPhone.current = isNarrow;
      sync();
      expect(screen()).toMatch(/^list/);
    }
    expect(await back(1)).toBe('1');
    expect(await back()).toMatch(/^list/);
  });
});
