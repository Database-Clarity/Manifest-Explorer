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
