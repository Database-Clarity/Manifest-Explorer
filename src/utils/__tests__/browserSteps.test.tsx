// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hasStep,
  onStep,
  pushStep,
  readStep,
  replaceStep,
  travelBy,
  useBackDismiss,
  type StepEvent,
  type StepState,
} from '../browserSteps';
import { stepsSettled } from './stepsSettled';

const layoutChange = vi.hoisted(() => {
  const change = { run: (): void => {} };
  // The module subscribes once, when it loads.
  window.matchMedia = (() => ({
    matches: true,
    addEventListener: (_: string, listener: () => void) => { change.run = listener; },
  })) as unknown as typeof window.matchMedia;
  return change;
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let events: StepEvent[];
let stop: () => void;
let closed: string[];

function Overlay({ name, isOpen }: { name: string; isOpen: boolean }): null {
  useBackDismiss(isOpen, () => closed.push(name));
  return null;
}

async function settle(): Promise<void> {
  await act(stepsSettled);
}
async function show(...open: string[]): Promise<void> {
  act(() => root.render(['menu', 'list'].map((name) => (
    <Overlay key={name} name={name} isOpen={open.includes(name)} />
  ))));
  await settle();
}
async function go(delta: number): Promise<void> {
  window.history.go(delta);
  await settle();
}

beforeEach(async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  root = createRoot(document.createElement('div'));
  closed = [];
  events = [];
  pushStep({ page: 'a' });
  stop = onStep((event) => events.push(event));
});

afterEach(async () => {
  stop();
  act(() => root.unmount());
  await settle();
  vi.unstubAllGlobals();
});

describe('useBackDismiss', () => {
  it('closes only the top overlay with Back', async () => {
    await show('menu');
    await show('menu', 'list');
    await go(-1);
    expect(closed).toEqual(['list']);
    await show('menu');
    await go(-1);
    expect(closed).toEqual(['list', 'menu']);
    expect(readStep()).toMatchObject({ page: 'a' });
    expect(events).not.toContain('moved');
  });

  it('takes its step back when the overlay closes on its own', async () => {
    const { step } = readStep()!;
    await show('menu');
    expect(readStep()).toMatchObject({ page: 'a', step: step! + 1, overlays: 1 });
    await show();
    expect(readStep()).toMatchObject({ page: 'a', step });
    expect(closed).toEqual([]);
  });

  it('hands its step to an overlay that replaces it', async () => {
    await show('menu');
    const { step } = readStep()!;
    await show('list');
    expect(readStep()).toMatchObject({ step, overlays: 1 });
    await go(-1);
    expect(closed).toEqual(['list']);
  });

  it('returns below the overlay after it led to another view', async () => {
    const { step } = readStep()!;
    await show('menu');
    pushStep({ page: 'b' });
    await show();
    expect(readStep()).toEqual({ page: 'b', step: step! + 1 });
    await go(-1);
    expect(readStep()).toMatchObject({ page: 'a', step });
    expect(events).toContain('moved');
  });

  it('returns to the view as it was left under an overlay', async () => {
    const { step } = readStep()!;
    await show('menu');
    replaceStep({ page: 'a', search: 'typed' }, '#typed');
    pushStep({ page: 'b' }, '#b');
    await show();
    await go(-1);
    expect(readStep()).toEqual({ page: 'a', search: 'typed', step });
    expect(window.location.hash).toBe('#typed');
  });

  it('passes through a step left over from nested overlays', async () => {
    const { step } = readStep()!;
    await show('menu', 'list');
    pushStep({ page: 'b' });
    await show();
    await go(-1);
    expect(readStep()).toMatchObject({ page: 'a', step });
  });

  it('keeps an overlay closable after a view changed under it', async () => {
    await show('menu');
    pushStep({ page: 'b' });
    await settle();
    await go(-1);
    expect(closed).toEqual(['menu']);
    expect(readStep()).toMatchObject({ page: 'b' });
  });

  it('keeps the overlay step while the URL is rewritten', async () => {
    await show('menu');
    replaceStep({ page: 'a', filter: 'x' });
    expect(readStep()).toMatchObject({ filter: 'x', overlays: 1 });
    await go(-1);
    expect(closed).toEqual(['menu']);
    expect(events).toContain('settled');
  });

  it('gives up on a step the browser no longer has', async () => {
    const { step } = readStep()!;
    vi.useFakeTimers();
    vi.spyOn(window.history, 'go').mockImplementation(() => {});
    travelBy(-1);
    vi.advanceTimersByTime(1100);
    vi.restoreAllMocks();
    vi.useRealTimers();
    expect(events).toEqual(['settled']);
    expect([hasStep(step! - 1), hasStep(step!)]).toEqual([false, true]);
  });

  describe('when the browser takes longer than the timeout', () => {
    const pass = (time: number): Promise<void> =>
      act(() => new Promise<void>((resolve) => setTimeout(resolve, time)));
    const slowDown = (): ReturnType<typeof vi.spyOn> => {
      const go = window.history.go.bind(window.history);
      return vi.spyOn(window.history, 'go').mockImplementation((delta) => {
        window.setTimeout(() => go(delta), 1200);
      });
    };
    const open = (...names: string[]): void => act(() => root.render(['menu', 'list'].map((name) => (
      <Overlay key={name} name={name} isOpen={names.includes(name)} />
    ))));
    afterEach(() => vi.restoreAllMocks());

    it('closes only the overlay', async () => {
      const { step } = readStep()!;
      await show('menu');
      const slow = slowDown();
      open();
      await pass(1400);
      expect(slow).toHaveBeenCalledOnce();
      expect(readStep()).toMatchObject({ page: 'a', step });
      expect(readStep()!.overlays).toBeUndefined();
    });

    it('keeps the overlay below open', async () => {
      const { step } = readStep()!;
      await show('menu', 'list');
      const slow = slowDown();
      open('menu');
      await pass(1400);
      expect(slow).toHaveBeenCalledOnce();
      expect(readStep()).toMatchObject({ step: step! + 1, overlays: 1 });
      expect(closed).toEqual([]);
    });

    it('keeps an overlay that opened in the meantime', async () => {
      const { step } = readStep()!;
      await show('menu');
      slowDown();
      open();
      await pass(250);
      open('list');
      await pass(1200);
      expect(readStep()).toMatchObject({ step: step! + 1, overlays: 1 });
      expect(closed).toEqual([]);
    });
  });

  it('adds no step before the first touch', async () => {
    const activation = { hasBeenActive: false };
    vi.stubGlobal('navigator', { userActivation: activation });
    const { step } = readStep()!;
    await show('menu');
    expect(readStep()!.step).toBe(step);
    activation.hasBeenActive = true;
    window.dispatchEvent(new Event('pointerup'));
    await settle();
    expect(readStep()).toMatchObject({ step: step! + 1, overlays: 1 });
  });

  it('lets Back close an overlay before the first touch', async () => {
    const activation = { hasBeenActive: false };
    const watchers: Array<{ onclose: () => void; destroy: () => void }> = [];
    vi.stubGlobal('navigator', { userActivation: activation });
    vi.stubGlobal('CloseWatcher', class {
      onclose = (): void => {};
      destroy = vi.fn();
      constructor() { watchers.push(this); }
    });
    await show('menu');
    watchers[0]!.onclose();
    expect(closed).toEqual(['menu']);
    await show();
    await show('list');
    expect(watchers).toHaveLength(2);
    activation.hasBeenActive = true;
    window.dispatchEvent(new Event('pointerup'));
    await settle();
    expect(watchers[1]!.destroy).toHaveBeenCalledOnce();
  });

  it('follows an open overlay across a change of layout', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    await show('menu');
    const { step } = readStep()!;
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    layoutChange.run();
    await settle();
    expect(readStep()).toMatchObject({ step: step! + 1, overlays: 1 });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    layoutChange.run();
    await settle();
    expect(readStep()!.step).toBe(step);
    expect(closed).toEqual([]);
  });

  it('goes forward past an overlay that is gone', async () => {
    const { step } = readStep()!;
    await show('menu', 'list');
    pushStep({ page: 'b' });
    await show();
    await go(-1);
    await go(1);
    expect(readStep()).toMatchObject({ page: 'b', step: step! + 2 });
    await go(-1);
    expect(readStep()).toMatchObject({ page: 'a', step });
  });

  it('adds no step on a desktop layout', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const { step } = readStep()!;
    await show('menu');
    expect(readStep()!.step).toBe(step);
  });
});

describe('after the page was loaded again', () => {
  const load = async (type: string): Promise<typeof import('../browserSteps')> => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type }] as unknown as PerformanceEntryList);
    vi.resetModules();
    return import('../browserSteps');
  };
  const walk = async (): Promise<number> => {
    pushStep({ page: 'b' });
    pushStep({ page: 'c' });
    await go(-1);
    // The modules other tests loaded listen as well. This one has to save last.
    replaceStep(readStep()!);
    return readStep()!.step!;
  };
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('knows the steps on both sides after a reload', async () => {
    const step = await walk();
    const { stepAt } = await load('reload');
    expect([stepAt(step - 1), stepAt(step + 1)]).toMatchObject([{ page: 'a' }, { page: 'c' }]);
  });

  it('knows what changed under an overlay after a reload', async () => {
    await show('menu');
    const { step } = readStep()!;
    replaceStep({ page: 'a', search: 'typed' });
    pushStep({ page: 'b' });
    await show();
    const { stepAt } = await load('reload');
    expect(stepAt(step! - 1)).toMatchObject({ page: 'a', search: 'typed' });
  });

  it('forgets the steps ahead after a visit to another site', async () => {
    const step = await walk();
    const { stepAt } = await load('back_forward');
    expect(stepAt(step - 1)).toMatchObject({ page: 'a' });
    expect(stepAt(step + 1)).toBeUndefined();
  });

  it('tries a step ahead it has no record of, and returns if there is none', async () => {
    const step = await walk();
    sessionStorage.clear();
    const later = await load('back_forward');
    const isGone = (state: StepState & { page?: string }): boolean => state.page !== 'a';
    const stopLater = later.onStep((event) => {
      if (event === 'moved' && isGone(readStep()!)) later.passOver(isGone);
    });
    await go(-1);
    window.history.go(1);
    // One step is tried, does not exist, and is given up after the timeout.
    await vi.waitFor(() => expect(readStep()!.step).toBe(step - 1), { timeout: 4000, interval: 100 });
    stopLater();
  });

  it('ignores what an earlier visit saved for the same step numbers', async () => {
    const step = await walk();
    window.history.replaceState({ page: 'other', step }, '');
    const { stepAt } = await load('reload');
    expect(stepAt(step - 1)).toBeUndefined();
  });
});
