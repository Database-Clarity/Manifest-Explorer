/** @vitest-environment jsdom */

import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OverviewRow } from '../../../../manifest/overviewModel';
import { OverviewActionsProvider } from '../links';
import { RowList, type RowListProps } from '../RowList';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mounted: { host: HTMLDivElement; root: Root }[] = [];

function List(props: Partial<RowListProps> & Pick<RowListProps, 'rows'>): ReactNode {
  const [limit, setLimit] = useState<number>();
  return (
    <OverviewActionsProvider value={{ navigate: vi.fn(), copy: vi.fn(), hrefOf: ({ table, hash }) => `#/i/${table}:${hash}` }}>
      <RowList
        showDescriptions
        showHashes={false}
        limit={limit}
        onLimitChange={setLimit}
        {...props}
      />
    </OverviewActionsProvider>
  );
}

function mount(rows: OverviewRow[], props: Partial<RowListProps> = {}): HTMLDivElement {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  act(() => root.render(<List rows={rows} {...props} />));
  return host;
}

function rowOf(index: number, extra: Partial<OverviewRow> = {}): OverviewRow {
  const title = `Item ${index}`;
  return {
    key: String(index),
    path: `list[${index}]`,
    title,
    link: { table: 'DestinyInventoryItemDefinition', hash: index + 1, label: title },
    badges: [],
    links: [],
    ...extra,
  };
}

const many = (count: number, extra: (index: number) => Partial<OverviewRow> = () => ({})): OverviewRow[] =>
  Array.from({ length: count }, (_, index) => rowOf(index, extra(index)));

const textsOf = (host: HTMLElement, selector: string): string[] =>
  [...host.querySelectorAll(selector)].map((element) => element.textContent ?? '');

const occurrences = (host: HTMLElement, text: string): number =>
  (host.textContent ?? '').split(text).length - 1;

const buttonNamed = (host: HTMLElement, name: string | RegExp): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find((button) =>
    typeof name === 'string' ? button.textContent === name : name.test(button.textContent ?? ''),
  );

afterEach(() => {
  act(() => {
    for (const view of mounted.splice(0)) view.root.unmount();
  });
  document.body.replaceChildren();
});

describe('RowList', () => {
  it('shows short plain labels as tags and sentences as text', () => {
    const plain = { link: undefined };
    expect(textsOf(mount([rowOf(0, plain), rowOf(1, plain)]), 'li')).toEqual(['Item 0', 'Item 1']);

    const sentence = 'You must finish the introduction before you can talk to this vendor.';
    const prose = mount([rowOf(0, { ...plain, title: sentence }), rowOf(1, plain)]);
    expect(prose.querySelector('li')).toBeNull();
    expect(prose.textContent).toContain(sentence);
  });

  it('keeps headings of large groups and turns many tiny ones into badges', () => {
    const grouped = mount(many(9, (index) => ({ group: `Group ${Math.floor(index / 3)}` })));
    expect(textsOf(grouped, 'h4')).toEqual(['Group 03', 'Group 13', 'Group 23']);

    const scattered = mount(many(10, (index) => ({ group: `Group ${index}` })));
    expect(scattered.querySelector('h4')).toBeNull();
    for (let index = 0; index < 10; index += 1) expect(occurrences(scattered, `Group ${index}`)).toBe(1);
  });

  it('says a badge that a whole group shares once', () => {
    const host = mount(many(3, (index) => ({
      group: 'Tier 1',
      badges: index === 0 ? ['Hidden', 'New'] : ['Hidden'],
    })));
    expect(occurrences(host, 'Hidden')).toBe(1);
    expect(host.querySelector('h4')?.textContent).toContain('Hidden');
    expect(occurrences(host, 'New')).toBe(1);
  });

  it('shows a description that every row repeats once', () => {
    const description = 'Unlocks with the season pass.';
    const same = mount(many(4, () => ({ description })));
    expect(occurrences(same, description)).toBe(1);
    expect(textsOf(same, 'p')).toEqual([description]);

    const hidden = mount(many(4, () => ({ description })), { showDescriptions: false });
    expect(occurrences(hidden, description)).toBe(0);

    const mixed = mount(many(5, (index) => ({ description: index < 3 ? description : `Text ${index}.` })));
    expect(occurrences(mixed, description)).toBe(0);
    expect(mixed.textContent).toContain('Text 3.');
    expect(mixed.textContent).toContain('Text 4.');
  });

  it('always shows a description that names its row', () => {
    const host = mount(
      many(4, () => ({ description: 'Speak with Ikora.', isNamedByDescription: true })),
      { showDescriptions: false },
    );
    expect(occurrences(host, 'Speak with Ikora.')).toBe(4);
  });

  it('asks before it shows a long remainder but not a short one', () => {
    const short = mount(many(30));
    expect(short.textContent).toContain('Item 29');
    expect(buttonNamed(short, /^Show/)).toBeUndefined();

    const long = mount(many(31));
    expect(long.textContent).not.toContain('Item 30');
    act(() => buttonNamed(long, 'Show 7 more')!.click());
    expect(long.textContent).toContain('Item 30');
    expect(buttonNamed(long, /^Show/)).toBeUndefined();
  });

  it('shows hashes on request, but not twice for unnamed definitions', () => {
    const rows = [
      rowOf(1000),
      rowOf(2000, {
        title: 'Plug Set 2001',
        link: { table: 'DestinyPlugSetDefinition', hash: 2001, label: 'Plug Set 2001', isUnnamed: true },
      }),
    ];
    expect(occurrences(mount(rows), '1001')).toBe(0);
    const host = mount(rows, { showHashes: true });
    expect(occurrences(host, '1001')).toBe(1);
    expect(occurrences(host, '2001')).toBe(1);
  });

  it('picks one group of a long list', () => {
    const host = mount(many(40, (index) => ({ group: ['Weapons', 'Armor', 'Mods', 'Ships'][index % 4] })));
    const picker = host.querySelector('[role="group"]')!;
    expect(textsOf(picker as HTMLElement, 'button')).toEqual(['All40', 'Weapons10', 'Armor10', 'Mods10', 'Ships10']);

    const armor = buttonNamed(host, 'Armor10')!;
    act(() => armor.click());
    expect(armor.getAttribute('aria-pressed')).toBe('true');
    expect(host.textContent).toContain('Item 37');
    expect(host.textContent).not.toContain('Item 36');
  });
});
