/** @vitest-environment jsdom */

import {
  act,
  createElement,
  useCallback,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EntryDiffPanel } from '../../history/ManifestHistoryPage';
import { HistoryTab } from '../HistoryTab';
import { reconstructRevisionPair, reconstructRevisionSnapshot } from '../../../manifest/history';
import { useSettingsStore } from '../../../stores/settings';
import type { JsonExpandMode } from '../../../stores/explorer';

const { mockGetDefinition, mockFetchItemHistory } = vi.hoisted(() => {
  const storage = new Map<string, string>();
  const localStorageMock = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, String(value));
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => storage.clear(),
    key: (index: number) => Array.from(storage.keys())[index] ?? null,
    get length() {
      return storage.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: localStorageMock,
  });
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: localStorageMock,
  });
  return {
    mockGetDefinition: vi.fn(),
    mockFetchItemHistory: vi.fn(),
  };
});

vi.mock('../../../manifest/client', () => ({
  getDefinition: mockGetDefinition,
}));

vi.mock('../../../manifest/history', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../manifest/history')>();
  return {
    ...actual,
    fetchItemHistory: mockFetchItemHistory,
    reconstructRevisionPair: vi.fn(actual.reconstructRevisionPair),
    reconstructRevisionSnapshot: vi.fn(actual.reconstructRevisionSnapshot),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type HistoryEntry = React.ComponentProps<typeof EntryDiffPanel>['entry'];
type HistoryJsonState = Parameters<
  React.ComponentProps<typeof EntryDiffPanel>['onJsonStateChange']
>[1];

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

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function showDiff(host: HTMLElement): Promise<void> {
  await act(async () => {
    useSettingsStore.setState({ historyEntryViewMode: 'diff' });
    await import('../JsonDiffView');
  });
  expect(host.querySelector('[aria-label="JSON diff"]')).not.toBeNull();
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

function row(host: HTMLElement, path: string): HTMLElement | null {
  return host.querySelector<HTMLElement>(`[data-json-row-path="${path}"]`);
}

function toggleRow(host: HTMLElement, path: string): void {
  const target = row(host, path);
  if (!target) throw new Error(`Could not find JSON row ${path}`);
  const toggle = target.querySelector('button');
  if (!toggle) throw new Error(`Could not find JSON toggle for ${path}`);
  act(() => toggle.click());
}

function entry(hash: number, name: string): HistoryEntry {
  return {
    key: `DestinyInventoryItemDefinition:${hash}:m`,
    table: 'DestinyInventoryItemDefinition',
    hash,
    name,
    subtitle: 'Weapon',
    icon: '',
    tierType: 5,
    kind: 'm',
    versionIndex: 5,
    date: '2026-01-01',
    version: '1.0',
  };
}

const entryA = entry(101, 'History A');
const entryB = entry(202, 'History B');

function historyState(expanded: Record<string, boolean>, expandMode: JsonExpandMode) {
  return { expanded, expandMode };
}

beforeEach(() => {
  const version = { i: 5, id: 'manifest-5', date: '2026-01-01', source: 'test' };
  mockGetDefinition.mockImplementation(async (table: string, hash: number) => ({
    table,
    hash,
    data: {
      payload: { nested: { value: 'after' } },
      other: { leaf: 'unchanged context' },
    },
    coTables: [],
    resolvedRefs: {},
  }));
  mockFetchItemHistory.mockResolvedValue({
    available: true,
    versions: [version, { i: 3, id: 'manifest-3', date: '2025-12-01', source: 'test' }],
    revisions: [
      {
        v: 5,
        k: 'm',
        version,
        d: [[0, '/payload/nested/value', 'before', 'after']],
      },
    ],
  });
  useSettingsStore.setState({
    historyEntryViewMode: 'formatted',
    historyDiffLayout: 'split',
    imageScaling: 'sharp',
  });
});

afterEach(() => {
  act(() => {
    for (const view of mounted.splice(0)) view.root.unmount();
  });
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe('/history Formatted JSON expansion persistence', () => {
  it('restores manual overrides and Expand all mode across Diff/Formatted switches', async () => {
    const onJsonStateChange = vi.fn();
    const host = mount(
      createElement(EntryDiffPanel, {
        entry: entryA,
        onNavigateExplorer: vi.fn(),
        onJsonStateChange,
      }),
    );
    await settle();

    expect(row(host, 'payload.nested.value')).not.toBeNull();
    expect(reconstructRevisionPair).toHaveBeenCalledOnce();
    expect(reconstructRevisionSnapshot).not.toHaveBeenCalled();

    toggleRow(host, 'payload');
    expect(row(host, 'payload.nested.value')).toBeNull();

    await showDiff(host);
    expect(host.querySelector('[data-json-row-path]')).toBeNull();

    act(() => useSettingsStore.setState({ historyEntryViewMode: 'formatted' }));
    expect(row(host, 'payload.nested.value')).toBeNull();

    clickButton(host, 'Expand all');
    expect(row(host, 'payload.nested.value')).not.toBeNull();
    expect(row(host, 'other.leaf')).not.toBeNull();
    expect(host.textContent).toContain('Collapse unchanged');

    await showDiff(host);
    act(() => useSettingsStore.setState({ historyEntryViewMode: 'formatted' }));

    expect(row(host, 'other.leaf')).not.toBeNull();
    expect(host.textContent).toContain('Collapse unchanged');

    // A manual collapse after Expand all remains a per-path override.
    toggleRow(host, 'payload');
    expect(row(host, 'payload.nested.value')).toBeNull();

    await showDiff(host);
    act(() => useSettingsStore.setState({ historyEntryViewMode: 'formatted' }));

    expect(row(host, 'payload.nested.value')).toBeNull();
    expect(row(host, 'other.leaf')).not.toBeNull();
    expect(onJsonStateChange).toHaveBeenCalled();
    expect(reconstructRevisionPair).toHaveBeenCalledOnce();
  });

  it('restores per-tab state when a history entry panel remounts', async () => {
    const states = new Map<string, { expanded: Record<string, boolean>; expandMode: JsonExpandMode }>();

    function HistoryTabsHarness(): ReactNode {
      const [active, setActive] = useState<'a' | 'b'>('a');
      const statesRef = useRef(states);
      const saveState = useCallback(
        (key: string, patch: HistoryJsonState) => {
          const current = statesRef.current.get(key) ?? historyState({}, 'default');
          statesRef.current.set(key, { ...current, ...patch });
        },
        [],
      );
      const activeEntry = active === 'a' ? entryA : entryB;
      const activeState = statesRef.current.get(activeEntry.key);

      return createElement(
        'div',
        null,
        createElement(
          'button',
          { type: 'button', onClick: () => setActive('a') },
          'Tab A',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => setActive('b') },
          'Tab B',
        ),
        createElement(EntryDiffPanel, {
          key: active,
          entry: activeEntry,
          onNavigateExplorer: vi.fn(),
          initialJsonState: activeState,
          onJsonStateChange: saveState,
        }),
      );
    }

    const host = mount(createElement(HistoryTabsHarness));
    await settle();

    toggleRow(host, 'payload');
    expect(row(host, 'payload.nested.value')).toBeNull();

    clickButton(host, 'Tab B');
    await settle();
    expect(row(host, 'payload.nested.value')).not.toBeNull();

    clickButton(host, 'Tab A');
    await settle();
    expect(row(host, 'payload.nested.value')).toBeNull();

    clickButton(host, 'Expand all');
    expect(row(host, 'other.leaf')).not.toBeNull();

    clickButton(host, 'Tab B');
    await settle();
    clickButton(host, 'Tab A');
    await settle();

    expect(row(host, 'other.leaf')).not.toBeNull();
    expect(host.textContent).toContain('Collapse unchanged');
  });
});

it('reconstructs the Compare snapshots only when the inspector enters Compare mode', async () => {
  const host = mount(createElement(HistoryTab, {
    table: entryA.table,
    hash: entryA.hash,
    currentData: { payload: { nested: { value: 'after' } } },
    resolvedRefs: {},
    imageScaling: 'sharp',
    onNavigateRef: vi.fn(),
    onCopy: vi.fn(),
  }));
  await settle();
  expect(reconstructRevisionSnapshot).not.toHaveBeenCalled();

  clickButton(host, 'Compare');
  expect(reconstructRevisionSnapshot).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label="JSON diff"]')).not.toBeNull();
});

it('keeps archive cards and comparison controls browsable while waiting for the full definition', async () => {
  const openRelease = vi.fn();
  const props: React.ComponentProps<typeof HistoryTab> = {
    table: entryA.table,
    hash: entryA.hash,
    currentData: { displayProperties: { name: 'History A' } },
    resolvedRefs: {},
    imageScaling: 'sharp',
    onNavigateRef: vi.fn(),
    onCopy: vi.fn(),
    onOpenHistoryRelease: openRelease,
    isLite: true,
  };
  const host = mount(createElement(HistoryTab, props));
  await settle();
  const root = mounted.find((view) => view.host === host)!.root;
  const release = host.querySelector<HTMLAnchorElement>('a[href="/history/5"]')!;
  expect(release.textContent).toBe('View release');
  act(() => release.click());
  expect(openRelease).toHaveBeenCalledWith(5, entryA.table, entryA.hash);

  expect(host.textContent).toContain('Modified · 1 field');
  expect(host.querySelector('article [role="status"]')?.textContent).toContain('Waiting for the full definition');
  expect(reconstructRevisionPair).not.toHaveBeenCalled();
  expect(host.querySelector('button[aria-label="Download JSON snapshot"]')).toBeNull();

  clickButton(host, 'Compare');
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Waiting for the full definition');
  expect(reconstructRevisionSnapshot).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="JSON diff"]')).toBeNull();

  act(() => root.render(createElement(HistoryTab, {
    ...props,
    currentData: { payload: { nested: { value: 'after' } } },
    isLite: false,
  })));
  expect(host.querySelector('[aria-label="JSON diff"]')).not.toBeNull();
  expect(reconstructRevisionSnapshot).toHaveBeenCalledOnce();

  clickButton(host, 'Updates');
  expect(host.querySelector('article [aria-label="JSON diff"]')).not.toBeNull();
  expect(reconstructRevisionPair).toHaveBeenCalledOnce();
});
