/** @vitest-environment jsdom */

import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Node exposes its own localStorage accessor; install an in-memory storage before stores load. */
vi.hoisted(() => {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key) {
      return values.get(key) ?? null;
    },
    key(index) {
      return [...values.keys()][index] ?? null;
    },
    removeItem(key) {
      values.delete(key);
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage,
    writable: true,
  });
});

import type { DefinitionDetailPayload } from '../../../types/manifest';
import { useDiffBucketStore } from '../../../stores/diffBucket';
import { useExplorerStore } from '../../../stores/explorer';
import { DiffTab } from '../DiffTab';
import { JsonDiffView } from '../JsonDiffView';
import { JsonTree } from '../JsonTree';
import { OverviewTab } from '../OverviewTab';
import { ReferencesTab } from '../ReferencesTab';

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

function clickButton(host: HTMLElement, label: string | RegExp): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll('button')).find((candidate) =>
    typeof label === 'string'
      ? candidate.textContent?.trim() === label
      : label.test(candidate.textContent?.trim() ?? ''),
  );
  if (!button) throw new Error(`Could not find button ${String(label)}`);
  act(() => button.click());
  return button;
}

function treeProps(
  data: Record<string, unknown>,
  diffBefore?: unknown,
  overrides: Partial<React.ComponentProps<typeof JsonTree>> = {},
): ReactNode {
  return createElement(JsonTree, {
    data,
    diffBefore,
    resolvedRefs: {},
    onNavigateRef: vi.fn(),
    onCopy: vi.fn(),
    ...overrides,
  });
}

function nestedData(): Record<string, unknown> {
  const deep = { leaf: 'value' };
  const payload = {
    nested: {
      level1: {
        level2: {
          level3: {
            level4: {
              level5: {
                level6: {
                  level7: deep,
                },
              },
            },
          },
        },
      },
    },
    values: Array.from({ length: 130 }, (_, index) => index),
  };
  return { payload };
}

function rowCount(host: HTMLElement): number {
  return host.querySelectorAll('[data-json-row-path]').length;
}

function typeQuery(input: HTMLInputElement, query: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setValue.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

afterEach(() => {
  act(() => {
    for (const view of mounted.splice(0)) view.root.unmount();
  });
  document.body.replaceChildren();
  useDiffBucketStore.setState({
    items: [],
    baseKey: null,
    targetKey: null,
    diffTabOpen: false,
    diffTabActive: false,
  });
});

describe('Inspector JSON controls', () => {
  it.each(['Collapse', 'manual collapse'])('reveals Filter matches after %s and restores saved expansion', (mode) => {
    const saveExpansion = vi.fn();
    const saveMode = vi.fn();
    const deep = { suppressExpirationWhenObjectivesComplete: true };
    const branch = Array.from({ length: 10 }).reduce<Record<string, unknown>>(
      (child, _, index) => ({ [`level${index}`]: child }), deep,
    );
    const host = mount(treeProps({ inventory: branch }, undefined, {
      onExpandedChange: saveExpansion,
      onExpandModeChange: saveMode,
    }));
    const inventory = host.querySelector<HTMLElement>('[data-json-row-path="inventory"]')!;
    const toggle = inventory.querySelector('button')!;
    if (mode === 'Collapse') clickButton(host, 'Collapse');
    else act(() => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    saveExpansion.mockClear();
    saveMode.mockClear();

    const input = host.querySelector('input')!;
    const matchingField = '[data-json-row-path$=".suppressExpirationWhenObjectivesComplete"]';
    typeQuery(input, 'suppressExpirationWhenObjectivesComplete');
    expect(host.querySelector(matchingField)).not.toBeNull();
    act(() => toggle.click());
    expect(host.querySelector(matchingField)).toBeNull();
    expect(inventory.textContent).toContain('Matches hidden');
    act(() => toggle.click());
    expect(host.querySelector(matchingField)).not.toBeNull();
    typeQuery(input, '');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(inventory.textContent).not.toContain('Matches hidden');
    expect(saveExpansion).not.toHaveBeenCalled();
    expect(saveMode).not.toHaveBeenCalled();
  });

  it.each(['Filter', 'Find'])('owns the first two Escapes from the %s toolbar', (mode) => {
    const host = mount(treeProps({ displayProperties: { name: 'Sunshot' } }));
    clickButton(host, mode);
    const input = host.querySelector('input')!;
    const tree = host.querySelector('[role="tree"]');
    const bubbled = vi.fn();
    document.addEventListener('keydown', bubbled);
    try {
      act(() => input.focus());
      expect(input.closest('[data-escape-owner="true"]')).not.toBeNull();
      typeQuery(input, 'Sunshot');
      const escape = () => act(() => document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ));
      escape();
      expect(input.value).toBe('');
      expect(document.activeElement).toBe(input);
      act(() => input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', repeat: true, bubbles: true, cancelable: true }),
      ));
      expect(document.activeElement).toBe(input);
      escape();
      expect(document.activeElement).toBe(tree);
      expect(input.closest('[data-escape-owner="true"]')).toBeNull();
      expect(bubbled).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', bubbled);
    }
  });

  it('clears a populated inspector filter from elsewhere while leaving an open dialog in charge', () => {
    const host = mount(createElement('div', null,
      createElement('button', null, 'Inspector control'),
      createElement('div', { 'data-inspector-panel-active': 'true' },
        treeProps({ name: 'Sunshot' }, undefined, { initialFilter: 'Sunshot' }),
      ),
    ));
    const input = host.querySelector('input')!;
    const control = host.querySelector('button')!;
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    const escape = () => act(() => control.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    ));
    act(() => control.focus());
    escape();
    expect(input.value).toBe('Sunshot');
    dialog.remove();
    escape();
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
  });

  it('copies the same scalar or JSON container from either row action', () => {
    const onCopy = vi.fn();
    const host = mount(treeProps({ displayProperties: { name: 'Sunshot' } }, undefined, { onCopy }));
    for (const [path, title, expected] of [
      ['displayProperties.name', 'Copy value', 'Sunshot'],
      ['displayProperties', 'Copy displayProperties JSON', JSON.stringify({ name: 'Sunshot' }, null, 2)],
    ]) {
      const row = host.querySelector<HTMLElement>(`[data-json-row-path="${path}"]`)!;
      act(() => row.querySelector<HTMLButtonElement>(`[title="${title}"]`)!.click());
      expect(onCopy.mock.lastCall?.[0]).toBe(expected);
      act(() => row.click());
      clickButton(host.querySelector<HTMLElement>(`[data-row-actions-for="${path}"]`)!, 'Copy value');
      expect(onCopy.mock.lastCall?.[0]).toBe(expected);
    }
  });

  it('reveals exact Find matches past a chunk without changing saved collapse overrides', () => {
    const saveExpansion = vi.fn();
    const host = mount(treeProps({
      entries: Array.from({ length: 350 }, (_, index) => ({
        value: index === 1 || index === 349 ? 'Banshee-44' : String(index),
      })),
    }, undefined, {
      initialFilter: 'Banshee-44',
      initialExpanded: { entries: false },
      initialExpandMode: 'collapse',
      onExpandedChange: saveExpansion,
    }));
    clickButton(host, 'Find');
    const active = () => host.querySelector<HTMLElement>('[data-json-path]')?.dataset.jsonPath;
    expect(active()).toBe('entries[1].value');
    const input = host.querySelector<HTMLInputElement>('[aria-label="Find in JSON"]')!;
    const press = (key: string, shiftKey = false) => {
      const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
      act(() => { input.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(press('Tab')).toBe(false);
    expect(press('Tab', true)).toBe(false);
    expect(active()).toBe('entries[1].value');
    expect(press('Enter')).toBe(true);
    expect(active()).toBe('entries[349].value');
    expect(press('Enter', true)).toBe(true);
    expect(active()).toBe('entries[1].value');
    expect(saveExpansion).not.toHaveBeenCalled();
  });

  it('keeps the way to a jumped field open while its surroundings are toggled', () => {
    const onExpandedChange = vi.fn();
    const onJumpComplete = vi.fn();
    const onFilterChange = vi.fn();
    const host = mount(treeProps({
      blocks: { sockets: { entries: [{ plug: 1 }, { plug: 2 }], intro: { text: 'a' } } },
    }, undefined, {
      jumpToPath: 'blocks.sockets.entries', initialFilter: 'nothing', onExpandedChange, onJumpComplete,
      onFilterChange,
    }));
    const shown = () => Array.from(host.querySelectorAll<HTMLElement>('[data-json-row-path]'))
      .map((row) => row.dataset.jsonRowPath);
    const toggle = (path: string) => act(() =>
      host.querySelector(`[data-json-row-path="${path}"]`)!.querySelector('button')!.click());
    const opened = [
      'blocks', 'blocks.sockets', 'blocks.sockets.entries', 'blocks.sockets.entries[0]',
      'blocks.sockets.entries[1]', 'blocks.sockets.intro',
    ];
    expect(onJumpComplete).toHaveBeenCalledWith('blocks.sockets.entries');
    expect(shown()).toEqual(opened);
    expect(onExpandedChange).toHaveBeenLastCalledWith({
      blocks: true, 'blocks.sockets': true, 'blocks.sockets.entries': true,
    });
    expect(host.querySelector('input')!.value).toBe('');

    toggle('blocks.sockets.entries');
    expect(shown()).toEqual(['blocks', 'blocks.sockets', 'blocks.sockets.entries', 'blocks.sockets.intro']);
    toggle('blocks.sockets.entries');
    expect(shown()).toEqual(opened);
    toggle('blocks.sockets.entries[1]');
    expect(shown()).toContain('blocks.sockets.entries[1].plug');
    toggle('blocks.sockets');
    expect(shown()).toEqual(['blocks', 'blocks.sockets']);
  });

  it('bounds the number of mounted expanded rows on large snapshots', () => {
    const host = mount(treeProps({ entries: Array.from({ length: 1_000 }, (_, value) => ({ value })) }));
    clickButton(host, 'Expand');
    expect(rowCount(host)).toBeLessThan(100);
    expect(rowCount(host)).toBeGreaterThan(10);
  });

  it('expands and collapses every nested snapshot node, including deep and chunked children', () => {
    const host = mount(treeProps(nestedData()));
    const initial = rowCount(host);

    clickButton(host, 'Expand');
    const expanded = rowCount(host);
    expect(expanded).toBeGreaterThan(initial);
    expect(host.querySelector('[data-json-row-path*="level7"]')).not.toBeNull();
    expect(host.querySelector('[data-json-row-path="payload.values[129]"]')).not.toBeNull();

    clickButton(host, 'Collapse');
    expect(rowCount(host)).toBeLessThan(expanded);
  });

  it('keeps unchanged inspector snapshots on the regular Expand and Collapse controls', () => {
    const host = mount(treeProps({ payload: { nested: { value: 'present' } } }));
    expect(host.querySelector('button')?.textContent).not.toContain('Changes');
    expect(Array.from(host.querySelectorAll('button')).some((button) =>
      button.textContent?.trim() === 'Expand',
    )).toBe(true);
    expect(Array.from(host.querySelectorAll('button')).some((button) =>
      button.textContent?.trim() === 'Collapse',
    )).toBe(true);
  });

  it('expands and collapses all changed nodes in diff mode', () => {
    const before = {
      payload: {
        nested: { level1: { level2: { value: 'before' } } },
        values: Array.from({ length: 130 }, (_, index) => `before-${index}`),
      },
    };
    const after = {
      payload: {
        nested: { level1: { level2: { value: 'after' } } },
        values: Array.from({ length: 130 }, (_, index) => `after-${index}`),
      },
    };
    const host = mount(treeProps(after, before));
    const initial = rowCount(host);

    clickButton(host, 'Expand all');
    const expanded = rowCount(host);
    expect(expanded).toBeGreaterThan(initial);
    expect(host.querySelector('[data-json-row-path="payload.values[129]"]')).not.toBeNull();

    clickButton(host, 'Collapse all');
    const collapsed = rowCount(host);
    expect(collapsed).toBeLessThan(expanded);
    expect(host.querySelector('[data-json-row-path="payload.values[129]"]')).toBeNull();
  });

  it('shows full formatted context while preserving the changed-value highlight', () => {
    const before = {
      meta: { same: 'kept', changed: 'before' },
      rootSame: 'also kept',
    };
    const after = {
      meta: { same: 'kept', changed: 'after' },
      rootSame: 'also kept',
    };
    const host = mount(treeProps(after, before));

    expect(host.querySelector('[data-json-row-path="rootSame"]')).toBeNull();
    clickButton(host, 'Full');

    expect(host.querySelector('[data-json-row-path="rootSame"]')).not.toBeNull();
    expect(host.querySelector('[data-json-row-path="meta.same"]')).not.toBeNull();
    expect(host.textContent).toContain('before');
    expect(host.textContent).toContain('after');
    expect(host.querySelector('[aria-label="Changed"]')).not.toBeNull();
  });

  it('reveals unchanged siblings locally inside changed objects and at the root', () => {
    const before = {
      meta: { same: 'nested context', changed: 'before' },
      rootSame: 'root context',
    };
    const after = {
      meta: { same: 'nested context', changed: 'after' },
      rootSame: 'root context',
    };
    const host = mount(treeProps(after, before));

    expect(host.querySelector('[data-json-row-path="meta.same"]')).toBeNull();
    expect(host.querySelector('[data-json-row-path="rootSame"]')).toBeNull();
    clickButton(host, '⋯ Show 1 unchanged field');
    expect(host.querySelector('[data-json-row-path="meta.same"]')).not.toBeNull();
    expect(host.querySelector('[data-json-row-path="rootSame"]')).toBeNull();

    clickButton(host, '⋯ Show 1 unchanged field');
    expect(host.querySelector('[data-json-row-path="rootSame"]')).not.toBeNull();
  });

  it('Expand all bypasses chunking and Collapse unchanged returns to changed paths', () => {
    const before = {
      values: Array.from({ length: 130 }, (_, index) => `before-${index}`),
      same: 'context',
    };
    const after = {
      values: Array.from({ length: 130 }, (_, index) => `after-${index}`),
      same: 'context',
    };
    const host = mount(treeProps(after, before));

    expect(host.querySelector('[data-json-row-path="values[129]"]')).toBeNull();
    clickButton(host, 'Expand all');
    expect(host.querySelector('[data-json-row-path="values[129]"]')).not.toBeNull();
    expect(host.querySelector('[data-json-row-path="same"]')).not.toBeNull();
    expect(host.textContent).toContain('Collapse unchanged');

    clickButton(host, 'Collapse unchanged');
    expect(host.querySelector('[data-json-row-path="values[129]"]')).toBeNull();
    expect(host.querySelector('[data-json-row-path="same"]')).toBeNull();
    expect(host.textContent).toContain('Expand all');
  });

  it('renders Added and Removed fields with diff markers in Changes and Full modes', () => {
    const added = mount(treeProps({ name: 'New definition' }, null));
    expect(added.querySelector('[data-json-row-path="name"]')).not.toBeNull();
    expect(added.querySelector('[aria-label="Added"]')).not.toBeNull();
    clickButton(added, 'Full');
    expect(added.querySelector('[data-json-row-path="name"]')).not.toBeNull();
    expect(added.querySelector('[aria-label="Added"]')).not.toBeNull();
    clickButton(added, 'Expand all');
    expect(added.textContent).toContain('Collapse all');
    clickButton(added, 'Collapse all');
    expect(added.textContent).toContain('Expand all');

    const removed = mount(treeProps({}, { name: 'Removed definition' }));
    expect(removed.querySelector('[data-json-row-path="name"]')).not.toBeNull();
    expect(removed.querySelector('[aria-label="Removed"]')).not.toBeNull();
    clickButton(removed, 'Full');
    expect(removed.querySelector('[data-json-row-path="name"]')).not.toBeNull();
    expect(removed.querySelector('[aria-label="Removed"]')).not.toBeNull();
  });

  it('adds Copy and Download controls to the formatted diff toolbar', () => {
    const onCopy = vi.fn();
    const data = { value: 'snapshot' };
    const host = mount(treeProps(data, {}, { onCopy }));

    expect(
      Array.from(host.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === 'Copy',
      ),
    ).toBe(true);
    expect(
      Array.from(host.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === 'Download .json',
      ),
    ).toBe(true);
    clickButton(host, 'Copy');
    expect(onCopy).toHaveBeenCalledWith(
      JSON.stringify(data, null, 2),
      'Copied JSON snapshot',
    );
  });

  it('keeps the History mode toggle beside the summary on the far-left toolbar slot', () => {
    const host = mount(
      treeProps(
        { value: 'after', unchanged: 'context' },
        { value: 'before', unchanged: 'context' },
        { toolbarLeading: createElement('button', { type: 'button' }, 'History mode') },
      ),
    );

    const toolbarInfo = host.querySelector('[class*="toolbarInfo"]');
    const toolbarActions = host.querySelector('[class*="diffToolbarActions"]');
    expect(toolbarInfo?.textContent).toContain('History mode');
    expect(toolbarInfo?.textContent).toContain('~1 change');
    expect(toolbarActions?.textContent).not.toContain('History mode');
    expect(toolbarActions?.textContent).toContain('Changes');
    expect(toolbarActions?.textContent).toContain('Full');
  });

  it('hides Filter and Find controls while retaining leading controls and tree actions', () => {
    const host = mount(
      treeProps({ payload: { value: 1 } }, undefined, {
        hideSearch: true,
        toolbarLeading: createElement('span', null, 'History controls'),
      }),
    );

    expect(host.textContent).toContain('History controls');
    expect(host.querySelector('[aria-label="JSON search mode"]')).toBeNull();
    expect(host.querySelector('[aria-label="Filter JSON keys or values"]')).toBeNull();
    expect(
      Array.from(host.querySelectorAll('button')).some(
        (button) => button.textContent?.trim() === 'Expand',
      ),
    ).toBe(true);
  });

  it('shows resolved Bungie icons inside reference pills', () => {
    const host = mount(
      treeProps(
        { plugs: [{ plugItemHash: 839105230 }] },
        undefined,
        {
          resolvedRefs: {
            'DestinyInventoryItemDefinition:839105230': {
              table: 'DestinyInventoryItemDefinition',
              hash: 839105230,
              name: 'Arrowhead Brake',
              subtitle: 'Weapon Mod',
              icon: '/icons/arrowhead-brake.png',
            },
          },
        },
      ),
    );
    clickButton(host, 'Expand');

    const pill = host.querySelector(
      'button[title*="DestinyInventoryItemDefinition:839105230"]',
    );
    expect(pill?.textContent).toContain('Arrowhead Brake');
    expect(pill?.querySelector('img')).not.toBeNull();
  });
});

describe('JSON diff expansion and Wave-2 toolbar props', () => {
  const before = {
    ...Object.fromEntries(Array.from({ length: 460 }, (_, index) => [`field${index}`, index])),
    changed: 'old',
  };
  const after = { ...before, changed: 'new' };

  it('lets a per-gap Expand all reveal more than 400 hidden lines', () => {
    const host = mount(createElement(JsonDiffView, { before, after }));
    const allGapButtons = Array.from(host.querySelectorAll('button')).filter((button) =>
      /^Expand all \(\d+ lines\)$/.test(button.textContent?.trim() ?? ''),
    );
    expect(allGapButtons.length).toBeGreaterThan(0);
    expect(Number(allGapButtons[0]?.textContent?.match(/\((\d+) lines\)/)?.[1])).toBeGreaterThan(
      400,
    );
    act(() => allGapButtons[0]?.click());
    expect(host.querySelectorAll('[aria-label="More diff lines"]')).toHaveLength(0);
    expect(host.textContent).not.toMatch(/\d+ hidden lines/);
  });

  it('removes the render cap when the diff toolbar Expand all is clicked', () => {
    const host = mount(createElement(JsonDiffView, { before, after }));
    clickButton(host, 'Expand all');

    expect(host.querySelectorAll('[aria-label="More diff lines"]')).toHaveLength(0);
    expect(host.textContent).not.toMatch(/\d+ hidden lines/);
    expect(host.textContent).toContain('"field459"');
  });

  it('supports a controlled layout and places toolbar-leading content on the far left', () => {
    const onLayoutChange = vi.fn();
    const host = mount(
      createElement(JsonDiffView, {
        before: { value: 1 },
        after: { value: 2 },
        layout: 'split',
        onLayoutChange,
        toolbarLeading: createElement('button', { type: 'button' }, 'Wave 2'),
      }),
    );

    const toolbarInfo = host.querySelector('[class*="toolbarInfo"]');
    const toolbarActions = host.querySelector('[class*="toolbarActions"]');
    expect(toolbarInfo?.textContent).toContain('Wave 2');
    expect(toolbarActions?.textContent).not.toContain('Wave 2');
    expect(
      host.querySelector('button[aria-pressed="true"]')?.textContent?.trim(),
    ).toBe('Split');
    clickButton(host, 'Inline');
    expect(onLayoutChange).toHaveBeenCalledWith('inline');
  });
});

describe('Pinned Diff tab content', () => {
  it('offers the active definition from the empty bucket state', () => {
    useDiffBucketStore.setState({
      items: [],
      baseKey: null,
      targetKey: null,
      diffTabOpen: true,
      diffTabActive: true,
    });
    useExplorerStore.setState({
      query: '',
      results: [],
      filters: {
        table: 'all',
        tierTypes: [],
        damageTypes: [],
        classTypes: [],
        itemTypes: [],
        itemCategoryHashes: [],
        includeUnnamed: false,
        unnamedMode: 'auto',
        onlyRedacted: false,
      },
    });

    const activeItem = {
      table: 'DestinyInventoryItemDefinition',
      hash: 123,
      name: 'Test Item',
      subtitle: 'Weapon',
    };
    const host = mount(
      createElement(DiffTab, {
        baseDetail: null,
        targetDetail: null,
        baseLoading: false,
        targetLoading: false,
        activeItem,
        bucketOpen: false,
        setBucketOpen: vi.fn(),
        bucketTriggerRef: { current: null as HTMLButtonElement | null },
        onNavigateRef: vi.fn(),
        onCopy: vi.fn(),
      }),
    );

    expect(host.textContent).toContain('Add definitions to compare');
    clickButton(host, /Add active tab/);
    expect(useDiffBucketStore.getState().items.map((item) => item.hash)).toEqual([123]);
  });
});

describe('Overview navigation', () => {
  function overviewProps(detail: DefinitionDetailPayload, onNavigateRef = vi.fn()) {
    return {
      detail,
      loadingFull: false,
      clarityEntry: null,
      clarityLoading: false,
      showClarity: false,
      imageScaling: 'sharp' as const,
      onNavigateRef,
      onCopy: vi.fn(),
      onLoadFullItem: vi.fn(),
    };
  }

  it('shows a fixed perk description in place and keeps definition navigation explicit', () => {
    const onNavigateRef = vi.fn();
    const detail: DefinitionDetailPayload = {
      table: 'DestinyInventoryItemDefinition',
      hash: 1,
      data: {},
      coTables: [],
      resolvedRefs: {},
      overview: {
        socketCategories: [{
          categoryHash: 1,
          name: 'Intrinsic',
          sockets: [{
            socketIndex: 0,
            socketTypeName: 'Intrinsic',
            plugs: [{
              hash: 2,
              name: 'Sunburn',
              itemTypeDisplayName: '',
              description: 'This weapon fires explosive rounds.',
              category: 'intrinsics',
            }],
          }],
        }],
      },
    };
    const host = mount(createElement(OverviewTab, overviewProps(detail, onNavigateRef)));
    expect(host.textContent).toContain('explosive rounds');
    expect(onNavigateRef).not.toHaveBeenCalled();
    const open = host.querySelector<HTMLAnchorElement>('a[title="Open Sunburn"]')!;
    expect(open).not.toBeNull();
    act(() => open.click());
    expect(onNavigateRef).toHaveBeenCalledWith(
      expect.objectContaining({
        table: 'DestinyInventoryItemDefinition',
        hash: 2,
        label: 'Sunburn',
      }),
      false,
    );
  });

  it('links PlugSets from perk columns and mod pools, and expands or collapses every pool', () => {
    const onNavigateRef = vi.fn();
    const plugsOf = (prefix: string, start: number, count: number, category: string) =>
      Array.from({ length: count }, (_, index) => ({
        hash: start + index,
        name: `${prefix} ${index}`,
        itemTypeDisplayName: prefix,
        description: '',
        category,
      }));
    const detail: DefinitionDetailPayload = {
      table: 'DestinyInventoryItemDefinition',
      hash: 1,
      data: {
        itemType: 3,
        sockets: {
          socketEntries: [
            { reusablePlugSetHash: 10, randomizedPlugSetHash: 20 },
            { randomizedPlugSetHash: 30 },
            { reusablePlugSetHash: 40, randomizedPlugSetHash: 41 },
          ],
        },
      },
      coTables: [],
      resolvedRefs: {},
      overview: {
        socketCategories: [
          {
            categoryHash: 5,
            name: 'Weapon Perks',
            sockets: [
              {
                socketIndex: 0,
                socketTypeName: 'Barrel',
                plugs: plugsOf('Barrel', 1000, 2, 'barrels'),
                plugSetHash: 10,
                isRandomized: true,
              },
              {
                socketIndex: 1,
                socketTypeName: 'Magazine',
                plugs: plugsOf('Magazine', 1100, 2, 'magazines'),
                plugSetHash: 30,
                isRandomized: true,
              },
            ],
          },
          {
            categoryHash: 6,
            name: 'Armor Mods',
            sockets: [{
              socketIndex: 2,
              socketTypeName: 'Mod',
              plugs: plugsOf('Armor Mod', 1200, 13, 'enhancements.v2_head'),
            }],
          },
        ],
      },
    };
    const host = mount(createElement(OverviewTab, overviewProps(detail, onNavigateRef)));
    const byTitlePrefix = (root: ParentNode, prefix: string) => {
      const link = Array.from(root.querySelectorAll('a')).find(
        (candidate) => candidate.title.startsWith(prefix),
      );
      if (!link) throw new Error(`Could not find link titled ${prefix}`);
      return link;
    };

    const barrelColumn = host.querySelector<HTMLElement>('[role="group"][aria-label="Barrel"]')!;
    const magazineColumn = host.querySelector<HTMLElement>('[role="group"][aria-label="Magazine"]')!;
    act(() => byTitlePrefix(barrelColumn, 'Open Plug Set 20,').click());
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: 'DestinyPlugSetDefinition', hash: 20 },
      false,
    );
    act(() => byTitlePrefix(magazineColumn, 'Open Plug Set 30,').click());
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: 'DestinyPlugSetDefinition', hash: 30 },
      false,
    );

    const socketsSection = Array.from(host.querySelectorAll<HTMLElement>('section')).find(
      (section) => section.querySelector('h3 button')?.textContent?.includes('Sockets'),
    )!;
    expect(byTitlePrefix(socketsSection, 'Open Plug Set 41,')).not.toBeUndefined();
    const plugSet40 = byTitlePrefix(socketsSection, 'Open Plug Set 40,');
    act(() => plugSet40.click());
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: 'DestinyPlugSetDefinition', hash: 40 },
      false,
    );

    const headingToggles = () =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('h3 button[aria-expanded]'));
    const poolToggle = () => Array.from(
      socketsSection.querySelectorAll<HTMLButtonElement>('button[aria-expanded]'),
    ).find((button) => button.textContent?.includes('Armor Mod'));
    expect(poolToggle()?.getAttribute('aria-expanded')).toBe('false');
    clickButton(host, 'Expand');
    expect(headingToggles().length).toBeGreaterThan(0);
    expect(headingToggles().every((button) => button.getAttribute('aria-expanded') === 'true')).toBe(true);
    expect(poolToggle()?.getAttribute('aria-expanded')).toBe('true');

    clickButton(host, 'Collapse');
    expect(headingToggles().every((button) => button.getAttribute('aria-expanded') === 'false')).toBe(true);
    const socketsHeading = headingToggles().find((button) => button.textContent?.includes('Sockets'))!;
    act(() => socketsHeading.click());
    expect(poolToggle()?.getAttribute('aria-expanded')).toBe('false');
  });

  it('renders a searchable PlugSet summary and navigable resolved item rows', () => {
    const onNavigateRef = vi.fn();
    const reusablePlugItems = Array.from({ length: 13 }, (_, index) => ({
      plugItemHash: 7000 + index,
      currentlyCanRoll: index !== 0,
    }));
    const resolvedRefs = Object.fromEntries(
      reusablePlugItems.map((item, index) => [
        `DestinyInventoryItemDefinition:${item.plugItemHash}`,
        {
          table: 'DestinyInventoryItemDefinition',
          hash: item.plugItemHash,
          name: `Plug ${index}`,
          subtitle: 'Weapon Mod',
          icon: `/icons/plug-${index}.png`,
        },
      ]),
    );
    const detail: DefinitionDetailPayload = {
      table: 'DestinyPlugSetDefinition',
      hash: 811071122,
      data: { reusablePlugItems },
      coTables: [],
      resolvedRefs,
    };
    const host = mount(createElement(OverviewTab, overviewProps(detail, onNavigateRef)));

    expect(host.textContent).not.toContain('PlugSet Overview');
    expect(host.textContent).toContain('Plugs13, 1 retired');
    expect(host.textContent).toContain('Retired');
    const filter = host.querySelector<HTMLInputElement>('input[aria-label="Filter overview"]');
    expect(filter).not.toBeNull();
    typeQuery(filter!, 'Plug 2');
    expect(host.textContent).toContain('Plug 2');
    expect(host.textContent).not.toContain('Plug 0');
    typeQuery(filter!, '');

    const firstPlug = host.querySelector<HTMLAnchorElement>('a[title="Open Plug 0"]');
    expect(firstPlug).not.toBeNull();
    act(() => firstPlug?.click());
    expect(onNavigateRef).toHaveBeenCalledWith(
      {
        table: 'DestinyInventoryItemDefinition',
        hash: 7000,
        label: 'Plug 0',
        icon: '/icons/plug-0.png',
      },
      false,
    );
  });
});

describe('Reference path filtering', () => {
  it('uses the first matching path for the subtitle, picker focus, and jump', async () => {
    const table = 'DestinyInventoryItemDefinition';
    const matchingPath = 'defaultDamageTypeHash';
    const onJumpToPath = vi.fn();
    const host = mount(createElement(ReferencesTab, {
      scopeKey: 'DamageType:1',
      response: {
        references: Array.from({ length: 41 }, (_, index) => ({
          sourceTable: table,
          sourceHash: index + 10,
          sourceName: index === 0 ? 'Sunshot' : `Weapon ${index}`,
          sourceSubtitle: '',
          paths: index === 0 ? ['damageTypeHashes[0]', matchingPath, 'other[0]'] : ['damageTypeHashes[0]'],
        })),
        scannedTables: [table],
        unloadedPriorityTables: [],
        durationMs: 1,
      },
      loading: false,
      onNavigateRef: vi.fn(),
      onJumpToPath,
      onLoadPriorityTable: vi.fn(),
    }));
    typeQuery(host.querySelector('input')!, matchingPath);
    const rowToggle = host.querySelector<HTMLButtonElement>('[aria-label="Jump to field in Sunshot"]')!;
    expect(rowToggle.previousElementSibling?.textContent).toContain(matchingPath);
    await act(async () => {
      rowToggle.click();
    });
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const picker = document.querySelector('[aria-label="Matching fields in Sunshot"]')!;
    const paths = Array.from(picker.querySelectorAll('button'));
    expect(paths.map((button) => button.textContent)).toEqual([matchingPath, 'damageTypeHashes[0]', 'other[0]']);
    expect(document.activeElement).toBe(paths[0]);
    act(() => paths[0]!.click());
    expect(onJumpToPath).toHaveBeenCalledWith(
      expect.objectContaining({ table, hash: 10 }), matchingPath, false,
    );
  });
});
