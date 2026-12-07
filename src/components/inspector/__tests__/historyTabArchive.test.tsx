/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryVersionMeta, ResolvedItemRevision } from '../../../manifest/history';
import { HistoryTab } from '../HistoryTab';

vi.mock('../../../manifest/history', async (importOriginal) => {
  const versions: HistoryVersionMeta[] = [
    { i: 10, id: 'v10', version: '10.0.0.1', date: '2026-06-09', source: 'test' },
    { i: 7, id: 'v7', version: '7.0.0.1', date: '2025-09-01', source: 'test' },
    { i: 5, id: 'v5', version: '5.0.0.1', date: '2024-02-20', source: 'test' },
    { i: 3, id: 'v3', version: '3.0.0.1', date: '2023-01-10', source: 'test' },
  ];
  const revisions: ResolvedItemRevision[] = [
    { v: 10, k: 'm', d: [[0, '/name', 'Version 7', 'Version 10']], version: versions[0]! },
    { v: 7, k: 'm', d: [[0, '/name', 'Version 5', 'Version 7']], version: versions[1]! },
    { v: 5, k: 'm', d: [[0, '/name', 'Version 3', 'Version 5']], version: versions[2]! },
    { v: 3, k: 'a', d: [[1, '/name', 'Version 3']], version: versions[3]! },
  ];
  return {
    ...(await importOriginal<typeof import('../../../manifest/history')>()),
    fetchItemHistory: vi.fn(async () => ({
      available: true,
      versions,
      revisions,
    })),
  };
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function renderHistoryTab(
  selectedVersionIndex: number | null,
  selectedVersionDate: string | null = null,
): void {
  if (!root) throw new Error('Test root was not created');
  act(() => {
    root?.render(
      <HistoryTab
        table="DestinyInventoryItemDefinition"
        hash={42}
        currentData={{ name: 'Version 5' }}
        resolvedRefs={{}}
        imageScaling="sharp"
        onNavigateRef={() => {}}
        onCopy={() => {}}
        selectedVersionIndex={selectedVersionIndex}
        selectedVersionDate={selectedVersionDate}
      />,
    );
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  });
}

function buttonByText(label: string): HTMLButtonElement {
  const button = [...(host?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
    (candidate) => candidate.textContent?.includes(label),
  );
  if (!button) throw new Error(`Button "${label}" was not rendered`);
  return button;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
    .IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    },
  });
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.querySelectorAll('[data-select-popup]').forEach((node) => node.remove());
  vi.clearAllMocks();
});

describe('HistoryTab in an archived manifest', () => {
  it('clamps revisions and the version summary to the selected version', async () => {
    renderHistoryTab(5, '2024-02-20');
    await flush();

    const text = host?.textContent ?? '';
    expect(text).toContain('2 updates');
    expect(text).toContain('Feb 20, 2024');
    expect(text).not.toContain('Jun 9, 2026');
    expect(text).not.toContain('Sep 1, 2025');
    expect(text).toContain('2 newer updates in Live after Feb 20, 2024.');
  });

  it('labels the synthetic compare target "Selected version" and hides newer versions', async () => {
    renderHistoryTab(5, '2024-02-20');
    await flush();

    act(() => buttonByText('Compare').click());
    const selects = host?.querySelectorAll<HTMLButtonElement>('[data-select-trigger]');
    expect(selects?.length).toBe(2);

    act(() => selects?.[0]?.click());
    const popup = document.querySelector<HTMLElement>('[data-select-popup]');
    if (!popup) throw new Error('Compare version popup did not open');
    expect(popup.textContent).toContain('Selected version');
    expect(popup.textContent).not.toContain('Current live');
    const values = [...popup.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (row) => row.dataset.value,
    );
    expect(values).toEqual(['current', '5', '3']);
    expect(popup.textContent).not.toContain('Jun 9, 2026');
    expect(popup.textContent).not.toContain('Sep 1, 2025');
  });

  it('keeps the Live labels when no archived version is selected', async () => {
    renderHistoryTab(null);
    await flush();

    act(() => buttonByText('Compare').click());
    const selects = host?.querySelectorAll<HTMLButtonElement>('[data-select-trigger]');
    act(() => selects?.[0]?.click());
    const popup = document.querySelector<HTMLElement>('[data-select-popup]');
    expect(popup?.textContent).toContain('Current live');
    expect(popup?.textContent).toContain('Jun 9, 2026');
  });

  it('explains when no revisions exist at or before the selected version', async () => {
    renderHistoryTab(2, '2022-12-01');
    await flush();
    expect(host?.textContent).toContain(
      'No historical changes recorded for this definition at or before Dec 1, 2022.',
    );
    expect(host?.textContent).toContain('4 newer updates in Live after Dec 1, 2022.');
  });
});
