import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  DefinitionRef,
  ImageScalingMode,
  ResolvedHashSummary,
} from '../../types/manifest';
import {
  fetchItemHistory,
  reconstructRevisionPair,
  reconstructRevisionSnapshot,
  type HistoryVersionMeta,
  type ItemHistoryResult,
  type ResolvedItemRevision,
  type RevisionSnapshotPair,
} from '../../manifest/history';
import { getShortTableName } from '../../manifest/tables';
import { JsonDiffView } from './JsonDiffView';
import { JsonTree } from './JsonTree';
import { Skeleton } from '../../ui/Skeleton';
import { ClearSearchInput } from '../../ui/ClearSearchInput';
import { Select } from '../../ui/Select';
import {
  manifestReleaseSearchTerms,
  resolveManifestReleaseName,
} from '../../data/manifestReleases';
import {
  manifestPatchNoteSearchTerms,
  resolveManifestPatchNote,
} from '../../data/manifestPatchNotes';
import { ExternalLinkIcon, SwapIcon } from '../../ui/Icons';
import styles from './InspectorTabs.module.scss';

type HistoryView = 'updates' | 'compare';
type RevisionMode = 'diff' | 'formatted';
type CompareMode = 'diff' | 'formatted';
type SnapshotPairLookup = (version: number) => RevisionSnapshotPair;
const CURRENT_VERSION = 'current';
const WAITING_FOR_FULL_DEFINITION = 'Waiting for the full definition to load…';

const REVISION_MODES: ReadonlyArray<{ value: RevisionMode; label: string }> = [
  { value: 'diff', label: 'Diff' },
  { value: 'formatted', label: 'Formatted' },
];

const COMPARE_MODES: ReadonlyArray<{ value: CompareMode; label: string }> = [
  { value: 'diff', label: 'Diff' },
  { value: 'formatted', label: 'Formatted' },
];

const DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const MONTH_YEAR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Phones start with every release collapsed so the update list is scannable. */
function prefersCompactHistory(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 700px)').matches
  );
}

export interface HistoryTabProps {
  table: string;
  hash: number;
  currentData: Record<string, unknown>;
  resolvedRefs: Record<string, ResolvedHashSummary>;
  imageScaling: ImageScalingMode;
  onNavigateRef: (ref: DefinitionRef, inNewTab?: boolean) => void;
  onCopy: (text: string, label: string) => void;
  /** True while `currentData` is still a Lite fallback waiting for the full definition. */
  isLite?: boolean;
  /** Navigate directly to a release in `/history`, optionally focusing this item. */
  onOpenHistoryRelease?: (versionIndex: number, table: string, hash: number) => void;
  /**
   * Archived manifest pinned by the explorer. Revisions and compare options are
   * clamped to this index because `currentData` is the historical snapshot, not
   * the Live definition.
   */
  selectedVersionIndex?: number | null;
  /** ISO date of the pinned archive version, for the compact archive note. */
  selectedVersionDate?: string | null;
}

function formatDate(date: string, includeDay = true): string {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) {
    return date;
  }
  return (includeDay ? DATE_FORMATTER : MONTH_YEAR_FORMATTER).format(parsed);
}

function revisionLabel(revision: ResolvedItemRevision): string {
  switch (revision.k) {
    case 'a':
      return 'Added';
    case 'm': {
      const fields = revision.t ?? revision.d?.length ?? 0;
      return `Modified · ${fields} ${fields === 1 ? 'field' : 'fields'}`;
    }
    case 'r':
      return 'Removed';
    case 'u':
      return 'Unclassified';
    case 'c':
      return 'Reclassified';
  }
}

function gapExists(
  versions: HistoryVersionMeta[],
  olderIndex: number,
  newerIndex: number,
): boolean {
  return versions.some(
    (version) =>
      version.gapBefore && version.i > olderIndex && version.i <= newerIndex,
  );
}

function HistoryGap(): ReactNode {
  return (
    <div className={styles.historyGap} role="note">
      <span className={styles.historyGapLine} aria-hidden="true" />
      <span>Archive gap — intermediate updates not yet archived</span>
      <span className={styles.historyGapLine} aria-hidden="true" />
    </div>
  );
}

function versionOptionLabel(version: HistoryVersionMeta): string {
  const date = formatDate(version.date);
  const releaseName = resolveManifestReleaseName(version.date);
  const patchNote = resolveManifestPatchNote(version.date);
  if (!releaseName && !patchNote) return `${date} · ${version.version ?? version.id}`;
  return [date, patchNote?.label, releaseName].filter(Boolean).join(' · ');
}

function ModeButtons<T extends string>({
  value,
  options,
  label,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  label: string;
  onChange: (value: T) => void;
}): ReactNode {
  return (
    <div className={styles.historyModeToggle} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          type="button"
          key={option.value}
          className={`${styles.historyModeButton} ${
            value === option.value ? styles.historyModeButtonActive : ''
          }`}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function SnapshotFormatted({
  table,
  snapshot,
  diffBefore,
  toolbarLeading,
  resolvedRefs,
  imageScaling,
  onNavigateRef,
  onCopy,
}: {
  table: string;
  snapshot: unknown;
  diffBefore?: unknown;
  toolbarLeading?: ReactNode;
  resolvedRefs: Record<string, ResolvedHashSummary>;
  imageScaling: ImageScalingMode;
  onNavigateRef: (ref: DefinitionRef, inNewTab?: boolean) => void;
  onCopy: (text: string, label: string) => void;
}): ReactNode {
  const snapshotIsRecord =
    typeof snapshot === 'object' && snapshot !== null && !Array.isArray(snapshot);
  const beforeIsRecord =
    typeof diffBefore === 'object' && diffBefore !== null && !Array.isArray(diffBefore);
  if (!snapshotIsRecord && !beforeIsRecord) {
    return <p className={styles.historyNoFields}>This item did not exist in this version.</p>;
  }
  return (
    <JsonTree
      table={table}
      data={snapshotIsRecord ? (snapshot as Record<string, unknown>) : {}}
      diffBefore={diffBefore}
      resolvedRefs={resolvedRefs}
      imageScaling={imageScaling}
      onNavigateRef={onNavigateRef}
      onCopy={onCopy}
      toolbarLeading={toolbarLeading}
      embedded
      hideSearch
    />
  );
}

const RevisionCard = memo(function RevisionCard({
  table,
  revision,
  expanded,
  onToggle,
  filter,
  resolvedRefs,
  imageScaling,
  onNavigateRef,
  onCopy,
  getSnapshotPair,
  isLite,
  filenameStem,
  onOpenRelease,
}: {
  table: string;
  revision: ResolvedItemRevision;
  expanded: boolean;
  onToggle: (version: number) => void;
  filter: string;
  resolvedRefs: Record<string, ResolvedHashSummary>;
  imageScaling: ImageScalingMode;
  onNavigateRef: (ref: DefinitionRef, inNewTab?: boolean) => void;
  onCopy: (text: string, label: string) => void;
  /** Cached reconstruction pair for this tab's `(table, hash, currentData)` scope. */
  getSnapshotPair: SnapshotPairLookup;
  isLite: boolean;
  filenameStem: string;
  onOpenRelease: (version: number) => void;
}): ReactNode {
  const [mode, setMode] = useState<RevisionMode>('diff');
  // One reconstruction walk produces both sides of this revision, and the tab
  // caches both versions, so flipping modes or revisiting stays O(1).
  const { before, after } = useMemo(() => {
    if (!expanded || isLite) return { before: null, after: null };
    return getSnapshotPair(revision.v);
  }, [expanded, getSnapshotPair, isLite, revision.v]);
  const versionLabel = revision.version.version ?? revision.version.id;
  const releaseName = resolveManifestReleaseName(revision.version.date);
  const patchNote = resolveManifestPatchNote(revision.version.date);
  const modeToggle = (
    <ModeButtons
      value={mode}
      options={REVISION_MODES}
      label="Revision display mode"
      onChange={setMode}
    />
  );

  return (
    <article className={styles.historyCard}>
      <div className={styles.historyCardHeader}>
        <button
          type="button"
          className={styles.historyCardToggle}
          aria-expanded={expanded}
          onClick={() => onToggle(revision.v)}
        >
          <span className={styles.historyCardTitle}>
            <span className={styles.historyDate}>{formatDate(revision.version.date)}</span>
            <span
              className={styles.historyVersion}
              title={`Manifest version ${versionLabel}`}
            >
              {versionLabel}
            </span>
            {(releaseName || patchNote) && (
              <span className={styles.historyContextBadges}>
                {releaseName && (
                  <span className={styles.historyReleaseBadge}>{releaseName}</span>
                )}
                {patchNote && (
                  <span className={styles.historyPatchBadge}>{patchNote.label}</span>
                )}
              </span>
            )}
          </span>
          <span
            className={`${styles.historyBadge} ${
              revision.k === 'a'
                ? styles.historyBadgeAdded
                : revision.k === 'r'
                  ? styles.historyBadgeRemoved
                  : ''
            }`}
          >
            {revisionLabel(revision)}
          </span>
          <span className={styles.historyChevron} aria-hidden="true">
            {expanded ? '−' : '+'}
          </span>
        </button>
        {patchNote && (
          <a
            className={styles.historyPatchNotesLink}
            href={patchNote.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${patchNote.label} patch notes on Bungie.net`}
          >
            <span className={styles.historyPatchNotesLabel}>Patch notes</span>
            <ExternalLinkIcon size={12} />
          </a>
        )}
        <a
          className={styles.historyPatchNotesLink}
          href={`/history/${revision.v}`}
          title={`View the ${formatDate(revision.version.date)} release`}
          onClick={(event) => {
            if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onOpenRelease(revision.v);
          }}
        >
          View release
        </a>
      </div>
      {expanded && (
        <div className={styles.historyCardBody}>
          {!isLite && revision.t !== undefined && revision.t > (revision.d?.length ?? 0) && (
            <div className={styles.historyCardToolbar}>
              <p className={styles.historyDiffNote}>
                Showing first {revision.d?.length ?? 0} of {revision.t} recorded changes
              </p>
            </div>
          )}
          {isLite ? (
            <p className={styles.historyDiffNote} role="status">{WAITING_FOR_FULL_DEFINITION}</p>
          ) : mode === 'diff' ? (
            <JsonDiffView
              before={before}
              after={after}
              filter={filter}
              onCopy={onCopy}
              downloadFilename={`${filenameStem}-rev-${revision.v}.json`}
              defaultLayout="inline"
              toolbarLeading={modeToggle}
            />
          ) : mode === 'formatted' ? (
            <SnapshotFormatted
              table={table}
              snapshot={after}
              diffBefore={before}
              toolbarLeading={modeToggle}
              resolvedRefs={resolvedRefs}
              imageScaling={imageScaling}
              onNavigateRef={onNavigateRef}
              onCopy={onCopy}
            />
          ) : null}
        </div>
      )}
    </article>
  );
});

export const HistoryTab = memo(function HistoryTab({
  table,
  hash,
  currentData,
  resolvedRefs,
  imageScaling,
  onNavigateRef,
  onCopy,
  isLite = false,
  onOpenHistoryRelease,
  selectedVersionIndex = null,
  selectedVersionDate = null,
}: HistoryTabProps): ReactNode {
  const [result, setResult] = useState<ItemHistoryResult | null>(null);
  const [view, setView] = useState<HistoryView>('updates');
  const [filter, setFilter] = useState('');
  const [expandedVersion, setExpandedVersion] = useState<number | null>(null);
  const [fromVersion, setFromVersion] = useState<string>('');
  const [toVersion, setToVersion] = useState<string>(CURRENT_VERSION);
  const [compareMode, setCompareMode] = useState<CompareMode>('diff');

  useEffect(() => {
    let mounted = true;
    setResult(null);
    void fetchItemHistory(table, hash).then((nextResult) => {
      if (mounted) setResult(nextResult);
    });
    return () => {
      mounted = false;
    };
  }, [table, hash]);

  /**
   * In archive mode `currentData` is already the historical snapshot at
   * `selectedVersionIndex`, so replaying revisions after that point would
   * remove changes that had not happened yet (or double-reverse them). Clamp
   * every revision and version the tab works with to the selected index.
   */
  const effectiveVersions = useMemo(() => {
    const versions = result?.versions ?? [];
    if (selectedVersionIndex === null) return versions;
    return versions.filter((version) => version.i <= selectedVersionIndex);
  }, [result, selectedVersionIndex]);
  const effectiveRevisions = useMemo(() => {
    const revisions = result?.revisions ?? [];
    if (selectedVersionIndex === null) return revisions;
    return revisions.filter((revision) => revision.v <= selectedVersionIndex);
  }, [result, selectedVersionIndex]);
  const newerLiveRevisionCount = useMemo(() => {
    if (selectedVersionIndex === null) return 0;
    return (result?.revisions ?? []).filter(
      (revision) => revision.v > selectedVersionIndex,
    ).length;
  }, [result, selectedVersionIndex]);

  useEffect(() => {
    if (!result?.available) return;
    const latestChange = effectiveRevisions[0];
    const previousVersion = latestChange
      ? [...effectiveVersions]
          .filter((version) => version.i < latestChange.v)
          .sort((a, b) => b.i - a.i)[0]
      : undefined;
    const previousRevision = effectiveRevisions[1];
    const oldestRevision = effectiveRevisions[effectiveRevisions.length - 1];
    const initialFrom =
      previousVersion?.i ??
      previousRevision?.v ??
      oldestRevision?.v ??
      // Version lists are chronological; without any revision start from the
      // oldest available snapshot so the initial range still shows the full
      // history up to the selected archive.
      effectiveVersions[0]?.i;
    setFromVersion(initialFrom === undefined ? '' : String(initialFrom));
    setToVersion(CURRENT_VERSION);
    setExpandedVersion(
      prefersCompactHistory()
        ? null
        : effectiveRevisions.find((revision) => revision.k === 'm')?.v ??
            effectiveRevisions[0]?.v ??
            null,
    );
  }, [effectiveRevisions, effectiveVersions, result]);

  // One cache per `(table, hash, currentData, revisions)` scope. Snapshots are
  // detached clones from the history module, so they are safe to share between
  // the Diff/Formatted views. Reconstructing a revision pair populates both
  // `v` and `v - 1` at once, which halves patch work per expanded card.
  const { getSnapshot, getSnapshotPair } = useMemo(() => {
    const prefix = `${table}:${hash}:`;
    const snapshots = new Map<string, unknown>();
    const pairs = new Map<string, RevisionSnapshotPair>();

    const getSnapshot = (version: number): unknown => {
      const key = `${prefix}${version}`;
      if (snapshots.has(key)) {
        return snapshots.get(key);
      }
      const snapshot = reconstructRevisionSnapshot(currentData, effectiveRevisions, version);
      snapshots.set(key, snapshot);
      return snapshot;
    };

    const getSnapshotPair = (version: number): RevisionSnapshotPair => {
      const key = `${prefix}${version}`;
      const cached = pairs.get(key);
      if (cached) {
        return cached;
      }
      const pair = reconstructRevisionPair(currentData, effectiveRevisions, version);
      pairs.set(key, pair);
      snapshots.set(key, pair.after);
      snapshots.set(`${prefix}${version - 1}`, pair.before);
      return pair;
    };

    return { getSnapshot, getSnapshotPair };
  }, [currentData, effectiveRevisions, hash, table]);

  const toggleRevision = useCallback((version: number) => {
    setExpandedVersion((current) => (current === version ? null : version));
  }, []);
  const openRelease = useCallback((version: number) => {
    if (onOpenHistoryRelease) {
      onOpenHistoryRelease(version, table, hash);
      return;
    }
    window.history.pushState(null, '', `/history/${version}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
  }, [hash, onOpenHistoryRelease, table]);

  const definitionName = (currentData.displayProperties as { name?: unknown } | undefined)?.name;
  const filenameStem = `${typeof definitionName === 'string' && definitionName.trim()
    ? definitionName
    : getShortTableName(table)}-${hash >>> 0}`;

  const query = filter.trim().toLowerCase();
  const visibleRevisions = useMemo(() => {
    if (!result) return [];
    return effectiveRevisions.filter((revision) => {
      if (!query) return true;
      return (revision.d ?? []).some((op) => op[1].toLowerCase().includes(query));
    });
  }, [effectiveRevisions, query, result]);

  const newestFirstVersions = useMemo(
    () => [...effectiveVersions].sort((a, b) => b.i - a.i),
    [effectiveVersions],
  );
  const compareOptions = useMemo(
    () => [
      {
        value: CURRENT_VERSION,
        label: selectedVersionIndex === null ? 'Current live' : 'Selected version',
        keywords: selectedVersionIndex === null
          ? 'current live'
          : `current selected archived${selectedVersionDate ? ` ${formatDate(selectedVersionDate)}` : ''}`,
      },
      ...newestFirstVersions.map((version) => ({
        value: String(version.i),
        label: versionOptionLabel(version),
        keywords: [
          formatDate(version.date),
          version.date,
          version.version ?? '',
          version.id,
          version.i,
          manifestReleaseSearchTerms(version.date),
          manifestPatchNoteSearchTerms(version.date),
        ].join(' '),
      })),
    ],
    [newestFirstVersions, selectedVersionDate, selectedVersionIndex],
  );

  const compareSnapshots = useMemo(() => {
    if (isLite || view !== 'compare' || !result?.available || !fromVersion) {
      return { from: null, to: null };
    }
    return {
      from: fromVersion === CURRENT_VERSION ? currentData : getSnapshot(Number(fromVersion)),
      to: toVersion === CURRENT_VERSION ? currentData : getSnapshot(Number(toVersion)),
    };
  }, [currentData, fromVersion, getSnapshot, isLite, result, toVersion, view]);
  const compareModeToggle = (
    <ModeButtons
      value={compareMode}
      options={COMPARE_MODES}
      label="Compare display mode"
      onChange={setCompareMode}
    />
  );

  const effectiveFromVersion = fromVersion || CURRENT_VERSION;
  const canSwapVersions =
    Boolean(effectiveFromVersion) &&
    Boolean(toVersion) &&
    effectiveFromVersion !== toVersion;
  const swapVersions = (): void => {
    if (!canSwapVersions) return;
    setFromVersion(toVersion);
    setToVersion(effectiveFromVersion);
  };

  if (!result) {
    return (
      <div className={styles.historyTab} data-inspector-scroll="true">
        <div className={styles.stackGap}>
          <Skeleton height="2rem" />
          <Skeleton height="4rem" />
          <Skeleton height="4rem" />
          <Skeleton height="4rem" />
        </div>
      </div>
    );
  }

  const hasRevisions = effectiveRevisions.length > 0;
  const oldestRevision = effectiveRevisions[effectiveRevisions.length - 1];
  const newestRevision = effectiveRevisions[0];
  const summaryCount = `${effectiveRevisions.length} ${
    effectiveRevisions.length === 1 ? 'update' : 'updates'
  }`;
  const summary =
    oldestRevision && newestRevision
      ? `${summaryCount} · ${formatDate(oldestRevision.version.date, false)} → ${formatDate(
          newestRevision.version.date,
          false,
        )}`
      : 'No recorded updates';
  const compactSummary = oldestRevision && newestRevision ? summaryCount : summary;
  const archiveDateLabel =
    selectedVersionDate !== null
      ? formatDate(selectedVersionDate)
      : selectedVersionIndex !== null
        ? 'the selected version'
        : null;

  return (
    <div className={styles.historyTab} data-inspector-scroll="true">
      <header className={styles.historyHeader}>
        <div className={styles.historyHeaderTop}>
          <p className={styles.historySummary} title={summary}>
            <span className={styles.historySummaryFull}>{summary}</span>
            <span className={styles.historySummaryShort}>{compactSummary}</span>
          </p>
          <ClearSearchInput
            className={styles.historyFilter}
            wrapperClassName={styles.historyFilterWrap}
            value={filter}
            onValueChange={setFilter}
            placeholder="Filter changed fields…"
            aria-label="Filter changed fields"
            clearLabel="Clear history filter"
          />
          <div
            className={styles.historyViewToggle}
            role="group"
            aria-label="History view"
          >
            <button
              type="button"
              className={`${styles.historyViewButton} ${
                view === 'updates' ? styles.historyViewButtonActive : ''
              }`}
              aria-pressed={view === 'updates'}
              onClick={() => setView('updates')}
            >
              Updates
            </button>
            <button
              type="button"
              className={`${styles.historyViewButton} ${
                view === 'compare' ? styles.historyViewButtonActive : ''
              }`}
              aria-pressed={view === 'compare'}
              onClick={() => setView('compare')}
            >
              Compare
            </button>
          </div>
        </div>
      </header>

      {newerLiveRevisionCount > 0 && (
        <p className={styles.historyArchiveNote} role="note">
          {newerLiveRevisionCount} newer{' '}
          {newerLiveRevisionCount === 1 ? 'update' : 'updates'} in Live after{' '}
          {archiveDateLabel ?? 'this version'}.
        </p>
      )}

      {!result.available ? (
        <div className={styles.emptyState}>
          Manifest history is available on the deployed site.
        </div>
      ) : !hasRevisions ? (
        <div className={styles.emptyState}>
          {selectedVersionIndex !== null
            ? `No historical changes recorded for this definition at or before ${
                archiveDateLabel ?? 'this version'
              }.`
            : 'No historical changes recorded for this definition.'}
        </div>
      ) : view === 'updates' ? (
        <div className={styles.historyTimeline}>
          {visibleRevisions.length === 0 ? (
            <div className={styles.emptyState}>No updates match this path filter.</div>
          ) : (
            visibleRevisions.map((revision, index) => {
              const nextOlder = visibleRevisions[index + 1];
              const hasGapAfter =
                nextOlder && gapExists(effectiveVersions, nextOlder.v, revision.v);
              const hasGapBeforeFirst =
                !nextOlder &&
                oldestRevision &&
                revision.v === oldestRevision.v &&
                effectiveVersions.some(
                  (version) => version.gapBefore && version.i <= oldestRevision.v,
                );
              return (
                <div className={styles.historyTimelineEntry} key={revision.v}>
                  <RevisionCard
                    table={table}
                    revision={revision}
                    expanded={expandedVersion === revision.v}
                    onToggle={toggleRevision}
                    filter={filter}
                    resolvedRefs={resolvedRefs}
                    imageScaling={imageScaling}
                    onNavigateRef={onNavigateRef}
                    onCopy={onCopy}
                    getSnapshotPair={getSnapshotPair}
                    isLite={isLite}
                    filenameStem={filenameStem}
                    onOpenRelease={openRelease}
                  />
                  {(hasGapAfter || hasGapBeforeFirst) && <HistoryGap />}
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className={styles.historyCompare}>
          <div className={styles.historyCompareControls}>
            <label className={styles.historySelectLabel}>
              <span>From</span>
              <Select
                className={styles.historySelect}
                value={effectiveFromVersion}
                onChange={setFromVersion}
                options={compareOptions}
                searchable
                searchPlaceholder="Search versions..."
              />
            </label>
            <button
              type="button"
              className={styles.historySwapButton}
              onClick={swapVersions}
              disabled={!canSwapVersions}
              aria-label="Swap from and to versions"
              title="Swap from and to versions"
            >
              <SwapIcon size={14} />
            </button>
            <label className={styles.historySelectLabel}>
              <span>To</span>
              <Select
                className={styles.historySelect}
                value={toVersion}
                onChange={setToVersion}
                options={compareOptions}
                searchable
                searchPlaceholder="Search versions..."
              />
            </label>
          </div>
          {isLite ? (
            <p className={styles.historyDiffNote} role="status">{WAITING_FOR_FULL_DEFINITION}</p>
          ) : compareMode === 'diff' ? (
            <JsonDiffView
              before={compareSnapshots.from}
              after={compareSnapshots.to}
              filter={filter}
              onCopy={onCopy}
              downloadFilename={`${filenameStem}-${toVersion === CURRENT_VERSION ? 'current' : `rev-${toVersion}`}.json`}
              toolbarLeading={compareModeToggle}
            />
          ) : (
            <SnapshotFormatted
              table={table}
              snapshot={compareSnapshots.to}
              diffBefore={compareSnapshots.from}
              toolbarLeading={compareModeToggle}
              resolvedRefs={resolvedRefs}
              imageScaling={imageScaling}
              onNavigateRef={onNavigateRef}
              onCopy={onCopy}
            />
          )}
        </div>
      )}
    </div>
  );
});
