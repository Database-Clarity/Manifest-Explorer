/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ResultsPane, resetSavedResultsScroll } from '../ResultsPane';
import { createDefaultFilters, useExplorerStore } from '../../stores/explorer';
import { useSettingsStore } from '../../stores/settings';
import type { SearchResultItem } from '../../types/manifest';

const storage = vi.hoisted(() => {
  const values = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => { values.clear(); },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: localStorage,
  });
  return localStorage;
});

const items: SearchResultItem[] = Array.from({ length: 120 }, (_, index) => ({
  hash: index + 1,
  table: 'DestinyInventoryItemDefinition',
  name: `Result ${index + 1}`,
  subtitle: 'Weapon',
}));

let roots: Root[] = [];

function renderPane(root: Root, onOpenItem = vi.fn()): void {
  act(() => {
    root.render(
      <ResultsPane
        onOpenItem={onOpenItem}
        onRetryBoot={() => {}}
        onLoadMore={() => {}}
        onLoadAll={() => {}}
        loadMoreStep={100}
        loadingMore={false}
      />,
    );
  });
}

function createPaneRoot(host: HTMLElement): Root {
  const root = createRoot(host);
  roots.push(root);
  return root;
}

function unmountRoot(root: Root): void {
  act(() => root.unmount());
  roots = roots.filter((candidate) => candidate !== root);
}

function getScroller(host: HTMLElement): HTMLElement {
  const scroller = host.querySelector<HTMLElement>('div[aria-label="Search results"]');
  if (!scroller) throw new Error('Results scroller was not rendered');
  return scroller;
}

function dispatchScroll(scroller: HTMLElement, top: number): void {
  scroller.scrollTop = top;
  act(() => {
    scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
  });
}

beforeEach(() => {
  storage.clear();
  resetSavedResultsScroll();
  useExplorerStore.setState({
    query: 'weapon',
    appliedSearch: { query: 'weapon', table: 'all', deepSearch: false },
    deepSearch: false,
    filters: createDefaultFilters(),
    results: items,
    totalMatches: items.length,
    searchDurationMs: 0,
    searching: false,
    selectedResultIndex: 0,
  });
  Object.defineProperty(window, 'requestAnimationFrame', {
    configurable: true,
    value: undefined,
  });
  roots = [];
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
    .IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  for (const root of [...roots]) {
    unmountRoot(root);
  }
  vi.unstubAllGlobals();
  resetSavedResultsScroll();
});

describe('ResultsPane daily use', () => {
  it('distinguishes an empty Deep Search, a pending scan, and completed coverage', () => {
    const host = document.createElement('div');
    document.body.append(host);
    useExplorerStore.setState({ query: 'deep:', searching: true, deepScanRunning: true });
    const root = createPaneRoot(host);
    renderPane(root);

    expect(host.textContent).toContain('Enter a JSON search term');
    expect(host.textContent).not.toContain('Scanning JSON');
    expect(host.querySelector('[role="option"]')).toBeNull();

    act(() => useExplorerStore.setState({ query: 'deep:weapon' }));
    expect(host.textContent).toContain('Scanning JSON…');
    expect(host.textContent).toContain('Showing previous results');

    act(() => useExplorerStore.getState().setSearchResults(
      items, items.length, 100, false, 0, 0, [], [], 'idle', {
        appliedSearch: { query: 'deep:weapon', table: 'all', deepSearch: false },
        deepSearchCoverage: { scannedTables: 2, totalTables: 3, usedLiteFallback: false },
      },
    ));
    expect(host.querySelector('[role="status"]')?.textContent).toContain('2/3 tables');
    expect(host.textContent).not.toContain('Showing previous results');
    host.remove();
  });

  it('remembers explicit phone layout after a remount without changing desktop layout', () => {
    useSettingsStore.setState({ viewMode: 'list' });
    let mobile = true;
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: mobile && media.includes('max-width: 700px'),
      addEventListener() {},
      removeEventListener() {},
    }));

    const host = document.createElement('div');
    document.body.append(host);
    const grid = () => host.querySelector<HTMLButtonElement>('[aria-label="Grid view"]');
    const first = createPaneRoot(host);
    renderPane(first);
    act(() => grid()?.click());
    expect(grid()?.getAttribute('aria-pressed')).toBe('true');
    expect(useSettingsStore.getState().viewMode).toBe('list');
    unmountRoot(first);

    const second = createPaneRoot(host);
    renderPane(second);
    expect(grid()?.getAttribute('aria-pressed')).toBe('true');
    unmountRoot(second);

    mobile = false;
    renderPane(createPaneRoot(host));
    expect(grid()?.getAttribute('aria-pressed')).toBe('false');
    host.remove();
  });
});

describe('ResultsPane scroll restoration', () => {
  it('restores the exact scroll offset after opening an entry unmounts the pane', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const onOpenItem = vi.fn();
    const firstRoot = createPaneRoot(host);
    renderPane(firstRoot, onOpenItem);

    const scroller = getScroller(host);
    dispatchScroll(scroller, 1379);
    act(() => {
      host.querySelector<HTMLElement>('[role="option"]')?.click();
    });
    expect(onOpenItem).toHaveBeenCalledOnce();

    unmountRoot(firstRoot);
    const secondRoot = createPaneRoot(host);
    renderPane(secondRoot);

    expect(getScroller(host).scrollTop).toBe(1379);
    host.remove();
  });

  it('keeps a pending offset until results finish loading after remount', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const firstRoot = createPaneRoot(host);
    renderPane(firstRoot);
    dispatchScroll(getScroller(host), 1690);
    unmountRoot(firstRoot);

    act(() => {
      useExplorerStore.setState({ results: [], totalMatches: 0 });
    });
    const secondRoot = createPaneRoot(host);
    renderPane(secondRoot);
    expect(getScroller(host).scrollTop).toBe(0);

    act(() => {
      useExplorerStore.setState({ results: items, totalMatches: items.length });
    });
    expect(getScroller(host).scrollTop).toBe(1690);
    host.remove();
  });

  it('preserves scroll through draft edits and resets it when results apply or filters change', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createPaneRoot(host);
    renderPane(root);

    dispatchScroll(getScroller(host), 840);
    act(() => {
      useExplorerStore.getState().setQuery('armor');
    });
    expect(getScroller(host).scrollTop).toBe(840);
    act(() => {
      useExplorerStore.getState().setSearchResults(
        items, items.length, 0, false, 0, 0, [], [], 'idle',
        { appliedSearch: { query: 'armor', table: 'all', deepSearch: false } },
      );
    });
    expect(getScroller(host).scrollTop).toBe(0);

    dispatchScroll(getScroller(host), 520);
    act(() => {
      useExplorerStore.setState({
        filters: { ...useExplorerStore.getState().filters, tierTypes: [6] },
      });
    });
    expect(getScroller(host).scrollTop).toBe(0);
    host.remove();
  });
});
