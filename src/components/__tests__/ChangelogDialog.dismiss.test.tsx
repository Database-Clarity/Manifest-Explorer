/** @vitest-environment jsdom */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChangelogDialog,
  computeDismissVector,
} from '../ChangelogDialog';
import { StatusBar } from '../StatusBar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const originalMatchMedia = window.matchMedia;
const roots: Root[] = [];

function mockReducedMotion(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) =>
      ({
        matches: query === '(prefers-reduced-motion: reduce)' && matches,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function mountDialog(onClose: () => void): {
  host: HTMLDivElement;
  dialog: HTMLDivElement;
  target: HTMLButtonElement;
} {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(
      (
        <>
          <StatusBar
            onCheckUpdates={() => {}}
            onOpenHelp={() => {}}
            appUpdateAvailable={false}
            onReloadApp={() => {}}
            onOpenChangelog={() => {}}
          />
          <ChangelogDialog
            open
            onClose={onClose}
            entries={[]}
            expandedVersions={[]}
            unseenVersions={[]}
          />
        </>
      ) as ReactNode,
    ),
  );

  const dialog = document.querySelector<HTMLDivElement>('[role="dialog"]');
  const target = host.querySelector<HTMLButtonElement>(
    '[data-changelog-target="true"]',
  );
  if (!dialog || !target) {
    throw new Error('Changelog dialog or status-bar target did not render');
  }

  Object.defineProperty(dialog, 'getBoundingClientRect', {
    configurable: true,
    value: () => rect(100, 100, 600, 500),
  });
  Object.defineProperty(target, 'getBoundingClientRect', {
    configurable: true,
    value: () => rect(920, 710, 40, 20),
  });

  return { host, dialog, target };
}

function clickButton(button: HTMLButtonElement): void {
  act(() => button.click());
}

function finishTargetDismissal(dialog: HTMLDivElement): void {
  act(() => {
    vi.advanceTimersByTime(240);
  });
  act(() => {
    dialog.dispatchEvent(new Event('animationend', { bubbles: true }));
  });
  act(() => {
    vi.advanceTimersByTime(120);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  mockReducedMotion(false);
});

afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
  vi.useRealTimers();
});

describe('computeDismissVector', () => {
  it('computes positive and negative travel and clamps the scale', () => {
    expect(
      computeDismissVector(rect(100, 200, 600, 400), rect(700, 800, 48, 24)),
    ).toEqual({ dx: 324, dy: 412, scale: 0.08 });

    expect(
      computeDismissVector(rect(100, 200, 600, 400), rect(0, 0, 20, 30)),
    ).toEqual({ dx: -390, dy: -385, scale: 0.06 });

    expect(
      computeDismissVector(rect(0, 0, 200, 100), rect(100, 100, 1000, 20)).scale,
    ).toBe(0.16);
  });
});

describe('ChangelogDialog dismiss animation', () => {
  it.each([
    ['Got it', (_root: Root, dialog: HTMLDivElement) => {
      const button = Array.from(dialog.querySelectorAll('button')).find(
        (candidate) => candidate.textContent?.trim() === 'Got it',
      );
      if (!button) throw new Error('Got it button did not render');
      clickButton(button);
    }],
    ['Close button', (_root: Root, dialog: HTMLDivElement) => {
      const button = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Close changelog"]',
      );
      if (!button) throw new Error('Close button did not render');
      clickButton(button);
    }],
    ['Escape', (_root: Root) => {
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    }],
    ['backdrop click', (_root: Root, dialog: HTMLDivElement) => {
      const backdrop = dialog.parentElement;
      if (!backdrop) throw new Error('Dialog backdrop did not render');
      act(() => {
        backdrop.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });
    }],
  ])('flies to the status bar and closes once via %s', (_label, dismiss) => {
    const onClose = vi.fn();
    const { dialog, target } = mountDialog(onClose);
    const root = roots[roots.length - 1];

    dismiss(root!, dialog);

    expect(dialog.style.getPropertyValue('--dismiss-x')).toBe('540px');
    expect(dialog.style.getPropertyValue('--dismiss-y')).toBe('370px');
    expect(Number(dialog.style.getPropertyValue('--dismiss-scale'))).toBeCloseTo(
      0.0666667,
      5,
    );
    expect(dialog.className).toContain('closingToTarget');
    expect(onClose).not.toHaveBeenCalled();

    finishTargetDismissal(dialog);

    expect(target.className).toContain('changelogDocked');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores repeated close requests during the flight', () => {
    const onClose = vi.fn();
    const { dialog } = mountDialog(onClose);
    const gotIt = Array.from(dialog.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Got it',
    );
    if (!gotIt) throw new Error('Got it button did not render');

    clickButton(gotIt);
    clickButton(gotIt);
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    finishTargetDismissal(dialog);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes immediately when reduced motion is preferred', () => {
    mockReducedMotion(true);
    const onClose = vi.fn();
    const { dialog } = mountDialog(onClose);
    const button = Array.from(dialog.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Got it',
    );
    if (!button) throw new Error('Got it button did not render');

    clickButton(button);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog.className).not.toContain('closingToTarget');
    expect(dialog.style.getPropertyValue('--dismiss-x')).toBe('');
  });

  it('uses the local fade fallback when the status-bar target is hidden', () => {
    const onClose = vi.fn();
    const { dialog, target } = mountDialog(onClose);
    Object.defineProperty(target, 'getBoundingClientRect', {
      configurable: true,
      value: () => rect(0, 0, 0, 0),
    });
    const button = Array.from(dialog.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === 'Got it',
    );
    if (!button) throw new Error('Got it button did not render');

    clickButton(button);

    expect(dialog.className).toContain('closingFallback');
    expect(dialog.style.getPropertyValue('--dismiss-x')).toBe('');
    expect(dialog.style.getPropertyValue('--dismiss-y')).toBe('');
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(220);
      vi.runOnlyPendingTimers();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(target.className).not.toContain('changelogDocked');
  });
});
