import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

export interface FilterChildCandidate<T> {
  key: string;
  path: string;
  value: T;
  isDirectMatch: boolean;
  isAncestorPath: boolean;
}

export type FilteredChildSegment<T> =
  | {
      type: 'child';
      entry: FilterChildCandidate<T>;
      isContextSibling: boolean;
    }
  | {
      type: 'omitted';
      hiddenCount: number;
      jumpPath: string;
    };

const SMALL_CONTAINER_LIMIT = 12;
const ROOT_CONTEXT_LIMIT = 6;
const CONTAINER_CONTEXT_LIMIT = 12;
const SIBLING_WINDOW = 2;

/**
 * Selects the visible children for Filter mode, preserving hidden runs as
 * jumpable gaps. Entries should already be restricted to the active diff view.
 */
export function selectFilteredChildren<T>(
  entries: readonly FilterChildCandidate<T>[],
  count: number,
  isRoot: boolean,
): FilteredChildSegment<T>[] {
  const candidates = entries.slice(0, Math.max(0, count));
  const directMatchIndexes = candidates.flatMap((entry, index) =>
    entry.isDirectMatch ? [index] : [],
  );
  const directMatchIndexSet = new Set(directMatchIndexes);

  if (directMatchIndexes.length === 0) {
    return candidates.flatMap((entry) =>
      entry.isAncestorPath
        ? [{ type: 'child' as const, entry, isContextSibling: false }]
        : [],
    );
  }

  const alwaysVisible = new Set<number>();
  const contextIndexes = new Set<number>();
  candidates.forEach((entry, index) => {
    if (entry.isDirectMatch || entry.isAncestorPath) {
      alwaysVisible.add(index);
    }
  });

  const contextLimit =
    !isRoot && count <= SMALL_CONTAINER_LIMIT
      ? Number.POSITIVE_INFINITY
      : isRoot
        ? ROOT_CONTEXT_LIMIT
        : CONTAINER_CONTEXT_LIMIT;

  if (contextLimit === Number.POSITIVE_INFINITY) {
    candidates.forEach((_, index) => {
      if (!alwaysVisible.has(index)) contextIndexes.add(index);
    });
  } else {
    const nearbyIndexes = candidates.flatMap((_, index) => {
      if (alwaysVisible.has(index)) return [];
      let distance = Number.POSITIVE_INFINITY;
      for (let offset = -SIBLING_WINDOW; offset <= SIBLING_WINDOW; offset += 1) {
        if (directMatchIndexSet.has(index + offset)) {
          distance = Math.min(distance, Math.abs(offset));
        }
      }
      return distance <= SIBLING_WINDOW ? [{ index, distance }] : [];
    });
    nearbyIndexes
      .sort((left, right) => left.distance - right.distance || left.index - right.index)
      .slice(0, contextLimit)
      .forEach(({ index }) => contextIndexes.add(index));
  }

  const visibleIndexes = new Set([...alwaysVisible, ...contextIndexes]);
  const nearestMatchPath = (index: number): string => {
    let low = 0;
    let high = directMatchIndexes.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if ((directMatchIndexes[middle] ?? Number.POSITIVE_INFINITY) < index) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    const before = directMatchIndexes[low - 1];
    const after = directMatchIndexes[low];
    const nearestIndex =
      before === undefined
        ? (after ?? 0)
        : after === undefined ||
            index - before <= after - index
          ? before
          : after;
    return candidates[nearestIndex]?.path ?? candidates[directMatchIndexes[0] ?? 0]?.path ?? '';
  };

  const segments: FilteredChildSegment<T>[] = [];
  for (let index = 0; index < candidates.length; ) {
    if (visibleIndexes.has(index)) {
      const entry = candidates[index];
      if (entry) {
        segments.push({
          type: 'child',
          entry,
          isContextSibling: contextIndexes.has(index),
        });
      }
      index += 1;
      continue;
    }

    const gapStart = index;
    while (index < candidates.length && !visibleIndexes.has(index)) index += 1;
    segments.push({
      type: 'omitted',
      hiddenCount: index - gapStart,
      jumpPath: nearestMatchPath((gapStart + index - 1) / 2),
    });
  }
  return segments;
}

export interface RowMeasurements {
  width: number;
  heights: Map<string, number>;
}

function rowIndexAt(offsets: Float64Array, position: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle + 1]! <= position) low = middle + 1;
    else high = middle;
  }
  return low;
}

function findScrollContainer(list: HTMLElement): HTMLElement {
  for (let parent = list.parentElement; parent; parent = parent.parentElement) {
    if (/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return document.documentElement;
}

function viewportTop(scroller: HTMLElement): number {
  return scroller === document.documentElement ? 0
    : scroller.getBoundingClientRect().top + scroller.clientTop;
}

/** Window an in-flow list inside its own or a shared scroll container. */
export function useWindowedRows(
  keys: readonly string[],
  measurements: RowMeasurements,
  estimate: (key: string) => number,
  initialScrollTop = 0,
) {
  const listRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const committedLayout = useRef<{ keys: readonly string[]; offsets: Float64Array } | null>(null);
  const initialTop = useRef(initialScrollTop);
  const [revision, setRevision] = useState(0);
  const [viewport, setViewport] = useState({ top: initialScrollTop, height: 600 });
  const measureViewport = useCallback(() => {
    const list = listRef.current;
    const scroller = scrollerRef.current;
    if (!list || !scroller || scroller.clientHeight === 0) return;
    const top = viewportTop(scroller) - list.getBoundingClientRect().top;
    const height = scroller.clientHeight;
    setViewport((previous) =>
      previous.top === top && previous.height === height ? previous : { top, height },
    );
  }, []);

  const offsets = useMemo(() => {
    const next = new Float64Array(keys.length + 1);
    keys.forEach((key, index) => {
      next[index + 1] = next[index]! + (measurements.heights.get(key) ?? estimate(key));
    });
    return next;
  }, [estimate, keys, measurements, revision]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || keys.length === 0) return;
    const scroller = findScrollContainer(list);
    scrollerRef.current = scroller;
    if (initialTop.current > 0 && scroller.scrollTop === 0) {
      scroller.scrollTop = initialTop.current;
    }
    const scrollTarget = scroller === document.documentElement ? window : scroller;
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      let changed = false;
      const width = list.clientWidth;
      if (width > 0 && width !== measurements.width) {
        measurements.width = width;
        measurements.heights.clear();
        changed = true;
      }
      for (const { target } of entries) {
        if (!(target instanceof HTMLElement)) continue;
        const key = target.dataset.windowRow;
        if (key === undefined) continue;
        const height = target.getBoundingClientRect().height;
        if (height > 0 && height !== measurements.heights.get(key)) {
          measurements.heights.set(key, height);
          changed = true;
        }
      }
      if (changed) setRevision((value) => value + 1);
      measureViewport();
    });
    observerRef.current = resize;
    resize?.observe(scroller);
    resize?.observe(list);
    for (const row of list.children) {
      if (row instanceof HTMLElement && row.dataset.windowRow !== undefined) resize?.observe(row);
    }
    scrollTarget.addEventListener('scroll', measureViewport, { passive: true });
    window.addEventListener('resize', measureViewport);
    measureViewport();
    return () => {
      resize?.disconnect();
      observerRef.current = null;
      scrollerRef.current = null;
      scrollTarget.removeEventListener('scroll', measureViewport);
      window.removeEventListener('resize', measureViewport);
    };
  }, [keys.length > 0, measureViewport, measurements]);

  const observeRow = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    observerRef.current?.observe(element);
    return () => observerRef.current?.unobserve(element);
  }, []);

  useLayoutEffect(() => {
    const previous = committedLayout.current;
    committedLayout.current = { keys, offsets };
    const scroller = scrollerRef.current;
    if (scroller && previous?.keys === keys && viewport.top > 0) {
      const anchor = rowIndexAt(previous.offsets, viewport.top);
      const correction = offsets[anchor]! - previous.offsets[anchor]!;
      if (correction) scroller.scrollTop += correction;
    }
    measureViewport();
  }, [keys, offsets, measureViewport]);

  const scrollToRow = useCallback((index: number) => {
    const scroller = scrollerRef.current;
    const list = listRef.current;
    if (!scroller || !list || index < 0 || index >= keys.length) return;
    const listTop = list.getBoundingClientRect().top - viewportTop(scroller) + scroller.scrollTop;
    const middle = (offsets[index]! + offsets[index + 1]!) / 2;
    scroller.scrollTop = listTop + middle - scroller.clientHeight / 2;
    measureViewport();
  }, [keys.length, measureViewport, offsets]);

  const overscan = 280;
  const start = rowIndexAt(offsets, Math.max(0, viewport.top - overscan));
  const end = Math.min(keys.length, Math.max(start, rowIndexAt(offsets, viewport.top + viewport.height + overscan)) + 1);
  return {
    listRef,
    observeRow,
    scrollToRow,
    start,
    end,
    before: offsets[start]!,
    after: offsets[keys.length]! - offsets[end]!,
  };
}
