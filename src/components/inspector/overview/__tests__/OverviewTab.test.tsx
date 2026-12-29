/** @vitest-environment jsdom */

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { describeTable, loadManifestDocs } from '../../../../manifest/docs';
import { toSignedHash } from '../../../../manifest/hash';
import { useOverviewPrefsStore } from '../../../../stores/overviewPrefs';
import type {
  DefinitionDetailPayload,
  DefinitionRef,
  OverviewSocketPlug,
  OverviewStat,
} from '../../../../types/manifest';
import { OverviewTab } from '../../OverviewTab';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ITEM_TABLE = 'DestinyInventoryItemDefinition';
const STAT_RANGE = 1;
const STAT_STABILITY = 2;
let nextDetailHash = 4_000_000_000;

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

function makePlug(
  hash: number,
  name: string,
  itemTypeDisplayName: string,
  category: string,
  extra: Partial<OverviewSocketPlug> = {},
): OverviewSocketPlug {
  return {
    hash,
    name,
    itemTypeDisplayName,
    description: '',
    category,
    ...extra,
  };
}

function makeDetail(): DefinitionDetailPayload {
  const hash = nextDetailHash++;
  const rangeStat: OverviewStat = {
    statHash: STAT_RANGE,
    name: 'Range',
    description: 'How far the shot reaches.',
    value: 30,
    maximumValue: 100,
    isBar: true,
    investment: 30,
  };
  const stabilityStat: OverviewStat = {
    statHash: STAT_STABILITY,
    name: 'Stability',
    description: 'How steady the shot is.',
    value: 40,
    maximumValue: 100,
    isBar: true,
    investment: 25,
  };
  const arrowhead = makePlug(100, 'Arrowhead Brake', 'Barrel', 'barrels', {
    description: 'Greatly controls recoil.',
    isDefault: true,
    stats: [{ statHash: STAT_RANGE, name: 'Range', value: 10 }],
  });
  const barrels = [
    arrowhead,
    makePlug(101, 'Corkscrew Rifling', 'Barrel', 'barrels', {
      description: 'Balanced barrel.',
      stats: [{ statHash: STAT_RANGE, name: 'Range', value: 5 }],
    }),
    makePlug(102, 'Rifled Barrel', 'Barrel', 'barrels', {
      description: 'Long range.',
      stats: [{ statHash: STAT_RANGE, name: 'Range', value: 10 }],
    }),
    makePlug(103, 'Rifled Barrel', 'Barrel', 'barrels', {
      description: 'Long range.',
      isEnhanced: true,
      stats: [{ statHash: STAT_RANGE, name: 'Range', value: 20 }],
    }),
  ];
  const magazines = [
    makePlug(200, 'Appended Mag', 'Magazine', 'magazines', {
      description: 'More rounds.',
      stats: [{ statHash: STAT_RANGE, name: 'Range', value: 5 }],
    }),
    makePlug(201, 'Tactical Mag', 'Magazine', 'magazines', {
      description: 'Improved stability.',
      stats: [{ statHash: STAT_RANGE, name: 'Range', value: 15 }],
    }),
  ];
  const mods = Array.from({ length: 13 }, (_, index) =>
    makePlug(300 + index, `Mod ${index}`, 'Armor Mod', 'enhancements.v2_head'),
  );
  return {
    table: ITEM_TABLE,
    hash,
    data: {
      itemType: 3,
      classType: 0,
      displayProperties: { name: 'Test Weapon', description: 'A test weapon.' },
      sockets: {
        socketEntries: [
          { plugSetHash: 500, socketTypeHash: 70 },
          { plugSetHash: 501, socketTypeHash: 71 },
          { plugSetHash: 502, socketTypeHash: 72 },
        ],
      },
      quality: {
        currentVersion: 42,
        versions: [{ version: 1 }],
        infusionCategoryHashes: [7, 8],
      },
      talentGrid: { gridHash: 123 },
      damageTypeHashes: [1, 2],
    },
    coTables: [],
    resolvedRefs: {},
    overview: {
      stats: [rangeStat, stabilityStat],
      socketCategories: [
        {
          categoryHash: 10,
          name: 'Weapon Perks',
          sockets: [
            {
              socketIndex: 0,
              socketTypeName: 'Barrel',
              plugSetHash: 500,
              isRandomized: true,
              singleInitialPlug: arrowhead,
              plugs: barrels,
            },
            {
              socketIndex: 1,
              socketTypeName: 'Magazine',
              plugSetHash: 501,
              isRandomized: false,
              plugs: magazines,
            },
          ],
        },
        {
          categoryHash: 11,
          name: 'Armor Mods',
          sockets: [{
            socketIndex: 2,
            socketTypeName: 'Mod',
            plugSetHash: 502,
            plugs: mods,
          }],
        },
      ],
    },
  };
}

function Harness({
  detail,
  onNavigateRef,
  onCopy,
  onShowPath,
}: {
  detail: DefinitionDetailPayload;
  onNavigateRef: (ref: DefinitionRef, inNewTab?: boolean) => void;
  onCopy: (text: string, label: string) => void;
  onShowPath?: (path: string) => void;
}): ReactNode {
  return (
    <OverviewTab
      detail={detail}
      loadingFull={false}
      clarityEntry={null}
      clarityLoading={false}
      showClarity={false}
      imageScaling="sharp"
      onNavigateRef={onNavigateRef}
      onCopy={onCopy}
      onLoadFullItem={() => {}}
      {...(onShowPath ? { onShowPath } : {})}
    />
  );
}

function click(element: HTMLElement): void {
  act(() => element.click());
}

function controlByText(host: ParentNode, text: string): HTMLElement | undefined {
  return Array.from(host.querySelectorAll<HTMLElement>('a, button')).find(
    (button) => button.textContent?.trim() === text,
  );
}

function controlByTitle(host: ParentNode, title: string): HTMLElement | undefined {
  return Array.from(host.querySelectorAll<HTMLElement>('a, button')).find(
    (button) => button.title === title,
  );
}

function controlByTitlePrefix(host: ParentNode, prefix: string): HTMLElement | undefined {
  return Array.from(host.querySelectorAll<HTMLElement>('a, button')).find(
    (button) => button.title.startsWith(prefix),
  );
}

function sectionByTitle(host: HTMLElement, title: string): HTMLElement | undefined {
  const heading = Array.from(host.querySelectorAll<HTMLButtonElement>('h3 button')).find(
    (button) => button.textContent?.trim().startsWith(title),
  );
  return heading?.closest('section') ?? undefined;
}

function plugLink(host: HTMLElement, name: string): HTMLAnchorElement {
  const sockets = sectionByTitle(host, 'Sockets');
  if (!sockets) throw new Error('Could not find the Sockets section');
  const link = Array.from(sockets.querySelectorAll('a')).find(
    (candidate) =>
      !candidate.getAttribute('aria-label')?.startsWith('Open the enhanced') &&
      (candidate.textContent?.trim().startsWith(name) || candidate.title === `Open ${name}`),
  );
  if (!link) throw new Error(`Could not find plug ${name}`);
  return link;
}

function typeQuery(input: HTMLInputElement, query: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setValue.call(input, query);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function pointerOver(target: Element, pointerType = 'mouse'): void {
  const event = new MouseEvent('pointerover', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  act(() => {
    target.dispatchEvent(event);
  });
}

async function flushDocs(): Promise<void> {
  await act(async () => {
    await loadManifestDocs();
    await Promise.resolve();
  });
}

beforeEach(() => {
  useOverviewPrefsStore.setState({
    showTableInfo: true,
    showDescriptions: true,
    showHashes: true,
    tables: {},
  });
});

afterEach(() => {
  vi.useRealTimers();
  act(() => {
    for (const view of mounted.splice(0)) view.root.unmount();
  });
  document.body.replaceChildren();
});

describe('OverviewTab', () => {
  it('opens a perk in place and Ctrl-click or middle-click in a new tab', () => {
    const onNavigateRef = vi.fn();
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={onNavigateRef} onCopy={vi.fn()} />);

    click(plugLink(host, 'Corkscrew Rifling'));
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: ITEM_TABLE, hash: 101, label: 'Corkscrew Rifling' },
      false,
    );

    const appended = plugLink(host, 'Appended Mag');
    act(() => {
      appended.dispatchEvent(new MouseEvent('click', {
        bubbles: true, cancelable: true, ctrlKey: true,
      }));
    });
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: ITEM_TABLE, hash: 200, label: 'Appended Mag' },
      true,
    );

    const tactical = plugLink(host, 'Tactical Mag');
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1 });
    act(() => {
      tactical.dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
    act(() => {
      tactical.dispatchEvent(new MouseEvent('auxclick', {
        bubbles: true, cancelable: true, button: 1,
      }));
    });
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: ITEM_TABLE, hash: 201, label: 'Tactical Mag' },
      true,
    );

    // Shift+Click belongs to the browser, which has an address to open.
    onNavigateRef.mockClear();
    expect(tactical.getAttribute('href')).toBe('#/i/InventoryItem:201');
    const shiftClick = new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true });
    act(() => {
      tactical.dispatchEvent(shiftClick);
    });
    expect(shiftClick.defaultPrevented).toBe(false);
    expect(onNavigateRef).not.toHaveBeenCalled();
  });

  it('opens the enhanced perk next to its base perk', () => {
    const onNavigateRef = vi.fn();
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={onNavigateRef} onCopy={vi.fn()} />);

    const enhanced = host.querySelector<HTMLButtonElement>(
      'a[aria-label="Open the enhanced Rifled Barrel"]',
    );
    expect(enhanced).not.toBeNull();
    expect(plugLink(host, 'Rifled Barrel')).not.toBe(enhanced);
    click(enhanced!);
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: ITEM_TABLE, hash: 103, label: 'Rifled Barrel' },
      false,
    );
  });

  it('links plug sets, socket types, and socket categories', () => {
    const onNavigateRef = vi.fn();
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={onNavigateRef} onCopy={vi.fn()} />);
    const sockets = sectionByTitle(host, 'Sockets')!;

    click(controlByTitlePrefix(sockets, 'Open Plug Set 500,')!);
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: 'DestinyPlugSetDefinition', hash: 500 },
      false,
    );

    click(controlByTitlePrefix(sockets, 'Open Socket Type 70,')!);
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: 'DestinySocketTypeDefinition', hash: 70 },
      false,
    );

    click(controlByTitle(sockets, 'Open the Weapon Perks socket category')!);
    expect(onNavigateRef).toHaveBeenLastCalledWith(
      { table: 'DestinySocketCategoryDefinition', hash: 10, label: 'Weapon Perks' },
      false,
    );
  });

  it('opens the field card for a socket entry and shows its path in the JSON', async () => {
    const onShowPath = vi.fn();
    const host = mount(
      <Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={vi.fn()} onShowPath={onShowPath} />,
    );
    const sockets = sectionByTitle(host, 'Sockets')!;
    const indexButton = controlByTitle(sockets, 'sockets.socketEntries[0]: what is this field?');
    expect(indexButton?.textContent?.trim()).toBe('[0]');

    click(indexButton!);
    await flushDocs();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('sockets.socketEntries[0]');

    click(controlByText(dialog!, 'Show in JSON')!);
    expect(onShowPath).toHaveBeenCalledWith('sockets.socketEntries[0]');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('opens a documented field card from a fact label and copies its path', async () => {
    const docs = await loadManifestDocs();
    const field = docs.field(ITEM_TABLE, 'classType')!;
    const tableDoc = docs.table(ITEM_TABLE)!;
    const onCopy = vi.fn();
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={onCopy} />);
    const label = controlByText(host, 'Class');
    expect(label?.getAttribute('aria-haspopup')).toBe('dialog');

    click(label!);
    await flushDocs();
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('classType');
    expect(dialog?.textContent).toContain(field.type);
    expect(dialog?.textContent).toContain(field.description);
    const docsLink = Array.from(dialog!.querySelectorAll('a')).find((link) =>
      link.textContent?.includes('Bungie API docs'),
    );
    expect(docsLink?.getAttribute('href')).toBe(tableDoc.url);

    click(controlByText(dialog!, 'Copy path')!);
    expect(onCopy).toHaveBeenLastCalledWith('classType', 'Copied classType');
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('shows the raw investment only where it differs from the stat value', () => {
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={vi.fn()} />);
    const stats = sectionByTitle(host, 'Stats');
    expect(stats).not.toBeUndefined();
    expect(stats?.textContent).toContain('Range');
    expect(stats?.textContent).toContain('30');
    expect(stats?.textContent).toContain('Stability');
    expect(stats?.textContent).toContain('40');
    expect(stats?.querySelector('[title="investmentStats: 30"]')?.textContent).toBe('');
    expect(stats?.querySelector('[title="investmentStats: 25"]')?.textContent).toBe('25');
  });

  it('filters perks and stats by name', () => {
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={vi.fn()} />);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Filter overview"]')!;

    typeQuery(input, 'Corkscrew');
    expect(sectionByTitle(host, 'Sockets')?.textContent).toContain('Corkscrew');
    expect(sectionByTitle(host, 'Sockets')?.textContent).not.toContain('Arrowhead');
    expect(sectionByTitle(host, 'Stats')).toBeUndefined();

    typeQuery(input, 'Stability');
    expect(sectionByTitle(host, 'Stats')?.textContent).toContain('Stability');
    expect(sectionByTitle(host, 'Stats')?.textContent).not.toContain('Range');

    typeQuery(input, '');
    expect(sectionByTitle(host, 'Stats')?.textContent).toContain('Range');
  });

  it('turns Expand and Collapse off while the filter keeps matches open', () => {
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={vi.fn()} />);
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Filter overview"]')!;
    const button = (label: string) =>
      host.querySelector<HTMLButtonElement>(`button[aria-label="${label} all sections"]`)!;

    typeQuery(input, 'Stability');
    expect(button('Expand').disabled).toBe(true);
    expect(button('Collapse').disabled).toBe(true);

    typeQuery(input, '');
    expect(button('Collapse').disabled).toBe(false);
  });

  it('expands and collapses every section and socket pool', () => {
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={vi.fn()} />);
    const headings = () =>
      Array.from(host.querySelectorAll<HTMLButtonElement>('h3 button[aria-expanded]'));
    const poolToggle = () =>
      Array.from(
        sectionByTitle(host, 'Sockets')?.querySelectorAll<HTMLButtonElement>(
          'button[aria-expanded]',
        ) ?? [],
      ).find((button) => button.textContent?.includes('Armor Mod'));

    expect(poolToggle()?.getAttribute('aria-expanded')).toBe('false');
    click(controlByTitle(host, 'Expand all sections')!);
    expect(headings().length).toBeGreaterThan(0);
    expect(headings().every((button) => button.getAttribute('aria-expanded') === 'true')).toBe(true);
    expect(poolToggle()?.getAttribute('aria-expanded')).toBe('true');

    click(controlByTitle(host, 'Collapse all sections')!);
    expect(headings().every((button) => button.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(poolToggle()).toBeUndefined();

    const socketsHeading = headings().find((button) => button.textContent?.includes('Sockets'))!;
    click(socketsHeading);
    expect(poolToggle()?.getAttribute('aria-expanded')).toBe('false');
  });

  it('lists other fields with copyable raw values, SQLite ID, and only-in-JSON paths', () => {
    const onCopy = vi.fn();
    const detail = makeDetail();
    const signed = toSignedHash(detail.hash);
    expect(signed).not.toBe(detail.hash);
    const host = mount(<Harness detail={detail} onNavigateRef={vi.fn()} onCopy={onCopy} />);
    const other = sectionByTitle(host, 'Other fields');
    expect(other).not.toBeUndefined();
    expect(other?.textContent).toContain('SQLite ID');
    expect(other?.textContent).toContain('Only in the JSON');
    expect(controlByTitle(other!, 'quality.currentVersion: what is this field?')).not.toBeUndefined();

    const rawValue = controlByTitle(other!, 'Copy 3');
    expect(rawValue?.textContent).toBe('3');
    click(rawValue!);
    expect(onCopy).toHaveBeenLastCalledWith('3', 'Copied 3');

    const sqlite = controlByTitle(other!, `Copy ${signed}`);
    expect(sqlite).not.toBeUndefined();
    click(sqlite!);
    expect(onCopy).toHaveBeenLastCalledWith(String(signed), `Copied ${signed}`);

    for (const path of ['quality.versions', 'talentGrid']) {
      expect(controlByTitle(other!, `${path}: what is this field?`)).not.toBeUndefined();
    }
    expect(controlByTitle(other!, 'sockets: what is this field?')).toBeUndefined();
  });

  it('explains the table on top and lets the option hide it', () => {
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={vi.fn()} />);
    const summary = describeTable(ITEM_TABLE);
    expect(summary).toBeTruthy();
    expect(host.textContent).toContain(summary);

    click(controlByTitle(host, 'Overview options')!);
    const checkbox = Array.from(document.querySelectorAll('label'))
      .find((label) => label.textContent?.includes('Explain the table'))
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(true);
    act(() => checkbox!.click());
    expect(host.textContent).not.toContain(summary);
  });

  it('keeps the focus on a move button when its section reaches the end', () => {
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={vi.fn()} />);
    click(controlByTitle(host, 'Overview options')!);
    const names = () => [...document.querySelectorAll('button[aria-label^="Move "][aria-label$=" up"]')]
      .map((button) => button.getAttribute('aria-label')!);
    const second = names()[1]!;
    const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${second}"]`)!;
    button.focus();
    act(() => button.click());

    expect(names()[0]).toBe(second);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    const order = names();
    act(() => button.click());
    expect(names()).toEqual(order);

    const reset = [...document.querySelectorAll('button')].find((entry) => entry.textContent === 'Reset')!;
    reset.focus();
    act(() => reset.click());
    expect(document.activeElement).toBe(reset);
    expect(names()[1]).toBe(second);
  });

  it('opens a detail card on hover and keyboard focus, and Escape closes only the card', () => {
    const host = mount(<Harness detail={makeDetail()} onNavigateRef={vi.fn()} onCopy={vi.fn()} />);
    vi.useFakeTimers();
    const advance = (): void => {
      act(() => {
        vi.advanceTimersByTime(130);
      });
    };

    pointerOver(plugLink(host, 'Corkscrew Rifling'));
    advance();
    const hoverCard = document.querySelector('[role="tooltip"]');
    expect(hoverCard).not.toBeNull();
    expect(hoverCard?.textContent).toContain('Corkscrew Rifling');
    expect(hoverCard?.textContent).toContain('Balanced barrel.');

    const later = vi.fn();
    window.addEventListener('keydown', later, true);
    try {
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true,
      });
      act(() => {
        document.body.dispatchEvent(escape);
      });
      expect(escape.defaultPrevented).toBe(true);
      expect(later).not.toHaveBeenCalled();
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      expect(host.isConnected).toBe(true);
    } finally {
      window.removeEventListener('keydown', later, true);
    }

    const tactical = plugLink(host, 'Tactical Mag');
    act(() => tactical.focus());
    expect(document.activeElement).toBe(tactical);
    advance();
    const focusCard = document.querySelector('[role="tooltip"]');
    expect(focusCard).not.toBeNull();
    expect(focusCard?.textContent).toContain('Tactical Mag');

    const laterAfterFocus = vi.fn();
    window.addEventListener('keydown', laterAfterFocus, true);
    try {
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true,
      });
      act(() => {
        document.activeElement!.dispatchEvent(escape);
      });
      expect(escape.defaultPrevented).toBe(true);
      expect(laterAfterFocus).not.toHaveBeenCalled();
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
      expect(host.isConnected).toBe(true);
    } finally {
      window.removeEventListener('keydown', laterAfterFocus, true);
    }
  });
});
