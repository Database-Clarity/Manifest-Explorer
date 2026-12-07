import { useMemo, type ReactNode } from 'react';
import type { HistoryVersionMeta } from '../../manifest/history';
import {
  describeManifestVersion,
  findVersionByIndex,
  formatManifestVersionDate,
  hasFullArchiveManifest,
  sortVersionsNewestFirst,
} from '../../manifest/versionOptions';
import { Select, type SelectOption, type SelectSection } from '../../ui/Select';
import { ClockIcon } from '../../ui/Icons';
import styles from './ManifestVersionControl.module.scss';

const LIVE_VALUE = 'live';

export interface ManifestVersionControlProps {
  /** Archived manifest pinned by the explorer; `null` is the Live manifest. */
  selectedVersionIndex: number | null;
  /** Loaded archive index, or `null` while it has not been requested yet. */
  versions: readonly HistoryVersionMeta[] | null;
  versionsLoading: boolean;
  versionsError: string | null;
  /** Date of the selected archive version, used before the index finishes loading. */
  activeVersionDate?: string | null;
  /** Bungie build string of the selected archive version, when known. */
  activeVersionBuild?: string | null;
  /** Current Live build, shown as the Live option's quiet subtitle. */
  liveBuildVersion?: string;
  /** True while a version switch is booting (or settling) in the worker. */
  switching?: boolean;
  variant?: 'desktop' | 'compact';
  className?: string;
  onSelect: (versionIndex: number | null) => void;
  /** Called the first time the popup opens so callers can lazy-load the index. */
  onOpen: () => void;
  onRetry: () => void;
}

function compactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) {
    const short = (value / 1000).toFixed(1);
    return `${short.endsWith('.0') ? short.slice(0, -2) : short}k`;
  }
  return String(Math.round(value));
}

/**
 * Header manifest-version switcher.
 *
 * The closed trigger stays a single compact row aligned with the Locale select
 * and the icon buttons. The popup mirrors the History page's version rows
 * (bold date, release/patch pills, `+a ~m -r` counts, monospace build) and
 * marks pre-February-2020 diff-only captures as disabled instead of pretending
 * they can boot a full Explorer manifest.
 */
export function ManifestVersionControl({
  selectedVersionIndex,
  versions,
  versionsLoading,
  versionsError,
  activeVersionDate,
  activeVersionBuild,
  liveBuildVersion,
  switching = false,
  variant = 'desktop',
  className,
  onSelect,
  onOpen,
  onRetry,
}: ManifestVersionControlProps): ReactNode {
  const archived = selectedVersionIndex !== null;
  const compact = variant === 'compact';

  const activeVersion = useMemo(
    () =>
      selectedVersionIndex !== null && versions
        ? findVersionByIndex(versions, selectedVersionIndex)
        : undefined,
    [selectedVersionIndex, versions],
  );
  const activeSummary = useMemo(
    () => (activeVersion ? describeManifestVersion(activeVersion) : null),
    [activeVersion],
  );

  const resolvedDate = activeSummary?.date ?? activeVersionDate ?? null;
  const fullDateLabel = resolvedDate ? formatManifestVersionDate(resolvedDate) : null;
  const shortDateLabel = resolvedDate ? formatManifestVersionDate(resolvedDate, 'short') : null;
  const buildLabel = activeSummary?.buildVersion ?? activeVersionBuild ?? null;

  const triggerText = archived
    ? shortDateLabel ?? 'Archived'
    : 'Live';
  const triggerTitle = archived
    ? [
        'Manifest version',
        fullDateLabel ?? `index ${selectedVersionIndex}`,
        activeSummary?.releaseLabel ?? null,
        buildLabel ? `build ${buildLabel}` : null,
        'archived',
      ]
        .filter(Boolean)
        .join(' · ')
    : `Manifest version · Live${liveBuildVersion ? ` · build ${liveBuildVersion}` : ''}`;
  const triggerAriaLabel = archived
    ? `${triggerTitle}. Choose a different manifest version.`
    : `${triggerTitle}. Choose an archived manifest version.`;

  const sections = useMemo<readonly SelectSection<string>[]>(() => {
    const liveOption: SelectOption<string> = {
      value: LIVE_VALUE,
      label: 'Live',
      keywords: ['live', 'current', 'latest', liveBuildVersion ?? ''].join(' '),
      renderOption: (_option, state) => (
        <span className={styles.optionBody}>
          <span className={styles.optionTop}>
            <span className={styles.liveDot} aria-hidden="true" />
            <span className={styles.optionTitle}>Live</span>
            {state.current && <span className={styles.currentBadge}>Current</span>}
          </span>
          <span className={styles.optionSubtitle}>
            Latest Bungie manifest
            {liveBuildVersion ? (
              <span className={styles.optionBuild}> · {liveBuildVersion}</span>
            ) : null}
          </span>
        </span>
      ),
    };

    const result: SelectSection<string>[] = [{ label: 'Current', options: [liveOption] }];

    if (versions && versions.length > 0) {
      const options = sortVersionsNewestFirst(versions).map((version) => {
        const summary = describeManifestVersion(version);
        const fullManifest = summary.hasFullManifest && hasFullArchiveManifest(version);
        return {
          value: String(summary.index),
          label: [summary.fullDateLabel, summary.buildVersion]
            .filter(Boolean)
            .join(' · '),
          keywords: summary.keywords,
          disabled: !fullManifest,
          renderOption: () => (
            <span
              className={styles.optionBody}
              data-diff-only={fullManifest ? undefined : 'true'}
            >
              <span className={styles.optionTop}>
                <span className={styles.optionDate}>{summary.fullDateLabel}</span>
                {summary.releaseLabel && (
                  <span className={styles.releasePill}>{summary.releaseLabel}</span>
                )}
                {summary.patchNoteLabel && (
                  <span className={styles.patchPill}>{summary.patchNoteLabel}</span>
                )}
                {!fullManifest && <span className={styles.diffOnlyPill}>Diff only</span>}
                <span className={styles.counts}>
                  {summary.counts.a > 0 && (
                    <span className={styles.countAdded}>+{compactCount(summary.counts.a)}</span>
                  )}
                  {summary.counts.m > 0 && (
                    <span className={styles.countModified}>~{compactCount(summary.counts.m)}</span>
                  )}
                  {summary.counts.r > 0 && (
                    <span className={styles.countRemoved}>-{compactCount(summary.counts.r)}</span>
                  )}
                </span>
              </span>
              <span className={styles.optionBuild}>{summary.buildVersion}</span>
            </span>
          ),
        } satisfies SelectOption<string>;
      });
      result.push({ label: 'Archived manifests', options });
    } else if (versionsLoading) {
      result.push({
        label: 'Archived manifests',
        options: [
          {
            value: 'loading',
            label: 'Loading archived versions…',
            disabled: true,
            renderOption: () => (
              <span className={styles.optionLoading} role="status">
                <span className={styles.spinner} aria-hidden="true" />
                Loading archived versions…
              </span>
            ),
          },
        ],
      });
    }

    return result;
  }, [liveBuildVersion, versions, versionsLoading]);

  const popupFooter = versionsError ? (
    <div className={styles.popupState}>
      <span className={styles.popupError}>
        Couldn&apos;t load archived manifest versions.
      </span>
      <button type="button" className={styles.retry} onClick={onRetry}>
        Retry
      </button>
    </div>
  ) : null;

  return (
    <Select<string>
      id={compact ? 'manifest-version-compact' : 'manifest-version'}
      className={[
        styles.trigger,
        compact ? styles.compactTrigger : styles.desktopTrigger,
        archived ? styles.triggerArchived : styles.triggerLive,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      popupClassName={styles.popup}
      align="end"
      minPopupWidth="34rem"
      maxPopupWidth="34rem"
      value={archived ? String(selectedVersionIndex) : LIVE_VALUE}
      sections={sections}
      searchable
      searchPlaceholder="Search date, release, patch, or build…"
      emptySearchText="No matching manifest versions"
      popupFooter={popupFooter}
      onChange={(value) => {
        if (value === LIVE_VALUE) {
          onSelect(null);
          return;
        }
        const index = Number(value);
        if (Number.isSafeInteger(index)) onSelect(index);
      }}
      onOpenChange={(open) => {
        if (open) onOpen();
      }}
      displayLabel={
        <span className={styles.triggerLabel} data-archived={archived || undefined}>
          <span className={styles.iconWrap} aria-hidden="true">
            <ClockIcon size={compact ? 15 : 13} className={styles.icon} />
            {archived && <span className={styles.archiveDot} />}
          </span>
          <span className={styles.labelText}>{triggerText}</span>
          {switching && <span className={styles.spinner} aria-hidden="true" />}
        </span>
      }
      aria-label={triggerAriaLabel}
      title={triggerTitle}
    />
  );
}
