/** @vitest-environment jsdom */
import { act, createRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useExplorerStore } from '../../stores/explorer';
import { useSearchHistoryStore } from '../../stores/searchHistory';
import { Header, type HeaderProps } from '../Header';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface MountedView {
  host: HTMLDivElement;
  root: Root;
}

const mounted: MountedView[] = [];
const noop = (): void => {};
const scope = { table: 'all', deepSearch: false };

function mountHeader(
  searchProps: Pick<HeaderProps, 'onSearchCommit' | 'onResultKey'> = {},
): { host: HTMLDivElement; field: HTMLTextAreaElement } {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  const ref = createRef<HTMLTextAreaElement>();

  act(() =>
    root.render(
      (
        <Header
          searchInputRef={ref}
          onCheckUpdates={noop}
          onClearCache={noop}
          onLoadAllTables={noop}
          onOpenHelp={noop}
          onLocaleChange={noop}
          onSelectTable={noop}
          diffCount={0}
          diffTabOpen={false}
          onOpenDiff={noop}
          {...searchProps}
        />
      ) as ReactNode,
    ),
  );

  const field = host.querySelector<HTMLTextAreaElement>('textarea');
  if (!field) throw new Error('Header search textarea was not rendered');
  return { host, field };
}

function type(field: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(field, value);
  act(() => field.dispatchEvent(new Event('input', { bubbles: true })));
}

function pressKey(
  target: HTMLElement,
  key: string,
  modifiers: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {},
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  act(() => target.dispatchEvent(event));
  return event;
}

beforeEach(() => {
  useSearchHistoryStore.getState().clearAll();
  useExplorerStore.getState().setQuery('');
  useExplorerStore.getState().setTableFilter('all');
  useExplorerStore.getState().setDeepSearch(false);
  useExplorerStore.setState({ appliedSearch: null, searching: false });
});

afterEach(() => {
  for (const { host, root } of mounted.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  useSearchHistoryStore.getState().clearAll();
  useExplorerStore.getState().setQuery('');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Header search history menu', () => {
  it('lets the committed search field navigate results when history entries exist', () => {
    useSearchHistoryStore.getState().recordSearch('older search', scope, 'enter');
    const onSearchCommit = vi.fn(() => {
      useExplorerStore.setState({
        appliedSearch: { query: 'fixture', ...scope },
      });
    });
    const onResultKey = vi.fn(() => true);
    const { field } = mountHeader({ onSearchCommit, onResultKey });
    act(() => field.focus());
    type(field, 'fixture');

    pressKey(field, 'Enter');
    expect(onSearchCommit).toHaveBeenCalledOnce();
    expect(field.getAttribute('aria-expanded')).toBe('false');
    pressKey(field, 'ArrowDown');
    pressKey(field, 'Enter');

    expect(onResultKey.mock.calls).toEqual([['ArrowDown'], ['Enter']]);
    expect(onSearchCommit).toHaveBeenCalledOnce();
  });

  it('opens on empty focus with up to four saved and six recent rows', () => {
    const history = useSearchHistoryStore.getState();
    for (let index = 0; index < 6; index += 1) {
      history.saveQuery(`Saved search ${index}`, scope, 100 + index);
    }
    for (let index = 0; index < 8; index += 1) {
      history.recordSearch(`Recent search ${index}`, scope, 'enter', 200 + index);
    }

    const { host, field } = mountHeader();
    act(() => field.focus());

    const options = [...host.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options).toHaveLength(12);
    expect(host.textContent).toContain('Saved');
    expect(host.textContent).toContain('Recent');
    expect(options.some((option) => option.textContent?.includes('Search history…'))).toBe(true);
    expect(options.some((option) => option.textContent?.includes('Saved search 5'))).toBe(true);
    expect(options.some((option) => option.textContent?.includes('Saved search 0'))).toBe(false);
    expect(options.some((option) => option.textContent?.includes('Recent search 7'))).toBe(true);
    expect(options.some((option) => option.textContent?.includes('Recent search 1'))).toBe(false);
    expect(options.every((option) => option.getAttribute('aria-selected') === 'false')).toBe(true);
  });

  it('opts out of Grammarly and browser spellcheck on the textarea', () => {
    const { field } = mountHeader();

    expect(field.getAttribute('data-gramm')).toBe('false');
    expect(field.getAttribute('data-enable-grammarly')).toBe('false');
    expect(field.getAttribute('spellcheck')).toBe('false');
    expect(field.getAttribute('autocomplete')).toBe('off');
    expect(field.getAttribute('autocorrect')).toBe('off');
    expect(field.getAttribute('autocapitalize')).toBe('none');
    expect(field.getAttribute('data-gramm_editor')).toBe('false');
    expect(field.getAttribute('data-lt-active')).toBe('false');
  });

  it('toggles the current query saved state from the star button', () => {
    const { host, field } = mountHeader();
    type(field, 'Sunshot search');

    const saveButton = host.querySelector<HTMLButtonElement>('button[aria-label="Save search"]');
    expect(saveButton?.getAttribute('aria-pressed')).toBe('false');
    act(() => saveButton?.click());
    expect(
      host.querySelector<HTMLButtonElement>('button[aria-label="Saved search — click to unsave"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(useSearchHistoryStore.getState().entries[0]?.saved).toBe(true);
  });

  it('moves focus into visible History and restores desktop search without suggestions', () => {
    const { host, field } = mountHeader();
    act(() => field.focus());
    const historyOption = [...host.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent?.includes('Search history…'));
    expect(historyOption).toBeDefined();
    act(() => historyOption?.click());

    const close = document.querySelector<HTMLButtonElement>('[aria-label="Close search history"]');
    expect(close).toBe(document.activeElement);
    if (!close) throw new Error('Search history did not open');
    pressKey(close, 'Escape');

    expect(document.activeElement).toBe(field);
    expect(field.getAttribute('aria-expanded')).toBe('false');
    expect(close.isConnected).toBe(false);
  });

  it('keeps mobile History and suggestions exclusive, and lets only a result take an outside press', () => {
    vi.stubGlobal('matchMedia', (media: string) => ({
      matches: media === '(max-width: 700px)',
      addEventListener: noop,
      removeEventListener: noop,
    }));
    const { host, field } = mountHeader();
    act(() => field.focus());
    const historyOption = [...host.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((option) => option.textContent?.includes('Search history…'));
    act(() => historyOption?.click());
    expect(document.querySelector('[aria-label="Search history"]')).not.toBeNull();
    expect(field.getAttribute('aria-expanded')).toBe('false');
    act(() => field.focus());
    expect(document.querySelector('[aria-label="Search history"]')).toBeNull();
    expect(field.getAttribute('aria-expanded')).toBe('true');

    type(field, 'Accuracy');
    const done = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Done');
    expect(done).toBeDefined();
    act(() => done?.click());
    expect(document.activeElement).not.toBe(field);
    expect(field.value).toBe('Accuracy');

    const activate = vi.fn();
    const outside = document.createElement('button');
    outside.addEventListener('click', activate);
    document.body.append(outside);
    act(() => field.focus());
    const press = (pointerType = 'mouse') => outside.dispatchEvent(Object.assign(
      new MouseEvent('pointerdown', { bubbles: true, cancelable: true }),
      { pointerId: 1, pointerType },
    ));
    const move = (type: string, x: number, y: number) => window.dispatchEvent(Object.assign(
      new MouseEvent(type, { clientX: x, clientY: y }),
      { pointerId: 1 },
    ));
    act(() => { press(); outside.click(); });
    expect(activate).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(field);
    act(() => { press(); outside.click(); });
    expect(activate).toHaveBeenCalledOnce();

    outside.id = 'results-option-0';
    act(() => field.focus());
    act(() => { press(); });
    expect(document.activeElement).toBe(field);
    act(() => outside.click());
    expect(activate).toHaveBeenCalledTimes(2);
    expect(document.activeElement).not.toBe(field);

    act(() => field.focus());
    // Android's Back swipe closes the suggestions itself.
    act(() => { press('touch'); move('pointermove', 40, 2); move('pointercancel', 0, 0); });
    expect(document.activeElement).toBe(field);
    // Nothing is left of that press when the next one lands in the field.
    act(() => { field.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); field.click(); });
    expect(document.activeElement).toBe(field);
    act(() => { press('touch'); move('pointermove', 2, -40); move('pointercancel', 0, 0); });
    expect(document.activeElement).not.toBe(field);
    outside.remove();
  });

  it('does not run a highlighted history row on Tab, but Enter runs it and restores scope', () => {
    const entryScope = { table: 'InventoryItem', deepSearch: true };
    useSearchHistoryStore.getState().recordSearch('Stasis sword', entryScope, 'menu', 1);
    const { host, field } = mountHeader();
    act(() => field.focus());
    pressKey(field, 'ArrowDown');

    const tab = pressKey(field, 'Tab');
    expect(tab.defaultPrevented).toBe(false);
    expect(useExplorerStore.getState().query).toBe('');

    pressKey(field, 'Enter');
    expect(useExplorerStore.getState().query).toBe('Stasis sword');
    expect(useExplorerStore.getState().filters.table).toBe('InventoryItem');
    expect(useExplorerStore.getState().deepSearch).toBe(true);
    expect(useSearchHistoryStore.getState().entries[0]?.lastSource).toBe('menu');
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });

  it('records only on Enter, blur, and the 2.5 second idle boundary', () => {
    vi.useFakeTimers();
    const searchStore = useSearchHistoryStore.getState();
    const record = vi.spyOn(searchStore, 'recordSearch');
    const { field } = mountHeader();

    act(() => field.focus());
    type(field, 'Dreambane Helm');
    expect(record).not.toHaveBeenCalled();
    pressKey(field, 'Enter');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[2]).toBe('enter');

    record.mockClear();
    type(field, 'Gjallarhorn');
    act(() => vi.advanceTimersByTime(2499));
    expect(record).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[2]).toBe('idle');

    record.mockClear();
    type(field, 'Thorn exotic');
    act(() => field.blur());
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[2]).toBe('blur');
  });
});
