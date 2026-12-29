/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as manifestClient from '../../../manifest/client';
import type { DefinitionUsage } from '../../../types/manifest';
import { clearInspectorCaches } from '../../../utils/inspectorCache';
import { useOverviewData, type OverviewData, type OverviewDataOptions } from '../useOverviewData';

vi.mock('../../../manifest/client');
vi.mock('../../../manifest/history', () => ({ fetchItemHistory: vi.fn().mockResolvedValue({ status: 'absent' }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ITEMS = 'DestinyInventoryItemDefinition';
const client = vi.mocked(manifestClient);

let root: Root;
let data: OverviewData;

function Probe(props: OverviewDataOptions): null {
  data = useOverviewData(props);
  return null;
}

const options: OverviewDataOptions = {
  target: { table: 'DestinyObjectiveDefinition', hash: 7 },
  enabled: true,
  ready: true,
  loadedTableCount: 98,
  isPartial: false,
  hasAllItems: false,
  detail: null,
  showClarity: true,
  scope: 'en:v1:0',
};

const usageOf = (itemsIncluded: boolean, items: number[] = []): DefinitionUsage => ({
  direct:
    items.length > 0
      ? [{
          key: ITEMS,
          total: items.length,
          fields: [],
          entries: items.map((hash) => ({ table: ITEMS, hash, name: `Item ${hash}`, subtitle: '' })),
        }]
      : [],
  foundOn: [],
  itemsIncluded,
});

async function render(extra: Partial<OverviewDataOptions> = {}): Promise<void> {
  await act(async () => {
    root.render(<Probe {...options} {...extra} />);
    await vi.advanceTimersByTimeAsync(0);
  });
}

const settle = (): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

beforeEach(() => {
  vi.useFakeTimers();
  clearInspectorCaches();
  client.getOverviewContext.mockReset().mockResolvedValue({ notes: {}, trails: [] });
  client.getDefinitionUsage.mockReset().mockResolvedValue(usageOf(true));
  client.getClarityDescriptions.mockReset().mockResolvedValue({});
  root = createRoot(document.createElement('div'));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

describe('useOverviewData', () => {
  it('looks again once every item is available, even if the table count stays the same', async () => {
    client.getDefinitionUsage.mockResolvedValueOnce(usageOf(false)).mockResolvedValue(usageOf(true, [1]));
    await render();
    expect(data.usage?.itemsIncluded).toBe(false);

    await render({ hasAllItems: true });
    await settle();
    expect(client.getDefinitionUsage).toHaveBeenCalledTimes(2);
    expect(data.usage?.itemsIncluded).toBe(true);

    await settle();
    expect(client.getDefinitionUsage).toHaveBeenCalledTimes(2);
  });

  it('keeps an answer that already covers every item', async () => {
    await render();
    await render({ hasAllItems: true });
    await settle();
    expect(client.getDefinitionUsage).toHaveBeenCalledTimes(1);
  });

  it('finds the Clarity note of a perk through the plugs that grant it', async () => {
    const note = { hash: 11, name: 'Kill Clip', lines: ['More damage.'], content: [] };
    client.getDefinitionUsage.mockResolvedValue(usageOf(true, [11, 12]));
    client.getClarityDescriptions.mockResolvedValue({ 11: note });

    await render({ target: { table: 'DestinySandboxPerkDefinition', hash: 7 } });
    await settle();
    expect(client.getClarityDescriptions).toHaveBeenLastCalledWith([11, 12], undefined);
    expect(data.perkNotes).toEqual({ 11: note });
  });

  it('keeps the notes on screen while it refreshes the same perks', async () => {
    const note = { hash: 11, name: 'Kill Clip', lines: ['More damage.'], content: [] };
    const target = { table: 'DestinySandboxPerkDefinition', hash: 7 };
    client.getDefinitionUsage.mockImplementation(async () => usageOf(true, [11]));
    client.getClarityDescriptions.mockResolvedValue({ 11: note });
    await render({ target });
    await settle();

    client.getClarityDescriptions.mockReturnValue(new Promise(() => undefined));
    await render({ target, loadedTableCount: 99 });
    await settle();
    expect(client.getDefinitionUsage).toHaveBeenCalledTimes(2);
    expect(data.perkNotes).toEqual({ 11: note });
  });

  it('keeps an answer that arrives after the tab was left, but not for another version', async () => {
    let answer: (usage: DefinitionUsage) => void = () => undefined;
    client.getDefinitionUsage.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await render();
    await render({ enabled: false });
    await act(async () => { answer(usageOf(true, [1])); });

    await render();
    expect(client.getDefinitionUsage).toHaveBeenCalledTimes(1);
    expect(data.usage?.direct[0]?.total).toBe(1);

    await render({ scope: 'de:v1:0' });
    expect(client.getDefinitionUsage).toHaveBeenCalledTimes(2);
  });

  it('asks again after a failure', async () => {
    client.getDefinitionUsage.mockRejectedValueOnce(new Error('Manifest changed'));
    await render();
    expect(data.usage).toBeUndefined();
    await render({ enabled: false });
    await render();
    expect(data.usage?.itemsIncluded).toBe(true);
  });

  it('asks for no notes on behalf of entries that merely appear on items', async () => {
    client.getDefinitionUsage.mockResolvedValue(usageOf(true, [11, 12]));
    await render();
    await settle();
    expect(client.getClarityDescriptions).not.toHaveBeenCalled();
  });
});
