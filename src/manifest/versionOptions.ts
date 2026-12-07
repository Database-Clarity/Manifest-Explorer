import type { HistoryVersionCounts, HistoryVersionMeta } from './history';
import { manifestPatchNoteSearchTerms, resolveManifestPatchNote } from '../data/manifestPatchNotes';
import { manifestReleaseSearchTerms, resolveManifestReleaseName } from '../data/manifestReleases';

/**
 * Matches the UUID-shaped snapshot IDs stored for every full-archive manifest
 * version (including index 99). The 99 pre-February-2020 diff-only sqlite
 * captures use plain, non-UUID IDs, so this test reliably separates versions
 * that can serve a complete manifest from versions that cannot.
 */
export const ARCHIVE_VERSION_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hasFullArchiveManifest(version: Pick<HistoryVersionMeta, 'id'>): boolean {
  return ARCHIVE_VERSION_UUID_RE.test(version.id);
}

const MONTH_LABELS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export type ManifestVersionDateStyle = 'full' | 'short';

/**
 * Format an archive version's UTC date without ever letting the local timezone
 * shift the calendar day (all parts are read in UTC, mirroring the history
 * page's `Intl.DateTimeFormat(..., { timeZone: 'UTC' })` labels).
 *
 * - `full` (default): `Oct 20, 2026`
 * - `short`: `Oct 20` when the release is in the current year, otherwise
 *   `Oct 20 '26` — compact enough for narrow headers and mobile status bars.
 */
export function formatManifestVersionDate(
  date: string,
  style: ManifestVersionDateStyle = 'full',
): string {
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return date;
  const month = MONTH_LABELS[parsed.getUTCMonth()] ?? '';
  const day = parsed.getUTCDate();
  const year = parsed.getUTCFullYear();
  if (style === 'short') {
    if (year === new Date().getUTCFullYear()) return `${month} ${day}`;
    return `${month} ${day} '${String(year % 100).padStart(2, '0')}`;
  }
  return `${month} ${day}, ${year}`;
}

/** Resolved add/modify/remove totals shown by the version picker rows. */
export type ManifestVersionCounts = Pick<HistoryVersionCounts, 'a' | 'm' | 'r'>;

/**
 * Everything the explorer needs to render one archived manifest version:
 * labels, release/patch-note metadata, change counts, and search keywords.
 * Mirrors how `ManifestHistoryPage` builds its version options.
 */
export interface ManifestVersionSummary {
  index: number;
  id: string;
  date: string;
  /** Full UTC label, e.g. `Oct 20, 2026`. */
  fullDateLabel: string;
  /** Compact UTC label, e.g. `Oct 20` / `Oct 20 '26`. */
  shortDateLabel: string;
  /** Bungie build string, falling back to the snapshot ID. */
  buildVersion: string;
  /** Expansion, episode, or season launched on this date, if any. */
  releaseLabel: string | null;
  /** Official Bungie patch-note label, if any. */
  patchNoteLabel: string | null;
  patchNoteUrl: string | null;
  /** Resolved add/mod/rem counts (legacy totals included). */
  counts: ManifestVersionCounts;
  /** True when this archive version ships a full manifest snapshot. */
  hasFullManifest: boolean;
  /** Space-joined search terms for the version picker, same as the history page. */
  keywords: string;
}

export function describeManifestVersion(version: HistoryVersionMeta): ManifestVersionSummary {
  const patchNote = resolveManifestPatchNote(version.date);
  const fullDateLabel = formatManifestVersionDate(version.date);
  return {
    index: version.i,
    id: version.id,
    date: version.date,
    fullDateLabel,
    shortDateLabel: formatManifestVersionDate(version.date, 'short'),
    buildVersion: version.version ?? version.id,
    releaseLabel: resolveManifestReleaseName(version.date),
    patchNoteLabel: patchNote?.label ?? null,
    patchNoteUrl: patchNote?.url ?? null,
    counts: {
      a: version.counts?.a ?? version.added ?? 0,
      m: version.counts?.m ?? version.modified ?? 0,
      r: version.counts?.r ?? version.removed ?? 0,
    },
    hasFullManifest: hasFullArchiveManifest(version),
    keywords: [
      fullDateLabel,
      version.date,
      version.version ?? '',
      version.id,
      version.i,
      manifestReleaseSearchTerms(version.date),
      manifestPatchNoteSearchTerms(version.date),
    ].join(' '),
  };
}

/** Return versions newest first (descending `i`), leaving the input untouched. */
export function sortVersionsNewestFirst(
  versions: readonly HistoryVersionMeta[],
): HistoryVersionMeta[] {
  return [...versions].sort((a, b) => b.i - a.i);
}

export function findVersionByIndex(
  versions: readonly HistoryVersionMeta[],
  index: number,
): HistoryVersionMeta | undefined {
  return versions.find((version) => version.i === index);
}

/**
 * Parse a strict non-negative integer version index from a hash-URL parameter.
 * Anything that is not exactly a decimal integer (`''`, `'abc'`, `'-1'`,
 * `'1.5'`, `'live'`, or values beyond the safe integer range) is rejected as
 * `null` so callers fall back to the Live manifest.
 */
export function parseVersionIndexParam(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    return null;
  }
  const value = Number.parseInt(raw, 10);
  return Number.isSafeInteger(value) ? value : null;
}
