import { useEffect, useRef } from 'react';
import { readSession, writeSession } from './sessionJson';

/**
 * Browser history as numbered steps. Every view is one step, and on touch
 * layouts so is every open overlay, so Back undoes the last change on screen.
 */
export interface StepState {
  /** Position of this entry, to tell Back from Forward and to travel to it. */
  step?: number;
  /** Open overlays this entry stands for. The view below them is `step - overlays`. */
  overlays?: number;
}

/**
 * `moved`: the user went to another view, which has to be restored from
 * `history.state`. `settled`: the view is unchanged or the app itself
 * travelled here, so the entry has to be rewritten from the app's state.
 */
export type StepEvent = 'moved' | 'settled';

interface Overlay {
  close: () => void;
}

/** Catches Back before the page does. Missing from TypeScript's DOM types. */
interface CloseWatcher {
  onclose: (() => void) | null;
  destroy: () => void;
}

const BACK_CLOSES_OVERLAYS_QUERY = '(max-width: 900px), (pointer: coarse)';
const SAVED_ENTRIES_KEY = 'clarity-manifest-explorer:steps';
/** `history.go` reports nothing when there is no such entry, so stop waiting. */
const TRAVEL_TIMEOUT_MS = 1000;

let overlays: Overlay[] = [];
let last: Required<StepState> = { step: 0, overlays: 0 };
/** Where the last Back or Forward started, to know which way it went. */
let origin = 0;
/** The browser's entries by step, as far as this browser tab has seen them. */
const entries = new Map<number, StepState>();
/** Views that changed under an overlay. Their entries can't be rewritten before they are current again. */
const revised = new Map<number, { state: StepState; url: string }>();
/** The last entry, and the last one below that turned out to be missing. */
let top = 0;
let missing = 0;
/** Without a record of the entries ahead, there may still be some. */
let isAheadUnknown = true;
let travel: { arrival: StepEvent; timer: number } | null = null;
/** A trip that timed out, in case it is only slow. */
let late: { step: number; arrival: StepEvent } | null = null;
let waiting: Array<() => void> = [];
let reconcileTimer: number | null = null;
let watcher: CloseWatcher | null = null;
const listeners = new Set<(event: StepEvent) => void>();

export function readStep<T extends StepState = StepState>(): T | null {
  const state: unknown = window.history.state;
  return typeof state === 'object' && state !== null ? (state as T) : null;
}

/** A new entry drops every entry that was ahead of it. */
function remember(isNew = false): void {
  const state = readStep();
  last = { step: state?.step ?? last.step, overlays: state?.overlays ?? 0 };
  if (state?.step === undefined) return;
  top = isNew ? state.step : Math.max(top, state.step);
  if (isNew) isAheadUnknown = false;
  missing = Math.min(missing, state.step - 1);
  for (const step of entries.keys()) {
    if ((isNew && step >= state.step) || !hasStep(step)) entries.delete(step);
  }
  for (const step of revised.keys()) if (!entries.has(step)) revised.delete(step);
  entries.set(state.step, state);
  writeSession(SAVED_ENTRIES_KEY, { top, missing, entries: [...entries], revised: [...revised] });
}

/** Another page may have taken the place of the entries ahead. */
function forgetAhead(): void {
  top = last.step;
  isAheadUnknown = true;
  for (const step of entries.keys()) if (step > top) entries.delete(step);
}

/** Take over what the page knew before a reload, or before the user left it and came back. */
function recall(): void {
  const saved = readSession<{
    top: number;
    missing: number;
    entries: Array<[number, StepState]>;
    revised: Array<[number, { state: StepState; url: string }]>;
  }>(SAVED_ENTRIES_KEY);
  const current = readStep();
  const known = saved?.entries.find(([step]) => step === current?.step)?.[1];
  if (!saved || !known || JSON.stringify(known) !== JSON.stringify(current)) return;
  ({ top, missing } = saved);
  for (const [step, state] of saved.entries) entries.set(step, state);
  for (const [step, view] of saved.revised) revised.set(step, view);
  last = { step: known.step ?? 0, overlays: known.overlays ?? 0 };
  isAheadUnknown = false;
  const [visit] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  if (visit?.type !== 'reload') forgetAhead();
}

/** Browsers keep about 50 entries and drop the oldest ones. */
export function hasStep(step: number): boolean {
  return step > missing && top - step < window.history.length;
}

/** What another step shows, or undefined if this tab has not seen it. */
export function stepAt<T extends StepState = StepState>(step: number): T | undefined {
  return (revised.get(step)?.state ?? entries.get(step)) as T | undefined;
}

/** The step where the last Back or Forward started. */
export function previousStep(): number {
  return origin;
}

/** The next step on that side which stands for a view and not for an overlay. */
export function nearestView(step: number, direction: -1 | 1): number {
  let next = step + direction;
  while (entries.get(next)?.overlays) next += direction;
  return next;
}

export function replaceStep(state: object, url?: string | URL): void {
  const current = readStep();
  const next: StepState = { ...state, step: current?.step ?? last.step + 1 };
  delete next.overlays;
  if (current?.overlays) next.overlays = current.overlays;
  window.history.replaceState(next, '', url);
  const { overlays: above, ...view } = next;
  if (above && view.step) {
    view.step -= above;
    revised.set(view.step, { state: view, url: window.location.href });
  }
  // Without a number, a link or a hand-edited hash has just added this entry.
  remember(current?.step === undefined);
}

export function pushStep(state: object, url?: string | URL): void {
  const current = readStep();
  const step = current?.step ?? last.step;
  // The overlay's own entry becomes the place it led to, so Back returns to the view below.
  const isFromOverlay = (current?.overlays ?? 0) > 0;
  const next: StepState = { ...state, step: isFromOverlay ? step : step + 1 };
  delete next.overlays;
  if (isFromOverlay) window.history.replaceState(next, '', url);
  else window.history.pushState(next, '', url);
  late = null;
  remember(!isFromOverlay);
  reconcileSoon();
}

export function isTravelling(): boolean {
  return travel !== null;
}

/** Go to another entry and report `arrival` once it is current. */
export function travelBy(delta: number, arrival: StepEvent = 'settled'): void {
  if (delta === 0 || travel) return;
  travel = {
    arrival,
    timer: window.setTimeout(() => {
      late = { step: last.step + delta, arrival };
      if (delta < 0) missing = Math.max(missing, last.step + delta);
      else {
        top = last.step;
        isAheadUnknown = false;
      }
      for (const step of entries.keys()) if (!hasStep(step) || step > top) entries.delete(step);
      arrive(arrival);
    }, TRAVEL_TIMEOUT_MS),
  };
  window.history.go(delta);
}

/** Run now, or as soon as a `travelBy` in progress has arrived. */
export function whenSettled(run: () => void): void {
  if (travel) waiting.push(run);
  else run();
}

/**
 * For a step whose view is gone, such as a closed tab: go on in the same
 * direction to one that still shows something. False if none is left below.
 */
export function passOver(isGone: (state: StepState) => boolean): boolean {
  const isDead = (step: number): boolean => {
    const state = stepAt(step);
    return state !== undefined && isGone(state);
  };
  const direction = last.step > origin ? 1 : -1;
  let next = nearestView(last.step, direction);
  while (isDead(next)) next = nearestView(next, direction);
  if (direction === 1) {
    if (entries.has(next) || isAheadUnknown) travelBy(next - last.step, 'moved');
    else travelBy(origin - last.step, 'moved');
    return true;
  }
  // Step 1 is the first one in the app.
  if (next < 1 || !hasStep(next)) return false;
  travelBy(next - last.step, 'moved');
  return true;
}

export function onStep(listener: (event: StepEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function arrive(event: StepEvent): void {
  if (travel) window.clearTimeout(travel.timer);
  travel = null;
  remember();
  for (const listener of [...listeners]) listener(event);
  const runs = waiting;
  waiting = [];
  for (const run of runs) whenSettled(run);
  reconcileSoon();
}

/** Bring the entry that has just become current up to date. */
function applyRevision(): void {
  const step = readStep()?.step ?? 0;
  const view = revised.get(step);
  if (!view) return;
  revised.delete(step);
  window.history.replaceState(view.state, '', view.url);
}

function onPopState(): void {
  applyRevision();
  const lateArrival = late?.step === readStep()?.step ? late?.arrival : undefined;
  const arrival = travel?.arrival ?? lateArrival;
  late = null;
  if (arrival) {
    arrive(arrival);
    return;
  }
  const from = last;
  const state = readStep();
  // A link or a hand-edited hash made this entry. Its listener gives it a number.
  if (state?.step === undefined) {
    closeOverlays(0);
    for (const listener of [...listeners]) listener('moved');
    return;
  }
  remember();
  origin = from.step;
  if (last.overlays > 0 && last.step > from.step) {
    // Forward can't reopen an overlay, so go on to the view behind it or stay.
    const next = nearestView(last.step, 1);
    if (entries.has(next)) {
      closeOverlays(0);
      travelBy(next - last.step, 'moved');
    } else {
      travelBy(from.step - last.step);
    }
    return;
  }
  const isSameView = last.step - last.overlays === from.step - from.overlays;
  closeOverlays(isSameView ? last.overlays : 0);
  if (isSameView) arrive('settled');
  // Left over from an overlay that led somewhere else: pass through to the view below.
  else if (last.overlays > 0) travelBy(-last.overlays, 'moved');
  else arrive('moved');
}

function doesBackCloseOverlays(): boolean {
  return window.matchMedia?.(BACK_CLOSES_OVERLAYS_QUERY)?.matches ?? false;
}

function closeOverlays(keep: number): void {
  if (!doesBackCloseOverlays()) return;
  const closing = overlays.splice(keep);
  for (const overlay of closing.reverse()) overlay.close();
}

/** Waits a tick, so an overlay that replaces another one takes over its entry. */
function reconcileSoon(): void {
  if (reconcileTimer !== null) return;
  reconcileTimer = window.setTimeout(() => {
    reconcileTimer = null;
    reconcile();
  }, 0);
}

/** An overlay that opened by itself has no step yet, but Chrome on Android lets it catch one Back. */
function watchForBack(): void {
  const { CloseWatcher } = window as { CloseWatcher?: new () => CloseWatcher };
  if (watcher || !CloseWatcher) return;
  watcher = new CloseWatcher();
  watcher.onclose = () => {
    watcher = null;
    overlays.at(-1)?.close();
  };
}

function reconcile(): void {
  if (travel) return;
  const current = readStep();
  const present = current?.overlays ?? 0;
  const wanted = doesBackCloseOverlays() ? overlays.length : 0;
  const isTouched = navigator.userActivation?.hasBeenActive ?? true;
  if (isTouched || wanted === 0) {
    watcher?.destroy();
    watcher = null;
  }
  if (wanted < present) {
    if (hasStep(last.step + wanted - present)) {
      travelBy(wanted - present);
    } else {
      // That trip timed out and may only be late. Another one would go a step too far.
      window.history.replaceState({ ...current, overlays: wanted || undefined }, '');
      remember();
    }
  }
  if (wanted <= present) return;
  // Browsers skip entries added before the first touch, together with the one below.
  if (!isTouched) {
    watchForBack();
    window.addEventListener('pointerup', reconcileSoon, { once: true });
    window.addEventListener('keydown', reconcileSoon, { once: true });
    return;
  }
  let step = current?.step ?? last.step;
  for (let count = present + 1; count <= wanted; count += 1) {
    step += 1;
    window.history.pushState({ ...current, step, overlays: count }, '');
    remember(true);
  }
}

/** On touch layouts, let Back close this overlay instead of leaving the view. */
export function useBackDismiss(isOpen: boolean, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!isOpen) return;
    const overlay: Overlay = { close: () => onCloseRef.current() };
    overlays.push(overlay);
    reconcileSoon();
    return () => {
      overlays = overlays.filter((open) => open !== overlay);
      reconcileSoon();
    };
  }, [isOpen]);
}

if (typeof window !== 'undefined') {
  recall();
  applyRevision();
  remember();
  origin = last.step;
  // A reload closes the overlays but keeps their entries.
  if (last.overlays > 0) reconcileSoon();
  window.addEventListener('popstate', onPopState);
  window.addEventListener('pageshow', ({ persisted }) => {
    if (persisted) forgetAhead();
  });
  window.matchMedia?.(BACK_CLOSES_OVERLAYS_QUERY)?.addEventListener?.('change', reconcileSoon);
}
