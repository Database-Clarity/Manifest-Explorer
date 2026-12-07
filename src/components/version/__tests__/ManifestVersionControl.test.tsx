/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HistoryVersionMeta } from '../../../manifest/history';
import { ManifestVersionControl } from '../ManifestVersionControl';

const FULL_ID = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';
const OLDER_FULL_ID = 'b1b2c3d4-e5f6-4789-a012-3456789abcde';
const DIFF_ONLY_ID = 'v-99';

const versions: HistoryVersionMeta[] = [
  {
    i: 200,
    id: FULL_ID,
    version: '200.1.2.3',
    date: '2026-10-20',
    source: 'test',
    counts: { a: 1200, m: 340, r: 12, u: 0, c: 0 },
  },
  {
    i: 150,
    id: OLDER_FULL_ID,
    version: '150.9.8.7',
    date: '2025-03-04',
    source: 'test',
    counts: { a: 8, m: 2, r: 0, u: 0, c: 0 },
  },
  {
    i: 99,
    id: DIFF_ONLY_ID,
    version: '99.0.0.1',
    date: '2019-11-12',
    source: 'sqlite',
  },
];

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const onSelect = vi.fn();
const onOpen = vi.fn();
const onRetry = vi.fn();

function renderControl(
  overrides: Partial<Parameters<typeof ManifestVersionControl>[0]> = {},
): void {
  if (!root) throw new Error('Test root was not created');
  act(() => {
    root?.render(
      <ManifestVersionControl
        selectedVersionIndex={null}
        versions={versions}
        versionsLoading={false}
        versionsError={null}
        liveBuildVersion="215.1.2.3"
        onSelect={onSelect}
        onOpen={onOpen}
        onRetry={onRetry}
        {...overrides}
      />,
    );
  });
}

function trigger(): HTMLButtonElement {
  const element = host?.querySelector<HTMLButtonElement>('[data-select-trigger]');
  if (!element) throw new Error('Version trigger was not rendered');
  return element;
}

function popup(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[data-select-popup]');
  if (!element) throw new Error('Version popup is not open');
  return element;
}

function option(value: string): HTMLElement | null {
  return popup().querySelector<HTMLElement>(`[data-value="${value}"]`);
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  act(() => {
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
    .IS_REACT_ACT_ENVIRONMENT = true;
  onSelect.mockReset();
  onOpen.mockReset();
  onRetry.mockReset();
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  document.querySelectorAll('[data-select-popup]').forEach((node) => node.remove());
  vi.restoreAllMocks();
});

describe('ManifestVersionControl', () => {
  it('renders Live quietly and lists newest archived versions with counts', () => {
    renderControl();
    expect(trigger().textContent).toContain('Live');
    expect(trigger().title).toContain('Live');
    expect(trigger().title).toContain('215.1.2.3');

    act(() => trigger().click());
    expect(onOpen).toHaveBeenCalledOnce();
    expect(popup().textContent).toContain('Current');
    expect(popup().textContent).toContain('Archived manifests');

    const values = [...popup().querySelectorAll<HTMLElement>('[role="option"]')].map(
      (row) => row.dataset.value,
    );
    expect(values).toEqual(['live', '200', '150', '99']);
    expect(option('200')?.textContent).toContain('+1.2k');
    expect(option('200')?.textContent).toContain('~340');
    expect(option('200')?.textContent).toContain('-12');
    expect(option('200')?.textContent).toContain('200.1.2.3');
  });

  it('marks pre-February-2020 diff-only captures disabled and explains why', () => {
    renderControl();
    act(() => trigger().click());

    const diffOnly = option('99');
    expect(diffOnly?.getAttribute('aria-disabled')).toBe('true');
    expect(diffOnly?.textContent).toContain('Diff only');
    act(() => diffOnly?.click());
    expect(onSelect).not.toHaveBeenCalled();

    act(() => option('150')?.click());
    expect(onSelect).toHaveBeenCalledWith(150);
  });

  it('shows the compact archived date and full context on the closed trigger', () => {
    renderControl({
      selectedVersionIndex: 200,
      activeVersionDate: '2026-10-20',
      activeVersionBuild: '200.1.2.3',
      switching: true,
    });
    expect(trigger().textContent).toContain('Oct 20');
    expect(trigger().textContent).not.toContain('Live');
    expect(trigger().title).toContain('Oct 20, 2026');
    expect(trigger().title).toContain('build 200.1.2.3');
    expect(trigger().getAttribute('aria-label')).toContain('archived');
    expect(trigger().querySelector('[class*="spinner"]')).not.toBeNull();

    act(() => trigger().click());
    expect(option('200')?.getAttribute('aria-selected')).toBe('true');
  });

  it('selects Live from the Current section', () => {
    renderControl({ selectedVersionIndex: 200, activeVersionDate: '2026-10-20' });
    act(() => trigger().click());
    act(() => option('live')?.click());
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it('searches archived rows by date and build', () => {
    renderControl();
    act(() => trigger().click());
    const input = popup().querySelector<HTMLInputElement>('[data-select-search]');
    if (!input) throw new Error('Version search input was not rendered');
    expect(input.placeholder).toContain('Search date, release, patch, or build');

    setInputValue(input, '150.9.8.7');
    expect(popup().querySelectorAll('[role="option"]')).toHaveLength(1);
    expect(option('150')).not.toBeNull();
    expect(option('200')).toBeNull();

    setInputValue(input, 'no such version');
    expect(popup().querySelector('[role="status"]')?.textContent).toBe(
      'No matching manifest versions',
    );
  });

  it('shows a loading row on first open and a retry action on failure', () => {
    renderControl({ versions: null, versionsLoading: true });
    act(() => trigger().click());
    expect(popup().textContent).toContain('Loading archived versions');

    renderControl({ versions: null, versionsLoading: false, versionsError: 'network' });
    expect(popup().textContent).toContain("Couldn't load archived manifest versions");
    const retry = popup().querySelector<HTMLButtonElement>('[data-select-footer] button');
    expect(retry?.textContent).toBe('Retry');
    act(() => retry?.click());
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
