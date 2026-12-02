/** @vitest-environment jsdom */
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ChangelogDialog,
  computeDismissVector,
} from '../ChangelogDialog';
import { Header } from '../Header';
import { StatusBar } from '../StatusBar';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
const roots: Root[] = [];
const noop = (): void => {};

function mockMedia(reducedMotion = false): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches:
      query === '(max-width: 700px)' ||
      (query === '(prefers-reduced-motion: reduce)' && reducedMotion),
    media: query,
    addEventListener: noop,
    removeEventListener: noop,
  }));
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

function mockRect(element: HTMLElement, bounds: DOMRect): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(bounds);
}

function mountDialog(onClose: () => void): {
  dialog: HTMLDivElement;
  statusbar: HTMLButtonElement;
  brand: HTMLButtonElement;
} {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(
      <>
        <Header
          searchInputRef={createRef<HTMLTextAreaElement>()}
          onCheckUpdates={noop}
          onClearCache={noop}
          onLoadAllTables={noop}
          onOpenHelp={noop}
          onOpenChangelog={noop}
          onLocaleChange={noop}
          onSelectTable={noop}
          diffCount={0}
          diffTabOpen={false}
          onOpenDiff={noop}
        />
        <StatusBar
          onCheckUpdates={noop}
          onOpenHelp={noop}
          appUpdateAvailable={false}
          onReloadApp={noop}
          onOpenChangelog={noop}
        />
        <ChangelogDialog
          open
          onClose={onClose}
          entries={[]}
          expandedVersions={[]}
          unseenVersions={[]}
        />
      </>,
    ),
  );

  const dialog = document.querySelector<HTMLDivElement>('[role="dialog"]');
  const statusbar = host.querySelector<HTMLButtonElement>('[data-changelog-target="statusbar"]');
  const brand = host.querySelector<HTMLButtonElement>('[data-changelog-target="brand"]');
  if (!dialog || !statusbar || !brand) {
    throw new Error('Changelog dialog or its targets did not render');
  }

  mockRect(dialog, rect(100, 100, 600, 500));
  mockRect(statusbar, rect(920, 710, 40, 20));
  mockRect(brand, rect(12, 4, 56, 44));

  return { dialog, statusbar, brand };
}

function clickButton(button: HTMLButtonElement): void {
  act(() => button.click());
}

function clickGotIt(dialog: HTMLDivElement): void {
  const button = Array.from(dialog.querySelectorAll('button')).find(
    (candidate) => candidate.textContent?.trim() === 'Got it',
  );
  if (!button) throw new Error('Got it button did not render');
  clickButton(button);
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
  mockMedia();
});

afterEach(() => {
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  if (originalHitTest) {
    Object.defineProperty(document, 'elementsFromPoint', originalHitTest);
  } else {
    Reflect.deleteProperty(document, 'elementsFromPoint');
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    ['Got it', clickGotIt],
    ['Close button', (dialog: HTMLDivElement) => {
      const button = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Close changelog"]',
      );
      if (!button) throw new Error('Close button did not render');
      clickButton(button);
    }],
    ['Escape', () => {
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
    ['backdrop click', (dialog: HTMLDivElement) => {
      const backdrop = dialog.parentElement;
      if (!backdrop) throw new Error('Dialog backdrop did not render');
      act(() => {
        backdrop.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      });
    }],
  ])('prefers the visible status bar over the brand and closes once via %s', (_label, dismiss) => {
    const onClose = vi.fn();
    const { dialog, statusbar, brand } = mountDialog(onClose);

    dismiss(dialog);

    expect(dialog.style.getPropertyValue('--dismiss-x')).toBe('540px');
    expect(dialog.style.getPropertyValue('--dismiss-y')).toBe('370px');
    expect(Number(dialog.style.getPropertyValue('--dismiss-scale'))).toBeCloseTo(
      0.0666667,
      5,
    );
    expect(dialog.className).toContain('closingToTarget');
    expect(onClose).not.toHaveBeenCalled();

    finishTargetDismissal(dialog);

    expect(statusbar.className).toContain('changelogDocked');
    expect(brand.className).not.toContain('changelogDocked');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ignores repeated close requests during the flight', () => {
    const onClose = vi.fn();
    const { dialog } = mountDialog(onClose);

    clickGotIt(dialog);
    clickGotIt(dialog);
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
    mockMedia(true);
    const onClose = vi.fn();
    const { dialog, statusbar, brand } = mountDialog(onClose);

    clickGotIt(dialog);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog.className).not.toContain('closingToTarget');
    expect(dialog.style.getPropertyValue('--dismiss-x')).toBe('');
    expect(statusbar.className).not.toContain('changelogDocked');
    expect(brand.className).not.toContain('changelogDocked');
  });

  it('flies up and left to the brand and pulses only that button when the status bar is hidden', () => {
    const onClose = vi.fn();
    const { dialog, statusbar, brand } = mountDialog(onClose);
    mockRect(dialog, rect(0, 0, 390, 844));
    mockRect(statusbar, rect(0, 0, 0, 0));

    clickGotIt(dialog);

    expect(dialog.className).toContain('closingToTarget');
    expect(dialog.style.getPropertyValue('--dismiss-x')).toBe('-155px');
    expect(dialog.style.getPropertyValue('--dismiss-y')).toBe('-396px');
    expect(Number(dialog.style.getPropertyValue('--dismiss-scale'))).toBeCloseTo(56 / 390);
    const midY = parseFloat(dialog.style.getPropertyValue('--dismiss-mid-y'));
    const midScale = Number(dialog.style.getPropertyValue('--dismiss-mid-scale'));
    expect(midY + 844 * (1 - midScale) / 2).toBeCloseTo(0);
    expect(brand.className).not.toContain('changelogDocked');

    finishTargetDismissal(dialog);

    expect(brand.className).toContain('changelogDocked');
    expect(statusbar.className).not.toContain('changelogDocked');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    ['hidden', (brand: HTMLElement) => {
      brand.style.visibility = 'hidden';
    }],
    ['offscreen', (brand: HTMLElement) => mockRect(brand, rect(-100, 4, 56, 44))],
    ['covered', (brand: HTMLElement, dialog: HTMLElement) => {
      const inspector = document.createElement('div');
      document.body.append(inspector);
      Object.defineProperty(document, 'elementsFromPoint', {
        configurable: true,
        value: () => [dialog, dialog.parentElement, inspector, brand],
      });
    }],
  ])('uses the local fallback when the status bar is hidden and the brand is %s', (_label, hideBrand) => {
    const onClose = vi.fn();
    const { dialog, statusbar, brand } = mountDialog(onClose);
    mockRect(statusbar, rect(0, 0, 0, 0));
    hideBrand(brand, dialog);

    clickGotIt(dialog);

    expect(dialog.className).toContain('closingFallback');
    expect(dialog.style.getPropertyValue('--dismiss-x')).toBe('');
    expect(dialog.style.getPropertyValue('--dismiss-y')).toBe('');
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(220);
      vi.runOnlyPendingTimers();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(statusbar.className).not.toContain('changelogDocked');
    expect(brand.className).not.toContain('changelogDocked');
  });
});
