/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDefinition } from '../../../manifest/client';
import { fetchItemHistory } from '../../../manifest/history';
import { useHistoryWorkspaceStore } from '../../../stores/historyWorkspace';
import { stepsSettled } from '../../../utils/__tests__/stepsSettled';
import { pushStep } from '../../../utils/browserSteps';
import {
  manifestReleaseSearchTerms,
  resolveManifestReleaseName,
} from '../../../data/manifestReleases';

vi.mock('../../../manifest/history', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../manifest/history')>(),
  fetchHistoryVersionsIndex: vi.fn(async () => ({
      schema: 1,
      generatedAt: '2024-01-01T00:00:00.000Z',
      buckets: {},
      versions: [
      { i: 2, id: 'manifest-2', version: '2.0.0.1', date: '2026-06-09', source: 'test' },
      {
        i: 1,
        id: 'manifest-1',
        version: '1.0.0.1',
        date: '2020-07-07',
        source: 'test',
        gapBefore: true,
      },
      { i: 0, id: 'manifest-0', version: '0.0.0.1', date: '2020-06-01', source: 'test' },
    ],
  })),
  getHistoryRevision: vi.fn(() => 'test-revision'),
  fetchManifestRelease: vi.fn(async (versionIndex: number) => ({
    v: versionIndex,
    date: versionIndex === 1 ? '2020-07-07' : '2024-01-01',
    version: `test.${versionIndex}`,
    totals: { a: 1, m: 0, r: 0, u: 0, c: 0 },
    tables: {
      DestinyInventoryItemDefinition: {
        a: [
          [1234, 'Test Item', 'Weapon', '', 3],
          [5678, 'Second Item', 'Weapon', '', 4],
        ],
      },
    },
  })),
  fetchItemHistory: vi.fn(async () => ({
    available: true,
    versions: [],
    revisions: [],
  })),
}));

vi.mock('../../../manifest/client', () => ({
  getDefinition: vi.fn(async () => null),
}));

import { ManifestHistoryPage } from '../ManifestHistoryPage';

let roots: Root[] = [];
let isMobileViewport = false;

function mockMatchMedia(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((media: string) => ({
      matches: isMobileViewport && media === '(max-width: 700px)',
      media,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function mountPage(host: HTMLElement): Root {
  const root = createRoot(host);
  roots.push(root);
  return root;
}

async function renderHistory(
  root: Root,
  versionIndex = 2,
  onSelectVersion: (versionIndex: number, replace?: boolean) => void = () => {},
  ensureManifestInitialized?: () => Promise<void>,
): Promise<void> {
  await act(async () => {
    root.render(
      <ManifestHistoryPage
        versionIndex={versionIndex}
        onSelectVersion={onSelectVersion}
        onNavigateExplorer={() => {}}
        ensureManifestInitialized={ensureManifestInitialized}
      />,
    );
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  });
}

async function flushHistoryLoads(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  });
}

function expandRelease(host: HTMLElement): void {
  const expandAll = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent?.includes('Expand all'),
  );
  if (!expandAll) throw new Error('Expand all button is missing');
  act(() => expandAll.click());
}

function openTestEntry(host: HTMLElement): void {
  const card = host.querySelector<HTMLButtonElement>(
    'button[title="Open Test Item history diff"]',
  );
  if (!card) throw new Error('Test Item release card is missing');
  act(() => card.click());
}

function openSecondEntry(host: HTMLElement): void {
  const card = host.querySelector<HTMLButtonElement>(
    'button[title="Open Second Item history diff"]',
  );
  if (!card) throw new Error('Second Item release card is missing');
  act(() => card.click());
}

function shownEntry(): string | null {
  const { isInspectorOpen, tabs, activeKey } = useHistoryWorkspaceStore.getState();
  return isInspectorOpen ? tabs.find(({ key }) => key === activeKey)?.name ?? null : null;
}

async function travel(delta: number): Promise<string | null> {
  await act(async () => {
    if (delta !== 0) window.history.go(delta);
    await stepsSettled();
  });
  return shownEntry();
}

describe('Destiny 2 manifest release labels', () => {
  it('resolves archive UTC dates and exposes names as version-search terms', () => {
    expect(resolveManifestReleaseName('2025-12-02T17:20:12.014Z')).toBe('Renegades');
    expect(resolveManifestReleaseName('2025-07-15T17:10:05.945Z')).toBe(
      'The Edge of Fate',
    );
    expect(resolveManifestReleaseName('2024-06-04')).toBe('The Final Shape');
    expect(resolveManifestReleaseName('2025-09-09')).toBe('Ash & Iron');
    expect(resolveManifestReleaseName('2026-06-09')).toBe('Monument of Triumph');
    expect(manifestReleaseSearchTerms('2024-06-04')).toContain('Final Shape');
    expect(resolveManifestReleaseName('invalid-date')).toBeNull();
  });
});

beforeEach(() => {
  roots = [];
  useHistoryWorkspaceStore.getState().reset();
  isMobileViewport = false;
  mockMatchMedia();
  // Two plain steps, so no sheet from an earlier test is next to this one.
  pushStep({}, '/history');
  pushStep({}, '/history');
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
    .IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  for (const root of [...roots]) {
    act(() => root.unmount());
  }
  await stepsSettled();
  roots = [];
  useHistoryWorkspaceStore.getState().reset();
  window.history.replaceState(window.history.state, '', '/');
});

describe('ManifestHistoryPage workspace', () => {
  it('boots the manifest on a cold history entry open before requesting its definition', async () => {
    window.history.replaceState(null, '', '/history/2');
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    let finishBoot!: () => void;
    const boot = new Promise<void>((resolve) => { finishBoot = resolve; });
    const ensureManifestInitialized = vi.fn(() => boot);
    const table = 'DestinyInventoryItemDefinition';
    const version = { i: 2, id: 'manifest-2', date: '2026-06-09', source: 'test' };
    const definitionRequest = vi.mocked(getDefinition).mockClear().mockResolvedValueOnce({
      table,
      hash: 1234,
      data: { hash: 1234, displayProperties: { name: 'Test Item' } },
      coTables: [],
      resolvedRefs: {},
    });
    vi.mocked(fetchItemHistory).mockResolvedValueOnce({
      available: true,
      versions: [version],
      revisions: [{ v: 2, k: 'a', version }],
    });
    await import('../../inspector/JsonDiffView');
    await renderHistory(root, 2, undefined, ensureManifestInitialized);
    expect(ensureManifestInitialized).not.toHaveBeenCalled();
    expect(definitionRequest).not.toHaveBeenCalled();

    expandRelease(host);
    openTestEntry(host);
    expect(ensureManifestInitialized).toHaveBeenCalledOnce();
    expect(definitionRequest).not.toHaveBeenCalled();

    await flushHistoryLoads();
    expect(host.querySelector('[role="tabpanel"] [role="status"]')?.textContent)
      .toContain('Archived revisions loaded. Loading live definition…');
    expect(host.querySelector('[aria-label="JSON diff"]')).toBeNull();

    await act(async () => finishBoot());
    expect(definitionRequest).toHaveBeenCalledExactlyOnceWith(table, 1234, true);
    const diff = host.querySelector('[aria-label="JSON diff"]');
    expect(diff?.textContent).toContain('1 change');
    expect(diff?.querySelector('[data-row-index]')).not.toBeNull();

    host.remove();
  });

  it('shows an unavailable notice when a failed definition request leaves no archived snapshot', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    vi.mocked(getDefinition).mockRejectedValueOnce(new Error('Network failed'));
    await renderHistory(root, 2, undefined, async () => {});
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();

    const status = host.querySelector('[role="tabpanel"] [role="status"]')?.textContent;
    expect(status).toContain('Entry diff unavailable');
    expect(status).toContain('Live definition could not load. Network failed');
    expect(host.querySelector('[aria-label="JSON diff"]')).toBeNull();

    host.remove();
  });

  it('shows the current definition without historical diff actions when the archive fails', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    type HistoryResult = Awaited<ReturnType<typeof fetchItemHistory>>;
    let finishArchive!: (result: HistoryResult) => void;
    vi.mocked(fetchItemHistory).mockReturnValueOnce(new Promise((resolve) => {
      finishArchive = resolve;
    }));
    vi.mocked(getDefinition).mockResolvedValueOnce({
      table: 'DestinyInventoryItemDefinition',
      hash: 1234,
      data: { hash: 1234 },
      coTables: [],
      resolvedRefs: {},
    });

    await import('../../inspector/JsonDiffView');
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();
    expect(host.querySelector('[role="tabpanel"] [role="status"]')?.textContent)
      .toContain('Live definition loaded. Loading archived revisions…');

    await act(async () => finishArchive({
      available: false,
      versions: [],
      revisions: [],
      error: 'Archive request failed',
    }));
    expect(host.querySelector('[role="tabpanel"] [role="status"]')?.textContent)
      .toContain('Archived revisions could not load. Archive request failed Showing the current definition.');
    expect(host.querySelector('[data-json-row-path="hash"]')?.textContent).toContain('1234');
    expect(host.querySelector('[aria-label="JSON diff"]')).toBeNull();
    expect(host.querySelector('[aria-label="Entry view"]')).toBeNull();
    expect(host.querySelector('[aria-label="Copy diff"], [aria-label="Download JSON snapshot"]')).toBeNull();
    host.remove();
  });

  it('shows patch and release context in the picker and links the official patch notes', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    await flushHistoryLoads();

    const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"]');
    expect(trigger?.textContent).toContain(
      'Jun 9, 2026 · Update 9.7.0 · Monument of Triumph',
    );
    expect(trigger?.title).toContain('Bungie version 2.0.0.1');

    const patchNotesLink = host.querySelector<HTMLAnchorElement>(
      'a[href="https://www.bungie.net/7/en/News/Article/destiny_update_9_7_0"]',
    );
    expect(patchNotesLink?.textContent).toContain('Update 9.7.0 patch notes');
    expect(patchNotesLink?.target).toBe('_blank');
    expect(patchNotesLink?.rel).toContain('noopener');

    act(() => trigger?.click());
    const option = document.body.querySelector<HTMLElement>(
      '[role="option"][data-current]',
    );
    expect(option?.textContent).toContain('Monument of Triumph');
    expect(option?.textContent).toContain('Update 9.7.0');
    expect(
      document.body.querySelector<HTMLInputElement>('[data-select-search]')?.placeholder,
    ).toBe('Search updates, releases, dates, or builds...');

    host.remove();
  });

  it('does not render a Release overview tab and provides adjacent version navigation', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    const onSelectVersion = vi.fn();
    await renderHistory(root, 2, onSelectVersion);

    expect(host.querySelector('[role="tab"][aria-selected="true"]')).toBeNull();
    expect(host.textContent).not.toContain('Release overview');
    expect(host.querySelector('[aria-label="Older release"]')?.getAttribute('title')).toBe(
      'Jul 7, 2020',
    );
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Newer release"]')?.disabled).toBe(
      true,
    );

    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Older release"]')?.click());
    expect(onSelectVersion).toHaveBeenLastCalledWith(1);
    await renderHistory(root, 1, onSelectVersion);
    await flushHistoryLoads();
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Newer release"]')?.click());
    expect(onSelectVersion).toHaveBeenLastCalledWith(2);
    await renderHistory(root, 0, onSelectVersion);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="Older release"]')?.disabled).toBe(
      true,
    );

    host.remove();
  });

  it('opens an entry in a split inspector tab and returns to the overview when the last tab closes', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();

    expect(host.querySelector('[aria-label="Resize release changes pane"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="History entry diffs"]')).not.toBeNull();
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      'Test Item',
    );

    act(() =>
      host.querySelector<HTMLButtonElement>(
        '[aria-label="Close Test Item history tab"]',
      )?.click(),
    );
    expect(host.querySelector('[aria-label="History diff inspector"]')).toBeNull();
    expect(host.querySelector('[aria-label="Resize release changes pane"]')).toBeNull();
    expect(host.querySelector('[aria-label="Release changes"]')).not.toBeNull();

    host.remove();
  });

  it('keeps the same entry in separate tabs across releases and reuses a tab within one release', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root, 2);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();

    await renderHistory(root, 1);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();
    openTestEntry(host);

    const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.title).toContain('Jun 9, 2026');
    expect(tabs[1]?.title).toContain('Jul 7, 2020');
    expect(tabs[0]?.textContent).toContain('Jun 9, 2026');
    expect(tabs[1]?.textContent).toContain('Jul 7, 2020');
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    expect(useHistoryWorkspaceStore.getState().tabs.map((entry) => entry.versionIndex)).toEqual([2, 1]);

    act(() => tabs[0]?.click());
    const releaseDate = host.querySelector('[role="tabpanel"]:not([hidden]) header time');
    expect(releaseDate?.textContent).toBe('Jun 9, 2026');
    expect(releaseDate?.parentElement?.className).toContain('entryVersionLineOtherRelease');
    expect(releaseDate?.parentElement?.getAttribute('title')).toBe('Manifest build test.2');
    host.remove();
  });

  it('keeps the selected entry tab, expanded categories, filters, counts, and scroll when remounted', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();

    act(() => {
      useHistoryWorkspaceStore.getState().updateOverview(2, {
        kindFilter: 'a',
        search: 'test',
        manualBucketOverrides: { DestinyInventoryItemDefinition: true },
        visibleCategoryCounts: { DestinyInventoryItemDefinition: 900 },
        scrollTop: 480,
      });
    });
    const initialScroller = host.querySelector<HTMLElement>(
      '[class*="overviewScroll"]',
    );
    if (!initialScroller) throw new Error('Release overview scroller is missing');
    act(() => {
      initialScroller.scrollTop = 480;
      initialScroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await flushHistoryLoads();
    act(() => root.render(null));

    await renderHistory(root);
    await flushHistoryLoads();

    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain(
      'Test Item',
    );
    const overviewScroll = host.querySelector<HTMLElement>('[class*="overviewScroll"]');
    expect(overviewScroll?.scrollTop).toBe(480);
    expect(
      host
        .querySelector<HTMLButtonElement>('button[class*="tableGroupSummary"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');
    expect(
      useHistoryWorkspaceStore.getState().overviews['2'],
    ).toMatchObject({
      kindFilter: 'a',
      search: 'test',
      visibleCategoryCounts: { DestinyInventoryItemDefinition: 900 },
    });

    host.remove();
  });

  it('remembers the last viewed release when returning to /history without a version index', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    const onSelectVersion = vi.fn();
    await renderHistory(root, 1, onSelectVersion);
    await flushHistoryLoads();

    expect(useHistoryWorkspaceStore.getState().lastVersionIndex).toBe(1);
    act(() => root.render(null));

    await renderHistory(root, null as unknown as number, onSelectVersion);
    await flushHistoryLoads();

    expect(onSelectVersion).toHaveBeenLastCalledWith(1, true);
    host.remove();
  });

  it('renders sign-free comma-formatted change counts and kind badges', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);

    expect(host.querySelector('[aria-label="Release change totals"]')).toBeNull();
    expect(host.textContent).toContain('Added2');
    expect(host.textContent).toContain('2 added');
    expect(host.textContent).not.toMatch(/[+~−]\s*1(?:\s|$)/);
    openTestEntry(host);
    await flushHistoryLoads();
    expect(host.querySelector('[class*="kindBadge"]')?.textContent).toBe('Added');

    host.remove();
  });

  it('shows the mobile Back sheet and preserves the release scroll position and open tabs', async () => {
    isMobileViewport = true;
    mockMatchMedia();
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);

    expandRelease(host);
    const overviewScroll = host.querySelector<HTMLElement>('[class*="overviewScroll"]');
    if (!overviewScroll) throw new Error('Release overview scroller is missing');
    overviewScroll.scrollTop = 420;
    openTestEntry(host);
    await flushHistoryLoads();

    expect(host.querySelector('[aria-label="Back to release changes"]')).not.toBeNull();
    act(() =>
      host.querySelector<HTMLButtonElement>('[aria-label="Back to release changes"]')?.click(),
    );

    expect(overviewScroll.scrollTop).toBe(420);
    expect(host.querySelector('[aria-label="Open tabs, 1"] span')?.textContent).toBe('1');
    expect(host.querySelector('[aria-label="Back to release changes"]')).toBeNull();
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Open tabs, 1"]')?.click());
    act(() =>
      document.querySelector<HTMLButtonElement>('[role="dialog"] [title^="Test Item ("]')?.click(),
    );
    expect(host.querySelector('[aria-label="Back to release changes"]')).not.toBeNull();

    host.remove();
  });

  it('pushes a mobile diff-sheet history state and closes it on browser Back without losing tabs', async () => {
    isMobileViewport = true;
    mockMatchMedia();
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();

    expect(window.history.state).toHaveProperty('sheet.key');
    expect(window.location.pathname).toBe('/history');
    expect(host.querySelector('[aria-label="Back to release changes"]')).not.toBeNull();

    window.history.replaceState({ releaseChanges: true }, '', window.location.href);
    act(() => {
      window.dispatchEvent(
        new PopStateEvent('popstate', { state: window.history.state }),
      );
    });

    expect(window.location.pathname).toBe('/history');
    expect(host.querySelector('[aria-label="Back to release changes"]')).toBeNull();
    expect(host.querySelector('[aria-label="Open tabs, 1"] span')?.textContent).toBe('1');
    host.remove();
  });

  it('uses browser history for the in-app mobile Back button instead of leaving a sheet entry behind', async () => {
    isMobileViewport = true;
    mockMatchMedia();
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();

    expect(window.history.state).toHaveProperty('sheet.key');
    act(() =>
      host.querySelector<HTMLButtonElement>('[aria-label="Back to release changes"]')?.click(),
    );
    await act(stepsSettled);

    expect(window.location.pathname).toBe('/history');
    expect(window.history.state?.sheet).toBeUndefined();
    expect(host.querySelector('[aria-label="Back to release changes"]')).toBeNull();
    expect(host.querySelector('[aria-label="Open tabs, 1"]')).not.toBeNull();

    host.remove();
  });

  it('steps back through the entries shown in the mobile sheet', async () => {
    isMobileViewport = true;
    mockMatchMedia();
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();
    openSecondEntry(host);
    await flushHistoryLoads();

    expect(shownEntry()).toBe('Second Item');
    expect(await travel(-1)).toBe('Test Item');
    expect(await travel(1)).toBe('Second Item');
    act(() => {
      const { tabs, setTabs } = useHistoryWorkspaceStore.getState();
      setTabs(tabs.slice(1), tabs[1]!.key);
    });
    expect(await travel(-1)).toBeNull();
    expect(await travel(1)).toBe('Second Item');
    act(() =>
      host.querySelector<HTMLButtonElement>('[aria-label="Back to release changes"]')?.click(),
    );
    expect(await travel(0)).toBeNull();
    expect(window.history.state?.sheet).toBeUndefined();
    host.remove();
  });

  it('undoes opened entries and tab switches on desktop down to the changes alone', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await travel(0);
    openSecondEntry(host);
    await travel(0);
    act(() => host.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="false"]')?.click());
    expect(await travel(0)).toBe('Test Item');
    expect(host.querySelector('[aria-label^="Open tabs"]')).toBeNull();

    expect(await travel(-1)).toBe('Second Item');
    expect(await travel(-1)).toBe('Test Item');
    expect(await travel(-1)).toBeNull();
    expect(host.querySelector<HTMLElement>('[aria-label="History diff inspector"]')?.hidden).toBe(true);
    expect(host.querySelector('[aria-label="Open tabs, 2"]')).not.toBeNull();
    expect(await travel(1)).toBe('Test Item');
    host.remove();
  });

  it('keeps an open entry beside another release without a step of its own', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await travel(0);
    const { step } = window.history.state;
    act(() => pushStep({}, '/history/1'));
    await renderHistory(root, 1);
    expect(await travel(0)).toBe('Test Item');
    expect(window.history.state.step).toBe(step + 1);
    expect(await travel(-1)).toBe('Test Item');
    expect(await travel(1)).toBe('Test Item');

    act(() => host.querySelector<HTMLButtonElement>('button[aria-label^="Close Test Item"]')?.click());
    expect(await travel(0)).toBeNull();
    expect(window.history.state).toMatchObject({ step: step + 1 });
    expect(window.history.state.sheet).toBeUndefined();
    host.remove();
  });

  it('scrolls newly opened and reactivated history tabs fully into the visible tab strip', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = mountPage(host);
    await renderHistory(root);
    expandRelease(host);
    openTestEntry(host);
    await flushHistoryLoads();

    const tabs = host.querySelector<HTMLElement>(
      '[role="tablist"][aria-label="History entry diffs"]',
    );
    if (!tabs) throw new Error('History tab strip is missing');
    Object.defineProperty(tabs, 'clientWidth', { configurable: true, value: 200 });
    Object.defineProperty(tabs, 'scrollWidth', { configurable: true, value: 500 });

    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
      if (this === tabs) {
        return {
          x: 100,
          y: 0,
          left: 100,
          right: 300,
          top: 0,
          bottom: 40,
          width: 200,
          height: 40,
          toJSON: () => ({}),
        };
      }
      if (this.className.toString().includes('entryTab')) {
        const label = this.querySelector('[role="tab"]')?.textContent ?? '';
        const baseLeft = label.includes('Second Item') ? 280 : 110;
        const left = baseLeft - tabs.scrollLeft;
        return {
          x: left,
          y: 0,
          left,
          right: left + 100,
          top: 0,
          bottom: 40,
          width: 100,
          height: 40,
          toJSON: () => ({}),
        };
      }
      return originalGetBoundingClientRect.call(this);
    };

    try {
      openSecondEntry(host);
      await flushHistoryLoads();
      const activeTab = host.querySelector<HTMLButtonElement>(
        '[role="tab"][aria-selected="true"]',
      )?.parentElement;
      if (!activeTab) throw new Error('Active history tab is missing');
      let activeRect = activeTab.getBoundingClientRect();
      expect(tabs.scrollLeft).toBeGreaterThan(0);
      expect(activeRect.left).toBeGreaterThanOrEqual(100);
      expect(activeRect.right).toBeLessThanOrEqual(300);

      act(() =>
        host.querySelector<HTMLButtonElement>(
          '[role="tab"][aria-selected="false"]',
        )?.click(),
      );
      const reactivatedTab = host.querySelector<HTMLButtonElement>(
        '[role="tab"][aria-selected="true"]',
      )?.parentElement;
      if (!reactivatedTab) throw new Error('Reactivated history tab is missing');
      activeRect = reactivatedTab.getBoundingClientRect();
      expect(tabs.scrollLeft).toBeLessThan(10);
      expect(activeRect.left).toBeGreaterThanOrEqual(100);
      expect(activeRect.right).toBeLessThanOrEqual(300);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }

    host.remove();
  });
});
