/** @vitest-environment jsdom */

import {
  act,
  createElement,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DefinitionDetailPayload, DefinitionRef } from '../../../types/manifest';
import {
  useExplorerStore,
  type TabHistoryEntry,
} from '../../../stores/explorer';
import { useDiffBucketStore } from '../../../stores/diffBucket';
import { DefinitionInspector } from '../DefinitionInspector';
import { JsonTree } from '../JsonTree';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface MountedView {
  host: HTMLDivElement;
  root: Root;
}

const mounted: MountedView[] = [];

function mount(node: ReactNode): HTMLDivElement {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  act(() => root.render(node));
  return host;
}

function clickButton(host: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll('button')).find(
    (candidate) =>
      candidate.textContent?.trim() === label ||
      candidate.getAttribute('aria-label') === label,
  );
  if (!button) throw new Error(`Could not find button ${label}`);
  act(() => button.click());
  return button;
}

function toggleRow(host: HTMLElement, path: string): void {
  const row = host.querySelector<HTMLElement>(`[data-json-row-path="${path}"]`);
  if (!row) throw new Error(`Could not find JSON row ${path}`);
  const toggle = row.querySelector('button');
  if (!toggle) throw new Error(`Could not find JSON toggle for ${path}`);
  act(() => toggle.click());
}

function row(host: HTMLElement, path: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[data-json-row-path="${path}"]`);
}

function clickSessionTab(host: HTMLElement, label: string): void {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>('button[role="tab"]')).find(
    (candidate) => candidate.textContent?.includes(label),
  );
  if (!button) throw new Error(`Could not find session tab ${label}`);
  act(() => button.click());
}

function scroller(host: HTMLElement): HTMLElement {
  const element = host.querySelector<HTMLElement>('[data-inspector-scroll="true"]');
  if (!element) throw new Error('Could not find inspector scroller');
  return element;
}

function historyEntry(ref: DefinitionRef): TabHistoryEntry {
  return {
    table: ref.table,
    hash: ref.hash,
    ...(ref.label ? { label: ref.label } : {}),
    activeTab: 'pretty',
    scrollByTab: {},
  };
}

const refA: DefinitionRef = {
  table: 'DestinyInventoryItemDefinition',
  hash: 111,
  label: 'Sunshot',
};
const refB: DefinitionRef = {
  table: 'DestinyInventoryItemDefinition',
  hash: 222,
  label: 'Ace of Spades',
};

const dataA = {
  displayProperties: { name: 'Sunshot', description: 'Cannon', icon: '/img/sunshot.png' },
  sockets: {
    socketEntries: [
      { socketTypeHash: 1, plug: { itemHash: 101, name: 'Corkscrew Rifling' } },
      { socketTypeHash: 2, plug: { itemHash: 202, name: 'Accurized Rounds' } },
    ],
  },
};

const dataB = {
  displayProperties: { name: 'Ace of Spades' },
  perks: { entries: [{ itemHash: 303 }] },
};

const detailA: DefinitionDetailPayload = {
  table: refA.table,
  hash: refA.hash,
  data: dataA,
  coTables: [],
  resolvedRefs: {},
};

const detailB: DefinitionDetailPayload = {
  table: refB.table,
  hash: refB.hash,
  data: dataB,
  coTables: [],
  resolvedRefs: {},
};

const details: Record<string, DefinitionDetailPayload> = {
  [`${refA.table}:${refA.hash}`]: detailA,
  [`${refB.table}:${refB.hash}`]: detailB,
};

function InspectorHarness({
  references = null,
}: Partial<Pick<ComponentProps<typeof DefinitionInspector>, 'references'>>): ReactNode {
  const history = useExplorerStore((state) => state.history);
  const historyIndex = useExplorerStore((state) => state.historyIndex);
  const switchSession = useExplorerStore((state) => state.switchSession);
  const entry = historyIndex >= 0 ? history[historyIndex] : undefined;
  const currentRef: DefinitionRef | null = entry
    ? { table: entry.table, hash: entry.hash }
    : null;
  const detail = entry
    ? details[`${entry.table}:${entry.hash}`] ?? null
    : null;

  return createElement(DefinitionInspector, {
    width: 900,
    onResize: vi.fn(),
    currentRef,
    detail,
    loading: false,
    loadingFull: false,
    error: null,
    variants: [],
    variantsLoading: false,
    references,
    referencesLoading: false,
    baseDetail: null,
    targetDetail: null,
    baseLoading: false,
    targetLoading: false,
    clarityEntry: null,
    clarityLoading: false,
    showClarity: false,
    onNavigateRef: vi.fn(),
    onNavigateBack: vi.fn(),
    onNavigateForward: vi.fn(),
    onJumpToHistoryIndex: vi.fn(),
    onSwitchSession: switchSession,
    onLoadFullItem: vi.fn(),
    onLoadPriorityTable: vi.fn(),
    onRetry: vi.fn(),
    onShowInTab: vi.fn(),
  } satisfies ComponentProps<typeof DefinitionInspector>);
}

function installTabSessions(): void {
  const sessions = [
    {
      id: 'tab-a',
      history: [historyEntry(refA)],
      historyIndex: 0,
    },
    {
      id: 'tab-b',
      history: [historyEntry(refB)],
      historyIndex: 0,
    },
  ];
  useExplorerStore.setState({
    sessions,
    activeSessionIndex: 0,
    history: sessions[0]!.history,
    historyIndex: 0,
    activeTab: 'pretty',
    isInspectorOpen: true,
    inspectorMaximized: false,
  });
}

beforeEach(() => {
  if (typeof window.requestAnimationFrame !== 'function') {
    window.requestAnimationFrame = (callback) =>
      window.setTimeout(() => callback(performance.now()), 0);
    window.cancelAnimationFrame = (handle) => window.clearTimeout(handle);
  }
  if (typeof Element.prototype.scrollIntoView !== 'function') {
    Element.prototype.scrollIntoView = vi.fn();
  }
  useDiffBucketStore.setState({
    items: [],
    baseKey: null,
    targetKey: null,
    diffTabOpen: false,
    diffTabActive: false,
  });
  installTabSessions();
});

afterEach(() => {
  act(() => {
    for (const view of mounted.splice(0)) view.root.unmount();
  });
  document.body.replaceChildren();
  useExplorerStore.setState({
    sessions: [],
    activeSessionIndex: -1,
    history: [],
    historyIndex: -1,
    activeTab: 'pretty',
    isInspectorOpen: false,
  });
});

describe('Explorer formatted JSON expansion persistence', () => {
  it('restores both unwrapped Raw scroll offsets across view and session switches', () => {
    const host = mount(createElement(InspectorHarness));
    const clickView = (label: string) => act(() =>
      host.querySelector(`[data-label="${label}"]`)?.closest('button')?.click(),
    );
    clickView('Raw');
    clickButton(host, 'Wrap');
    const raw = () => host.querySelector<HTMLPreElement>('pre[data-inspector-scroll]')!;
    raw().scrollTop = 214;
    raw().scrollLeft = 542;
    clickView('Formatted');
    clickView('Raw');
    expect([raw().scrollTop, raw().scrollLeft]).toEqual([214, 542]);

    clickSessionTab(host, 'Ace of Spades');
    clickView('Raw');
    expect(raw().scrollLeft).toBe(0);
    raw().scrollTop = 80;
    raw().scrollLeft = 125;
    clickSessionTab(host, 'Sunshot');
    expect([raw().scrollTop, raw().scrollLeft]).toEqual([214, 542]);
    clickSessionTab(host, 'Ace of Spades');
    expect([raw().scrollTop, raw().scrollLeft]).toEqual([80, 125]);
  });

  it('names every view in full, with its count apart so only that can drop out', () => {
    const reference = {
      sourceTable: refB.table,
      sourceHash: refB.hash,
      sourceName: 'Ace of Spades',
      sourceSubtitle: '',
      paths: [],
    };
    const host = mount(createElement(InspectorHarness, {
      references: {
        references: [reference, { ...reference, sourceHash: 333 }],
        scannedTables: [],
        unloadedPriorityTables: [],
        durationMs: 0,
      },
    }));
    const tabs = Array.from(host.querySelectorAll('[aria-label="Inspector views"] [role="tab"]'));
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      'Formatted', 'Overview', 'Variants', 'References (2)', 'Raw', 'History',
    ]);
    expect(tabs[3]!.querySelector('[data-label]')!.textContent).toBe('References');
  });

  it('roves keyboard focus in both tab strips and keeps selection until activation', () => {
    const host = mount(createElement(InspectorHarness));
    const [sessions, views] = host.querySelectorAll('[role="tablist"]');
    for (const list of [sessions!, views!]) {
      const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      const first = tabs[0]!;
      const last = tabs.at(-1)!;
      const press = (key: string) => act(() => document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      ));
      act(() => first.focus());
      expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([first]);
      press('ArrowRight');
      expect(document.activeElement).toBe(tabs[1]);
      expect(first.getAttribute('aria-selected')).toBe('true');
      press('End');
      expect(document.activeElement).toBe(last);
      expect(tabs.filter((tab) => tab.tabIndex === 0)).toEqual([last]);
      press('ArrowRight');
      expect(document.activeElement).toBe(first);
      press('ArrowLeft');
      expect(document.activeElement).toBe(last);
      press('Home');
      expect(document.activeElement).toBe(first);
    }
  });

  it('reveals the focused session again when activating it leaves pinned Diff', async () => {
    useExplorerStore.getState().switchSession(1);
    useDiffBucketStore.getState().openDiffTab(false);
    const host = mount(createElement(InspectorHarness));
    await act(async () => { await import('../DiffTab'); });
    const tabList = host.querySelector('[aria-label="Open definitions"]')!;
    const [diff, , last] = Array.from(tabList.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const wrapper = last!.parentElement!;
    const strip = wrapper.parentElement!;
    vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 125, 44));
    vi.spyOn(wrapper, 'getBoundingClientRect').mockImplementation(() =>
      new DOMRect((useDiffBucketStore.getState().diffTabActive ? 180 : 240) - strip.scrollLeft, 0, 120, 44),
    );
    Object.defineProperties(strip, {
      clientWidth: { value: 125 },
      scrollWidth: { value: 400 },
    });

    act(() => {
      diff!.focus();
      diff!.click();
      diff!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(last);
    expect(useDiffBucketStore.getState().diffTabActive).toBe(true);
    act(() => last!.click());
    expect(useExplorerStore.getState().activeSessionIndex).toBe(1);
    expect(useDiffBucketStore.getState().diffTabActive).toBe(false);
    expect(wrapper.getBoundingClientRect().right).toBeLessThanOrEqual(125);
  });

  it('shares the selected comparison and keeps the existing session link on definition tabs', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      const host = mount(createElement(InspectorHarness));
      const sessionLink = useExplorerStore.getState().buildTabGroupShareUrl();
      await act(async () => { clickButton(host, 'Share tabs (2)'); });
      expect(writeText).toHaveBeenLastCalledWith(sessionLink);
      await act(async () => {
        useDiffBucketStore.getState().openPairInDiff(
          { ...refA, name: 'Sunshot', subtitle: '' },
          { ...refB, name: 'Ace of Spades', subtitle: '' },
        );
        await import('../DiffTab');
      });
      await act(async () => {
        const share = clickButton(host, 'Share diff');
        expect(share.title).toBe('Share comparison');
      });
      const url = new URL(writeText.mock.lastCall![0]);
      const params = new URLSearchParams(url.hash.split('?')[1]);
      expect(params.get('diffBase')).toBe(`${refA.table}:${refA.hash}`);
      expect(params.get('diffTarget')).toBe(`${refB.table}:${refB.hash}`);
      clickSessionTab(host, 'Sunshot');
      await act(async () => { clickButton(host, 'Share tabs (2)'); });
      expect(writeText).toHaveBeenLastCalledWith(sessionLink);
    } finally {
      if (original) Object.defineProperty(navigator, 'clipboard', original);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('opens the header icon preview and returns focus on Escape', async () => {
    const host = mount(createElement(InspectorHarness));
    const previewButton = host.querySelector<HTMLButtonElement>('[aria-label="Preview Sunshot icon"]')!;
    await act(async () => {
      previewButton.click();
      await import('../ImageLightbox');
    });
    const dialog = document.querySelector('[aria-label="Image viewer"]')!;
    expect(dialog.textContent).toContain('/img/sunshot.png');
    expect(dialog.contains(document.activeElement)).toBe(true);
    act(() => document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ));
    expect(dialog.isConnected).toBe(false);
    expect(document.activeElement).toBe(previewButton);
  });

  it('restores manually expanded nested paths and scroll position across tab switches', () => {
    const host = mount(createElement(InspectorHarness));

    toggleRow(host, 'sockets');
    toggleRow(host, 'sockets.socketEntries');
    toggleRow(host, 'sockets.socketEntries[0]');
    toggleRow(host, 'sockets.socketEntries[0].plug');

    expect(row(host, 'sockets.socketEntries[0].plug.itemHash')).not.toBeNull();

    const entryA = useExplorerStore.getState().history[0]!;
    expect(entryA.jsonExpanded).toMatchObject({
      sockets: true,
      'sockets.socketEntries': true,
      'sockets.socketEntries[0]': true,
      'sockets.socketEntries[0].plug': true,
    });

    scroller(host).scrollTop = 480;

    clickSessionTab(host, 'Ace of Spades');
    expect(row(host, 'perks.entries[0].itemHash')).toBeNull();

    clickSessionTab(host, 'Sunshot');

    expect(row(host, 'sockets.socketEntries[0].plug.itemHash')).not.toBeNull();
    expect(scroller(host).scrollTop).toBe(480);
  });

  it('restores Expand all and Collapse all modes and keeps manual overrides', () => {
    const host = mount(createElement(InspectorHarness));

    clickButton(host, 'Expand');
    expect(row(host, 'sockets.socketEntries[1].socketTypeHash')).not.toBeNull();

    clickSessionTab(host, 'Ace of Spades');
    clickSessionTab(host, 'Sunshot');
    expect(row(host, 'sockets.socketEntries[1].socketTypeHash')).not.toBeNull();

    // A manual collapse on top of Expand all must survive the round trip while
    // every other node stays expanded.
    toggleRow(host, 'sockets');
    expect(row(host, 'sockets.socketEntries[0]')).toBeNull();
    expect(row(host, 'displayProperties.name')).not.toBeNull();

    clickSessionTab(host, 'Ace of Spades');
    clickSessionTab(host, 'Sunshot');
    expect(row(host, 'sockets.socketEntries[0]')).toBeNull();
    expect(row(host, 'displayProperties.name')).not.toBeNull();

    clickButton(host, 'Collapse');
    expect(row(host, 'displayProperties.name')).toBeNull();

    clickSessionTab(host, 'Ace of Spades');
    clickSessionTab(host, 'Sunshot');
    expect(row(host, 'displayProperties.name')).toBeNull();
    expect(row(host, 'sockets.socketEntries[0]')).toBeNull();
  });

  it('restores expansions after the Diff tab unmounts and remounts Formatted', async () => {
    const host = mount(createElement(InspectorHarness));

    toggleRow(host, 'sockets');
    toggleRow(host, 'sockets.socketEntries');
    toggleRow(host, 'sockets.socketEntries[0]');
    toggleRow(host, 'sockets.socketEntries[0].plug');
    expect(row(host, 'sockets.socketEntries[0].plug.itemHash')).not.toBeNull();

    await act(async () => {
      clickButton(host, 'Open Diff tab');
      await import('../DiffTab');
    });
    clickSessionTab(host, 'Sunshot');

    expect(row(host, 'sockets.socketEntries[0].plug.itemHash')).not.toBeNull();
  });

  it('restores expansions and Expand all mode after in-tab navigation and Back', () => {
    const host = mount(createElement(InspectorHarness));

    toggleRow(host, 'sockets');
    toggleRow(host, 'sockets.socketEntries');
    toggleRow(host, 'sockets.socketEntries[0]');
    toggleRow(host, 'sockets.socketEntries[0].plug');
    expect(row(host, 'sockets.socketEntries[0].plug.itemHash')).not.toBeNull();

    clickButton(host, 'Expand');
    expect(row(host, 'sockets.socketEntries[1].socketTypeHash')).not.toBeNull();

    act(() => useExplorerStore.getState().navigateInTab(refB));
    expect(row(host, 'perks')).not.toBeNull();

    act(() => useExplorerStore.getState().navigateBack());

    expect(useExplorerStore.getState().historyIndex).toBe(0);
    expect(row(host, 'sockets.socketEntries[0].plug.itemHash')).not.toBeNull();
    expect(row(host, 'sockets.socketEntries[1].socketTypeHash')).not.toBeNull();
  });

  it('renders expanded descendants that sit beyond the initial array chunk', () => {
    const values: Array<{ index: number; metadata?: { label: string } }> = Array.from(
      { length: 130 },
      (_, index) => ({ index }),
    );
    values[129] = { index: 129, metadata: { label: 'last entry' } };
    const host = mount(
      createElement(JsonTree, {
        data: { values },
        resolvedRefs: {},
        initialExpanded: {
          values: true,
          'values[129]': true,
          'values[129].metadata': true,
        },
        onNavigateRef: vi.fn(),
        onCopy: vi.fn(),
      }),
    );

    expect(row(host, 'values[129]')).not.toBeNull();
    expect(row(host, 'values[129].metadata.label')).not.toBeNull();
  });
});
