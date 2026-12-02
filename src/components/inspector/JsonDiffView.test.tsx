/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { JsonDiffView } from './JsonDiffView';

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => vi.unstubAllGlobals());

it('navigates distant hunks and finds a phrase inside a collapsed gap', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const before = Object.fromEntries(Array.from({ length: 460 }, (_, index) => [
    `field${index}`, index === 210 ? 'Hidden phrase' : index,
  ]));
  const after = { ...before, field5: 'Changed early', field455: 'Changed late' };
  const click = (name: string): void => {
    const button = host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
    if (!button) throw new Error(`Missing ${name} button`);
    act(() => button.click());
  };
  try {
    act(() => root.render(<JsonDiffView before={before} after={after} />));
    expect(host.textContent).not.toContain('Hidden phrase');
    click('Previous change');
    expect(host.querySelector('[class*="jumpedLine"]')?.textContent).toContain('field455');

    click('Find in diff');
    const input = host.querySelector<HTMLInputElement>('[aria-label="Find text in diff"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'hIdDen phrase');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('1 match');
    click('Next match');
    expect(host.querySelector('[data-active-match]')?.textContent).toBe('Hidden phrase');
    expect(host.querySelector('[role="status"]')?.textContent).toBe('1 / 1');
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it.each(['Find text in diff', 'Previous match', 'Next match', 'Close find', 'Find in diff'])(
  'closes Find and returns focus when Escape starts on %s',
  (label) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const inspectorEscape = vi.fn();
    const onCapture = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !(event.target as Element).closest('[data-escape-owner="true"]')) {
        inspectorEscape();
      }
    };
    const parentKeyDown = vi.fn();
    document.addEventListener('keydown', onCapture, true);
    document.addEventListener('keydown', parentKeyDown);
    try {
      act(() => root.render(<JsonDiffView before={{ a: 'before' }} after={{ a: 'after' }} />));
      const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="Find in diff"]')!;
      act(() => toggle.click());
      const input = host.querySelector<HTMLInputElement>('[aria-label="Find text in diff"]')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'after');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const origin = host.querySelector<HTMLElement>(`[aria-label="${label}"]:is(input, button)`)!;
      origin.focus();
      expect(document.activeElement).toBe(origin);

      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => origin.dispatchEvent(escape));

      expect(escape.defaultPrevented).toBe(true);
      expect(inspectorEscape).not.toHaveBeenCalled();
      expect(parentKeyDown).not.toHaveBeenCalled();
      expect(host.querySelector('[role="search"]')).toBeNull();
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(toggle.hasAttribute('data-escape-owner')).toBe(false);
      expect(document.activeElement).toBe(toggle);
    } finally {
      document.removeEventListener('keydown', onCapture, true);
      document.removeEventListener('keydown', parentKeyDown);
      act(() => root.unmount());
      host.remove();
    }
  },
);

it('copies diff text and downloads a named JSON snapshot for a removed definition', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onCopy = vi.fn();
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:snapshot');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
  let filename: string | undefined;
  const linkClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    filename = this.download;
  });
  try {
    act(() => root.render(
      <JsonDiffView
        before={{ displayName: 'Café / Test' }}
        after={null}
        onCopy={onCopy}
        downloadFilename="Café / Test-rev-3.json"
      />,
    ));
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Copy diff"]')!.click());
    expect(onCopy.mock.calls[0]?.[0]).toContain('-  "displayName": "Café / Test"');
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Download JSON snapshot"]')!.click());
    expect(filename).toBe('cafe-test-rev-3.json');
    const blob = createObjectURL.mock.calls[0]![0];
    expect(blob.type).toBe('application/json');
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(blob);
    });
    expect(JSON.parse(text)).toEqual({ displayName: 'Café / Test' });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:snapshot');
  } finally {
    linkClick.mockRestore();
    act(() => root.unmount());
    host.remove();
  }
});
