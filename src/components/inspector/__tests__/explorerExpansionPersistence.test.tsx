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
  displayProperties: { name: 'Sunshot', description: 'Cannon' },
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

function InspectorHarness(): ReactNode {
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
    references: null,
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
    mobileInspectorOpen: true,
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
    mobileInspectorOpen: false,
  });
});

describe('Explorer formatted JSON expansion persistence', () => {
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

  it('restores expansions after the Diff tab unmounts and remounts Formatted', () => {
    const host = mount(createElement(InspectorHarness));

    toggleRow(host, 'sockets');
    toggleRow(host, 'sockets.socketEntries');
    toggleRow(host, 'sockets.socketEntries[0]');
    toggleRow(host, 'sockets.socketEntries[0].plug');
    expect(row(host, 'sockets.socketEntries[0].plug.itemHash')).not.toBeNull();

    clickButton(host, 'Open Diff tab');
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
