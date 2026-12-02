import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  createJsonLineDiff,
  groupJsonDiffLines,
  type JsonDiffLine,
  type JsonDiffSegment,
} from '../../manifest/lineDiff';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  CopyIcon,
  CloseIcon,
  DownloadIcon,
  MaximizeIcon,
  MinimizeIcon,
  ListIcon,
  PanelLeftIcon,
  SearchIcon,
} from '../../ui/Icons';
import styles from './JsonDiffView.module.scss';

export interface JsonDiffViewProps {
  before: unknown;
  after: unknown;
  filter?: string;
  onCopy?: (text: string, label: string) => void;
  downloadFilename?: string;
  /** Prefer split on desktop while allowing the view to adapt on narrow screens. */
  defaultLayout?: 'inline' | 'split';
  /** Controlled layout for consumers that own the diff toolbar state. */
  layout?: 'inline' | 'split';
  onLayoutChange?: (layout: 'inline' | 'split') => void;
  /** Optional controls shown immediately before the layout toggle. */
  toolbarLeading?: ReactNode;
  onStats?: (stats: JsonDiffStats) => void;
}

export interface JsonDiffStats {
  added: number;
  removed: number;
}

interface JsonSyntaxViewProps {
  value: unknown;
  filter?: string;
}

type TokenKind = 'key' | 'string' | 'number' | 'boolean' | 'null';

const TOKEN_PATTERN =
  /"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|\btrue\b|\bfalse\b|\bnull\b/g;

interface TextRange {
  start: number;
  end: number;
}

interface SyntaxToken extends TextRange {
  className?: string;
}

function textMatches(text: string, query: string): TextRange[] {
  if (!query) return [];
  const matches: TextRange[] = [];
  const lowerText = text.toLowerCase();
  // Slow path for case folds that change string length (for example İ).
  const originalOffsets: number[] | undefined = lowerText.length === text.length ? undefined : [];
  if (originalOffsets) {
    let offset = 0;
    for (const character of text) {
      for (let index = 0; index < character.toLowerCase().length; index += 1) {
        originalOffsets.push(offset);
      }
      offset += character.length;
    }
  }
  for (let position = lowerText.indexOf(query); position >= 0; position = lowerText.indexOf(query, position + query.length)) {
    const start = originalOffsets?.[position] ?? position;
    const end = originalOffsets
      ? (originalOffsets[position + query.length - 1] ?? start) +
        ((text.codePointAt(originalOffsets[position + query.length - 1] ?? start) ?? 0) > 0xffff ? 2 : 1)
      : position + query.length;
    matches.push({ start, end });
  }
  return matches;
}

function tokenizeLine(text: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  TOKEN_PATTERN.lastIndex = 0;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_PATTERN.exec(text)) !== null) {
    const start = match.index;
    const token = match[0];
    if (start > cursor) tokens.push({ start: cursor, end: start });
    let kind: TokenKind;
    if (token.startsWith('"')) {
      kind = /^\s*:/.test(text.slice(start + token.length)) ? 'key' : 'string';
    } else if (token === 'null') {
      kind = 'null';
    } else if (token === 'true' || token === 'false') {
      kind = 'boolean';
    } else {
      kind = 'number';
    }
    cursor = start + token.length;
    tokens.push({ start, end: cursor, className: styles[`token${kind[0]!.toUpperCase()}${kind.slice(1)}`] });
  }
  if (cursor < text.length) tokens.push({ start: cursor, end: text.length });
  return tokens;
}

function syntaxLine(
  text: string,
  query: string,
  tokens = tokenizeLine(text),
  spans: readonly TextRange[] = [],
  inlineClass?: string,
  activeMatch?: TextRange,
): ReactNode[] {
  const matches = textMatches(text, query);
  let matchIndex = 0;
  const highlight = (start: number, end: number): ReactNode => {
    while (matches[matchIndex] && matches[matchIndex]!.end <= start) matchIndex += 1;
    if (!matches[matchIndex] || matches[matchIndex]!.start >= end) return text.slice(start, end);
    const parts: ReactNode[] = [];
    let cursor = start;
    for (let index = matchIndex; index < matches.length && matches[index]!.start < end; index += 1) {
      const match = matches[index]!;
      const from = Math.max(cursor, match.start);
      const to = Math.min(end, match.end);
      if (from > cursor) parts.push(text.slice(cursor, from));
      if (to > from) {
        const active = activeMatch?.start === match.start && activeMatch.end === match.end;
        parts.push(
          <mark className={active ? `${styles.match} ${styles.activeMatch}` : styles.match}
            data-active-match={active || undefined} key={from}>
            {text.slice(from, to)}
          </mark>,
        );
      }
      cursor = Math.max(cursor, to);
    }
    if (cursor < end) parts.push(text.slice(cursor, end));
    return parts;
  };
  return tokens.map(({ start, end, className }) => {
    const parts: ReactNode[] = [];
    let cursor = start;
    for (const span of spans) {
      if (span.start >= end || span.end <= start) continue;
      const from = Math.max(start, span.start);
      const to = Math.min(end, span.end);
      if (from > cursor) parts.push(highlight(cursor, from));
      parts.push(<mark className={inlineClass} key={from}>{highlight(from, to)}</mark>);
      cursor = to;
    }
    if (cursor < end) parts.push(highlight(cursor, end));
    return !className && parts.length === 1 && typeof parts[0] === 'string'
      ? parts[0]
      : <span className={className} key={start}>{parts}</span>;
  });
}

const diffSyntaxCache = new WeakMap<JsonDiffLine, Map<string, SyntaxToken[]>>();

function syntaxDiffLine(
  line: JsonDiffLine,
  query: string,
  text = line.text,
  activeMatch?: TextRange,
): ReactNode[] {
  let byText = diffSyntaxCache.get(line);
  if (!byText) {
    byText = new Map();
    diffSyntaxCache.set(line, byText);
  }
  let tokens = byText.get(text);
  if (!tokens) {
    tokens = tokenizeLine(text);
    byText.set(text, tokens);
  }
  const inlineClass = line.kind === 'removed' ? styles.inlineRemoved : styles.inlineAdded;
  return syntaxLine(text, query, tokens, line.inlineSpans, inlineClass, activeMatch);
}

function formatJson(value: unknown): string[] {
  if (value === undefined) return [];
  const text = JSON.stringify(value, null, 2);
  return text === undefined ? [] : text.split('\n');
}

export const JsonSyntaxView = memo(function JsonSyntaxView({
  value,
  filter = '',
}: JsonSyntaxViewProps): ReactNode {
  const lines = useMemo(() => formatJson(value), [value]);
  const query = filter.trim().toLowerCase();
  const tokenizedLines = useMemo(
    () => lines.map((line) => syntaxLine(line, query)),
    [lines, query],
  );
  return (
    <div className={styles.syntaxViewport} role="region" aria-label="Formatted JSON">
      <div className={styles.codeRows}>
        {lines.map((_, index) => (
          <div className={styles.syntaxRow} key={index}>
            <span className={styles.syntaxLineNumber} aria-hidden="true">
              {index + 1}
            </span>
            <code className={styles.codeLine}>{tokenizedLines[index]}</code>
          </div>
        ))}
      </div>
    </div>
  );
});

const JsonLine = memo(function JsonLine({
  line, text, filter, activeMatch,
}: {
  line: JsonDiffLine; text: string; filter: string; activeMatch?: TextRange;
}): ReactNode {
  const sign = line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : '';
  const className =
    line.kind === 'added'
      ? styles.addedLine
      : line.kind === 'removed'
        ? styles.removedLine
        : styles.contextLine;
  return (
    <div className={className}>
      <span className={styles.oldLineNumber} aria-hidden="true">
        {line.oldLine ?? ''}
      </span>
      <span className={styles.newLineNumber} aria-hidden="true">
        {line.newLine ?? ''}
      </span>
      <span className={styles.mobileLineNumber} aria-hidden="true">
        {line.newLine ?? line.oldLine ?? ''}
      </span>
      <span className={styles.signGutter} aria-hidden="true">
        {sign}
      </span>
      <code className={styles.codeLine}>{syntaxDiffLine(line, filter, text, activeMatch)}</code>
    </div>
  );
});

const SplitCell = memo(function SplitCell({
  line,
  side,
  filter,
  activeMatch,
}: {
  line: JsonDiffLine | null;
  side: 'before' | 'after';
  filter: string;
  activeMatch?: TextRange;
}): ReactNode {
  if (!line) {
    return (
      <div className={`${styles.splitCell} ${styles.splitPlaceholder}`} aria-hidden="true">
        <span />
      </div>
    );
  }

  const lineKindClass =
    line.kind === 'added'
      ? styles.addedLine
      : line.kind === 'removed'
        ? styles.removedLine
        : styles.contextLine;
  const lineNumber = side === 'before' ? line.oldLine : line.newLine;
  const text = side === 'before' ? line.beforeText ?? line.text : line.text;
  const matches = !filter || text.toLowerCase().includes(filter.toLowerCase());
  const matchClass = filter
    ? matches
      ? styles.matchingLine
      : styles.nonMatchingLine
    : '';
  return (
    <div className={`${styles.splitCell} ${lineKindClass} ${matchClass}`}>
      <span className={styles.splitLineNumber} aria-hidden="true">
        {lineNumber ?? ''}
      </span>
      <code className={styles.codeLine}>{syntaxDiffLine(line, filter, text, activeMatch)}</code>
    </div>
  );
});

function MoreDiffLines({
  remaining,
  onShowMore,
  onShowAll,
}: {
  remaining: number;
  onShowMore: () => void;
  onShowAll: () => void;
}): ReactNode {
  if (remaining <= 0) return null;
  const amount = Math.min(400, remaining);
  return (
    <div className={styles.renderMore} role="group" aria-label="More diff lines">
      <button type="button" onClick={onShowMore}>
        Show {amount.toLocaleString()} more {amount === 1 ? 'line' : 'lines'} (
        {remaining.toLocaleString()} remaining)
      </button>
      <button type="button" onClick={onShowAll}>
        Show all
      </button>
    </div>
  );
}

function DiffControls({
  start,
  end,
  total,
  hasChangesAbove,
  hasChangesBelow,
  hasAnyChanges,
  split = false,
  onReveal,
}: {
  start: number;
  end: number;
  total: number;
  hasChangesAbove: boolean;
  hasChangesBelow: boolean;
  hasAnyChanges: boolean;
  split?: boolean;
  onReveal: (from: number, to: number) => void;
}): ReactNode {
  const count = end - start;
  if (count <= 0) return null;
  const className = split
    ? `${styles.collapsedRegion} ${styles.splitCollapsedRegion}`
    : styles.collapsedRegion;
  if (!hasAnyChanges) {
    return (
      <div className={className}>
        <span>{count} unchanged lines</span>
        <button type="button" onClick={() => onReveal(start, end)}>
          Expand all ({count} lines)
        </button>
      </div>
    );
  }
  if (!hasChangesAbove) {
    const revealStart = Math.max(start, end - 20);
    return (
      <div className={className}>
        <button
          type="button"
          className={styles.directionalButton}
          onClick={() => onReveal(revealStart, end)}
        >
          <ArrowUpIcon size={13} />
          Expand {end - revealStart} above
        </button>
        <button type="button" onClick={() => onReveal(0, total)}>
          Expand all ({count} lines)
        </button>
      </div>
    );
  }
  if (!hasChangesBelow) {
    const revealEnd = Math.min(end, start + 20);
    return (
      <div className={className}>
        <button
          type="button"
          className={styles.directionalButton}
          onClick={() => onReveal(start, revealEnd)}
        >
          <ArrowDownIcon size={13} />
          Expand {revealEnd - start} below
        </button>
        <button type="button" onClick={() => onReveal(0, total)}>
          Expand all ({count} lines)
        </button>
      </div>
    );
  }
  if (count <= 24) {
    return (
      <div className={className}>
        <button type="button" onClick={() => onReveal(start, end)}>
          ↕ Expand {count} lines
        </button>
      </div>
    );
  }
  const upperEnd = Math.min(end, start + 20);
  const lowerStart = Math.max(start, end - 20);
  return (
    <div className={className}>
      <button
        type="button"
        className={styles.directionalButton}
        onClick={() => onReveal(start, upperEnd)}
      >
        <ArrowUpIcon size={13} />
        20 above
      </button>
      <span>{count} hidden lines</span>
      <button
        type="button"
        className={styles.directionalButton}
        onClick={() => onReveal(lowerStart, end)}
      >
        <ArrowDownIcon size={13} />
        20 below
      </button>
      <button type="button" onClick={() => onReveal(start, end)}>
        Expand all
      </button>
    </div>
  );
}

function lowerBound(values: ArrayLike<number>, target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if ((values[middle] ?? Number.POSITIVE_INFINITY) < target) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

type DiffRow =
  | { kind: 'gap'; segment: JsonDiffSegment; key: string }
  | { kind: 'scope'; segment: JsonDiffSegment; key: string }
  | { kind: 'line'; before: number | null; after: number | null; key: string };

function diffRows(
  lines: readonly JsonDiffLine[],
  segments: readonly JsonDiffSegment[],
  split: boolean,
): { rows: DiffRow[]; lineRows: Map<number, number> } {
  const rows: DiffRow[] = [];
  const lineRows = new Map<number, number>();
  const addLine = (before: number | null, after: number | null): void => {
    if (before !== null) lineRows.set(before, rows.length);
    if (after !== null) lineRows.set(after, rows.length);
    rows.push({ kind: 'line', before, after, key: `line-${before}-${after}` });
  };
  for (const segment of segments) {
    if (segment.type === 'collapsed') {
      rows.push({ kind: 'gap', segment, key: `gap-${segment.start}-${segment.end}` });
      continue;
    }
    if (segment.scope) rows.push({ kind: 'scope', segment, key: `scope-${segment.start}` });
    let cursor = segment.start;
    while (cursor < segment.end) {
      if (!split || lines[cursor]?.kind === 'context') {
        addLine(cursor, cursor);
        cursor += 1;
        continue;
      }
      const removed: number[] = [];
      const added: number[] = [];
      while (cursor < segment.end && lines[cursor]?.kind !== 'context') {
        (lines[cursor]?.kind === 'removed' ? removed : added).push(cursor);
        cursor += 1;
      }
      for (let index = 0; index < Math.max(removed.length, added.length); index += 1) {
        addLine(removed[index] ?? null, added[index] ?? null);
      }
    }
  }
  return { rows, lineRows };
}

interface DiffMatch extends TextRange {
  line: number;
  side: 'before' | 'after';
}

function findDiffMatches(lines: readonly JsonDiffLine[], query: string): DiffMatch[] {
  if (!query) return [];
  const results: DiffMatch[] = [];
  lines.forEach((line, index) => {
    const currentMatches = textMatches(line.text, query);
    if (line.beforeText !== undefined) {
      const currentOffsets = new Set(currentMatches.map(({ start, end }) => `${start}:${end}`));
      for (const match of textMatches(line.beforeText, query)) {
        if (!currentOffsets.has(`${match.start}:${match.end}`)) {
          results.push({ ...match, line: index, side: 'before' });
        }
      }
    }
    const side = line.kind === 'removed' ? 'before' : 'after';
    for (const match of currentMatches) results.push({ ...match, line: index, side });
  });
  return results;
}

function estimatedCodeWidth(lines: readonly JsonDiffLine[]): number {
  let width = 0;
  for (const line of lines) {
    for (const text of line.beforeText === undefined ? [line.text] : [line.text, line.beforeText]) {
      // Astral characters already occupy two UTF-16 units. Most CJK
      // characters also occupy two monospace columns.
      const columns = text.length + (text.match(/[\u2e80-\uffef]/g)?.length ?? 0);
      width = Math.max(width, columns);
    }
  }
  return width;
}

const WINDOW_THRESHOLD = 250;
const WINDOW_OVERSCAN = 260;

function diffRowHeight(row: DiffRow, lineHeight: number): number {
  if (row.kind === 'line') return lineHeight;
  return row.kind === 'scope' ? 28 : 38;
}

export const JsonDiffView = memo(function JsonDiffView({
  before,
  after,
  filter = '',
  onCopy,
  downloadFilename = 'snapshot.json',
  defaultLayout = 'inline',
  layout: controlledLayout,
  onLayoutChange,
  toolbarLeading,
  onStats,
}: JsonDiffViewProps): ReactNode {
  const userSelectedLayoutRef = useRef(false);
  const [internalLayout, setInternalLayout] = useState<'inline' | 'split'>(() =>
    defaultLayout === 'split' &&
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(min-width: 900px)').matches
      ? 'split'
      : 'inline',
  );
  const layout = controlledLayout ?? internalLayout;
  const [isMobile, setIsMobile] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 700px)').matches,
  );
  const [wrap, setWrap] = useState(true);
  const [expandedLines, setExpandedLines] = useState<ReadonlySet<number>>(() => new Set());
  const [expandAll, setExpandAll] = useState(false);
  const [lineLimitState, setLineLimitState] = useState<{
    lines: readonly JsonDiffLine[];
    limit: number;
  } | null>(null);
  const diff = useMemo(() => createJsonLineDiff(before, after), [after, before]);
  const segments = useMemo(
    () => groupJsonDiffLines(diff.lines, 3, expandedLines, expandAll),
    [diff.lines, expandedLines, expandAll],
  );
  const visibleLineLimit =
    lineLimitState?.lines === diff.lines ? lineLimitState.limit : 400;
  const totalExpandedLines = useMemo(
    () =>
      segments.reduce(
        (total, segment) =>
          segment.type === 'visible' ? total + segment.end - segment.start : total,
        0,
      ),
    [segments],
  );
  const renderSegments = useMemo(() => {
    let remaining = visibleLineLimit;
    return segments.flatMap((segment) => {
      if (segment.type === 'collapsed') return [segment];
      if (remaining <= 0) return [];
      const end = Math.min(segment.end, segment.start + remaining);
      remaining -= end - segment.start;
      return [end === segment.end ? segment : { ...segment, end }];
    });
  }, [segments, visibleLineLimit]);
  const remainingVisibleLines = Math.max(0, totalExpandedLines - visibleLineLimit);
  const visibleLayout = isMobile ? 'inline' : layout;
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [matchIndex, setMatchIndex] = useState(-1);
  const [hunkIndex, setHunkIndex] = useState(-1);
  const [jumpedLine, setJumpedLine] = useState<number | null>(null);
  const findId = useId();
  const findInput = useRef<HTMLInputElement>(null);
  const findToggle = useRef<HTMLButtonElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const pendingJump = useRef<number | null>(null);
  const pendingMatchScroll = useRef(false);
  const pendingAdjustment = useRef(0);
  const [metrics, setMetrics] = useState({ width: 0, height: 0, lineHeight: 20 });
  const [scrollTop, setScrollTop] = useState(0);
  const [measurement, setMeasurement] = useState(0);
  const findQuery = findOpen ? findText.trim().toLowerCase() : '';
  const query = findQuery || filter.trim().toLowerCase();
  const matches = useMemo(() => findDiffMatches(diff.lines, findQuery), [diff.lines, findQuery]);
  const activeMatch = matches[matchIndex];
  const split = visibleLayout === 'split';
  const rowModel = useMemo(
    () => diffRows(diff.lines, renderSegments, split),
    [diff.lines, renderSegments, split],
  );
  const virtual = (metrics.height > 0 || typeof ResizeObserver !== 'undefined') &&
    rowModel.rows.length > WINDOW_THRESHOLD;
  const heights = useMemo(
    () => new Map<string, number>(),
    [diff.lines, metrics.width, metrics.lineHeight, split, wrap],
  );
  const offsets = useMemo(() => {
    const positions = new Float64Array(rowModel.rows.length + 1);
    rowModel.rows.forEach((row, index) => {
      positions[index + 1] = positions[index]! + (heights.get(row.key) ?? diffRowHeight(row, metrics.lineHeight));
    });
    return positions;
  }, [rowModel.rows, heights, measurement, metrics.lineHeight]);
  const firstRow = virtual ? Math.max(0, lowerBound(offsets, scrollTop - WINDOW_OVERSCAN) - 1) : 0;
  const lastRow = virtual
    ? Math.min(rowModel.rows.length, lowerBound(offsets, scrollTop + (metrics.height || 500) + WINDOW_OVERSCAN))
    : rowModel.rows.length;
  const codeWidth = useMemo(
    () => !wrap && rowModel.rows.length > WINDOW_THRESHOLD ? estimatedCodeWidth(diff.lines) : 0,
    [diff.lines, rowModel.rows.length, wrap],
  );
  const minCodeWidth = codeWidth
    ? split ? `max(100%, 48rem, calc(${codeWidth * 2}ch + 9rem))` : `max(100%, calc(${codeWidth}ch + 9rem))`
    : undefined;

  useLayoutEffect(() => {
    if (virtual && viewportRef.current) setScrollTop(viewportRef.current.scrollTop);
  }, [virtual]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const rows = rowsRef.current;
    if (!viewport || !rows) return;
    const update = (): void => {
      if (viewport.clientHeight === 0) return;
      const { clientWidth: width, clientHeight: height } = viewport;
      const lineHeight = (parseFloat(getComputedStyle(rows).fontSize) || 13) * 1.55;
      setMetrics((prior) =>
        prior.width === width && prior.height === height && prior.lineHeight === lineHeight
          ? prior
          : { width, height, lineHeight },
      );
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const container = rowsRef.current;
    if (!virtual || !viewport || !container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      let updated = false;
      for (const { target } of entries) {
        const index = Number((target as HTMLElement).dataset.rowIndex);
        const row = rowModel.rows[index];
        if (!row) continue;
        const height = target.getBoundingClientRect().height;
        const previous = heights.get(row.key) ?? diffRowHeight(row, metrics.lineHeight);
        if (height <= 0 || Math.abs(height - previous) < 0.015) continue;
        heights.set(row.key, height);
        if (offsets[index + 1]! <= viewport.scrollTop) {
          pendingAdjustment.current += height - previous;
        }
        updated = true;
      }
      if (updated) setMeasurement((count) => count + 1);
    });
    for (const element of container.querySelectorAll('[data-row-index]')) observer.observe(element);
    return () => observer.disconnect();
  }, [firstRow, heights, lastRow, metrics.lineHeight, offsets, rowModel.rows, virtual]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const line = pendingJump.current;
    if (line !== null) {
      const index = rowModel.lineRows.get(line);
      if (index === undefined) return;
      pendingJump.current = null;
      const row = rowsRef.current?.querySelector(`[data-row-index="${index}"]`);
      const mark = pendingMatchScroll.current ? row?.querySelector('[data-active-match]') : null;
      const element = mark ?? row;
      const relativeTop = element
        ? element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop
        : offsets[index]!;
      viewport.scrollTop = Math.max(0, relativeTop - (element && split ? 42 : 12));
      setScrollTop(viewport.scrollTop);
      if (mark) pendingMatchScroll.current = false;
    } else if (pendingAdjustment.current) {
      viewport.scrollTop += pendingAdjustment.current;
      setScrollTop(viewport.scrollTop);
    }
    pendingAdjustment.current = 0;
    if (pendingMatchScroll.current && activeMatch) {
      const mark = rowsRef.current?.querySelector('[data-active-match]');
      if (mark) {
        pendingMatchScroll.current = false;
        const rect = mark.getBoundingClientRect();
        const viewportRect = viewport.getBoundingClientRect();
        const top = viewportRect.top + (split ? 30 : 0);
        if (rect.top < top || rect.bottom > viewportRect.bottom) {
          viewport.scrollTop += rect.top - top - 12;
          setScrollTop(viewport.scrollTop);
        }
      }
    }
  });

  useLayoutEffect(() => {
    if (findOpen) findInput.current?.focus();
  }, [findOpen]);

  useEffect(() => {
    setHunkIndex(-1);
    setMatchIndex(-1);
    setJumpedLine(null);
  }, [diff.lines]);

  const showMoreLines = (): void => {
    setLineLimitState({
      lines: diff.lines,
      limit: Math.min(totalExpandedLines, visibleLineLimit + 400),
    });
  };
  const showAllLines = (): void => {
    setLineLimitState({ lines: diff.lines, limit: totalExpandedLines });
  };

  useEffect(() => {
    onStats?.({ added: diff.added, removed: diff.removed });
  }, [diff.added, diff.removed, onStats]);

  useEffect(() => {
    if (defaultLayout !== 'split' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(min-width: 900px)');
    const updateLayout = (): void => {
      if (!userSelectedLayoutRef.current && controlledLayout === undefined) {
        setInternalLayout(media.matches ? 'split' : 'inline');
      }
    };
    media.addEventListener('change', updateLayout);
    updateLayout();
    return () => media.removeEventListener('change', updateLayout);
  }, [controlledLayout, defaultLayout]);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(max-width: 700px)');
    const updateMobile = (): void => setIsMobile(media.matches);
    updateMobile();
    media.addEventListener('change', updateMobile);
    return () => media.removeEventListener('change', updateMobile);
  }, []);

  const changedIndexes = useMemo(
    () =>
      diff.lines.flatMap((line, index) => (line.kind === 'context' ? [] : [index])),
    [diff.lines],
  );
  const hunks = useMemo(
    () => changedIndexes.filter((index, offset) => offset === 0 || changedIndexes[offset - 1] !== index - 1),
    [changedIndexes],
  );

  const revealLines = (start: number, end: number): void => {
    const rowsThroughReveal = segments.reduce((total, segment) => {
      if (segment.start >= end) return total;
      const visibleEnd = Math.min(end, segment.end);
      const visibleStart =
        segment.type === 'collapsed'
          ? Math.max(start, segment.start)
          : segment.start;
      return total + Math.max(0, visibleEnd - visibleStart);
    }, 0);
    setExpandedLines((current) => {
      const next = new Set(current);
      for (let index = start; index < end; index += 1) next.add(index);
      return next;
    });
    if (rowsThroughReveal > visibleLineLimit) {
      setLineLimitState({
        lines: diff.lines,
        limit: Math.min(diff.lines.length, rowsThroughReveal),
      });
    }
  };

  const jumpToLine = (line: number): void => {
    pendingJump.current = line;
    setJumpedLine(line);
    const segment = segments.find(({ start, end }) => start <= line && line < end);
    if (segment?.type === 'collapsed') {
      revealLines(Math.max(segment.start, line - 3), Math.min(segment.end, line + 4));
    } else {
      // Re-render even when revisiting the same row, and lift the logical line
      // limit if the jump lies beyond it.
      setLineLimitState({
        lines: diff.lines,
        limit: rowModel.lineRows.has(line) ? visibleLineLimit : totalExpandedLines,
      });
    }
  };

  const nextIndex = (current: number, count: number, direction: number): number =>
    current < 0 ? (direction > 0 ? 0 : count - 1) : (current + direction + count) % count;

  const jumpChange = (direction: number): void => {
    if (!hunks.length) return;
    const index = nextIndex(hunkIndex, hunks.length, direction);
    setHunkIndex(index);
    setMatchIndex(-1);
    pendingMatchScroll.current = false;
    jumpToLine(hunks[index]!);
  };

  const jumpMatch = (direction: number): void => {
    if (!matches.length) return;
    const index = nextIndex(matchIndex, matches.length, direction);
    setMatchIndex(index);
    pendingMatchScroll.current = true;
    jumpToLine(matches[index]!.line);
  };

  const closeFind = (): void => {
    setFindOpen(false);
    if (matchIndex >= 0) setJumpedLine(null);
    pendingMatchScroll.current = false;
    setMatchIndex(-1);
    findToggle.current?.focus({ preventScroll: true });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (event.key === 'Escape' && findOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeFind();
      return;
    }
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      if (findOpen) findInput.current?.focus();
      else setFindOpen(true);
    } else if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      jumpChange(event.key === 'ArrowDown' ? 1 : -1);
    }
  };

  const copyDiff = (): void => {
    if (!onCopy) return;
    const text = diff.lines
      .map((line) => {
        const sign = line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' ';
        return `${sign}${line.text}`;
      })
      .join('\n');
    onCopy(text, 'Copied JSON diff');
  };

  const downloadJson = (): void => {
    const text = JSON.stringify(after ?? before ?? null, null, 2);
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const stem = downloadFilename.replace(/\.json$/i, '').toLowerCase().normalize('NFKD')
      .replace(/\p{Mark}/gu, '')
      .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
      .replace(/^-|-$/g, '');
    link.download = `${stem || 'snapshot'}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section
      className={`${styles.viewer} ${
        toolbarLeading !== undefined && toolbarLeading !== null
          ? styles.viewerWithLeadingToolbar
          : ''
      } ${wrap ? '' : styles.unwrapped} ${
        visibleLayout === 'split' ? styles.splitLayout : ''
      }`}
      aria-label="JSON diff"
      onKeyDown={handleKeyDown}
    >
      <div className={styles.toolbar}>
        <div className={styles.toolbarInfo}>
          {toolbarLeading !== undefined && toolbarLeading !== null ? (
            <div className={styles.toolbarLeading}>{toolbarLeading}</div>
          ) : null}
          <span className={styles.summary} title={`${diff.added} added, ${diff.removed} removed`}>
            <strong className={styles.addedCount}>+{diff.added}</strong>
            <span aria-hidden="true"> / </span>
            <strong className={styles.removedCount}>−{diff.removed}</strong>
            <span className={styles.summaryLabel}> lines</span>
          </span>
        </div>
        <div className={styles.toolbarActions}>
          <div className={styles.layoutToggle} role="group" aria-label="Diff layout">
            {(['inline', 'split'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                className={`${styles.layoutButton} ${
                  layout === mode ? styles.layoutButtonActive : ''
                }`}
                aria-pressed={layout === mode}
                onClick={() => {
                  userSelectedLayoutRef.current = true;
                  if (controlledLayout === undefined) setInternalLayout(mode);
                  onLayoutChange?.(mode);
                }}
              >
                <span className={styles.layoutLabel}>{mode === 'inline' ? 'Inline' : 'Split'}</span>
                <span className={styles.layoutIcon}>
                  {mode === 'inline' ? <ListIcon size={14} /> : <PanelLeftIcon size={14} />}
                </span>
              </button>
            ))}
          </div>
          <label
            className={`${styles.wrapToggle} ${wrap ? styles.wrapToggleActive : ''}`}
            title={wrap ? 'Turn off soft line wrapping' : 'Turn on soft line wrapping'}
          >
            <input
              type="checkbox"
              className={styles.wrapCheckbox}
              checked={wrap}
              onChange={(event) => setWrap(event.target.checked)}
            />
            <span className={styles.wrapLabel}>Wrap</span>
          </label>
          <div className={styles.changeNav} role="group" aria-label="Change navigation">
            <button type="button" className={styles.toolbarBtn} aria-label="Previous change"
              title="Previous change (Alt+↑)" disabled={!hunks.length} onClick={() => jumpChange(-1)}>
              <ChevronDownIcon size={15} className={styles.previousChangeIcon} />
            </button>
            <span className={styles.changePosition} aria-live="polite">
              {hunkIndex < 0
                ? `${hunks.length} ${hunks.length === 1 ? 'change' : 'changes'}`
                : `${hunkIndex + 1} / ${hunks.length}`}
            </span>
            <button type="button" className={styles.toolbarBtn} aria-label="Next change"
              title="Next change (Alt+↓)" disabled={!hunks.length} onClick={() => jumpChange(1)}>
              <ChevronDownIcon size={15} />
            </button>
          </div>
          <button type="button" className={`${styles.toolbarBtn} ${styles.iconToolbarBtn} ${styles.findToggle}`}
            ref={findToggle} aria-label="Find in diff" title="Find in diff (Ctrl/⌘+F)"
            aria-expanded={findOpen} aria-controls={findOpen ? findId : undefined}
            data-escape-owner={findOpen ? 'true' : undefined}
            onClick={() => findOpen ? closeFind() : setFindOpen(true)}>
            <SearchIcon size={14} />
            <span className={styles.btnLabel}>Find</span>
          </button>
          <button
            type="button"
            className={`${styles.toolbarBtn} ${styles.iconToolbarBtn}`}
            aria-label={expandAll ? 'Collapse unchanged' : 'Expand all'}
            title={expandAll ? 'Collapse unchanged' : 'Expand all'}
            onClick={() => {
              const nextExpandAll = !expandAll;
              setExpandedLines(new Set());
              setExpandAll(nextExpandAll);
              setLineLimitState({
                lines: diff.lines,
                limit: nextExpandAll ? diff.lines.length : 400,
              });
            }}
          >
            {expandAll ? <MinimizeIcon size={14} /> : <MaximizeIcon size={14} />}
            <span className={styles.btnLabel}>
              {expandAll ? 'Collapse unchanged' : 'Expand all'}
            </span>
          </button>
        </div>
        <div className={styles.toolbarExports}>
          {onCopy && (
            <button
              type="button"
              className={`${styles.toolbarBtn} ${styles.iconToolbarBtn} ${styles.exportButton}`}
              onClick={copyDiff}
              aria-label="Copy diff"
              title="Copy diff"
            >
              <CopyIcon size={14} />
              <span className={styles.btnLabel}>Copy diff</span>
            </button>
          )}
          <button
            type="button"
            className={`${styles.toolbarBtn} ${styles.iconToolbarBtn} ${styles.exportButton}`}
            onClick={downloadJson}
            aria-label="Download JSON snapshot"
            title="Download JSON snapshot"
          >
            <DownloadIcon size={14} />
            <span className={styles.btnLabel}>Download JSON</span>
          </button>
        </div>
      </div>
      {findOpen && (
        <div className={styles.findBar} id={findId} role="search" aria-label="Find in diff" data-escape-owner="true">
          <input
            ref={findInput}
            type="search"
            aria-label="Find text in diff"
            placeholder="Find in diff…"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            value={findText}
            onChange={(event) => {
              setFindText(event.target.value);
              setMatchIndex(-1);
              setJumpedLine(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                jumpMatch(event.shiftKey ? -1 : 1);
              }
            }}
          />
          <span className={styles.findCount} role="status">
            {findQuery && (matchIndex < 0
              ? `${matches.length} ${matches.length === 1 ? 'match' : 'matches'}`
              : `${matchIndex + 1} / ${matches.length}`)}
          </span>
          <button type="button" className={styles.toolbarBtn} aria-label="Previous match"
            title="Previous match (Shift+Enter)" disabled={!matches.length} onClick={() => jumpMatch(-1)}>
            <ArrowUpIcon size={14} />
          </button>
          <button type="button" className={styles.toolbarBtn} aria-label="Next match"
            title="Next match (Enter)" disabled={!matches.length} onClick={() => jumpMatch(1)}>
            <ArrowDownIcon size={14} />
          </button>
          <button type="button" className={styles.toolbarBtn} aria-label="Close find" onClick={closeFind}>
            <CloseIcon size={14} />
          </button>
        </div>
      )}
      <div
        ref={viewportRef}
        className={styles.diffViewport}
        role="region"
        aria-label={split ? 'Side-by-side JSON diff' : 'Inline JSON diff'}
        tabIndex={0}
        onScroll={(event) => {
          if (virtual) setScrollTop(event.currentTarget.scrollTop);
        }}
      >
        <div ref={rowsRef} className={split ? styles.splitRows : styles.codeRows} style={{ minWidth: minCodeWidth }}>
          {split && <div className={styles.splitHeader}><span>Before</span><span>After</span></div>}
          <div style={{
            paddingTop: virtual ? offsets[firstRow] : undefined,
            paddingBottom: virtual ? offsets[rowModel.rows.length]! - offsets[lastRow]! : undefined,
          }}>
            {rowModel.rows.slice(firstRow, lastRow).map((row, offset) => {
              const index = firstRow + offset;
              let content: ReactNode;
              let className: string | undefined;
              if (row.kind === 'gap') {
                const { start, end } = row.segment;
                content = <DiffControls
                  start={start}
                  end={end}
                  total={diff.lines.length}
                  hasChangesAbove={lowerBound(changedIndexes, start) > 0}
                  hasChangesBelow={lowerBound(changedIndexes, end) < changedIndexes.length}
                  hasAnyChanges={changedIndexes.length > 0}
                  split={split}
                  onReveal={revealLines}
                />;
              } else if (row.kind === 'scope') {
                content = (
                  <div className={styles.scopeBreadcrumb} aria-label="JSON scope">
                    {row.segment.scope?.map((part, partIndex) => (
                      <span key={partIndex}>
                        {partIndex > 0 && <span className={styles.breadcrumbSeparator}>›</span>}
                        {part}
                      </span>
                    ))}
                  </div>
                );
              } else {
                const beforeLine = row.before === null ? null : diff.lines[row.before]!;
                const afterLine = row.after === null ? null : diff.lines[row.after]!;
                const active = jumpedLine !== null && (jumpedLine === row.before || jumpedLine === row.after);
                if (split) {
                  className = active ? styles.jumpedLine : undefined;
                  content = (
                    <div className={styles.splitRow}>
                      <SplitCell line={beforeLine} side="before" filter={query}
                        activeMatch={activeMatch?.line === row.before && activeMatch.side === 'before' ? activeMatch : undefined} />
                      <SplitCell line={afterLine} side="after" filter={query}
                        activeMatch={activeMatch?.line === row.after && activeMatch.side === 'after' ? activeMatch : undefined} />
                    </div>
                  );
                } else {
                  const line = afterLine!;
                  const match = activeMatch?.line === row.after ? activeMatch : undefined;
                  const text = match?.side === 'before' ? line.beforeText ?? line.text : line.text;
                  const matchClass = query ? (text.toLowerCase().includes(query) ? styles.matchingLine : styles.nonMatchingLine) : '';
                  className = `${matchClass} ${active ? styles.jumpedLine : ''}`;
                  content = <JsonLine line={line} text={text} filter={query} activeMatch={match} />;
                }
              }
              return <div key={row.key} className={className} data-row-index={index}>{content}</div>;
            })}
          </div>
          <MoreDiffLines remaining={remainingVisibleLines} onShowMore={showMoreLines} onShowAll={showAllLines} />
        </div>
      </div>
    </section>
  );
});
