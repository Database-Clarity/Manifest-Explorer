import { describe, expect, it } from 'vitest';
import type { HistoryVersionMeta } from '../history';
import {
  ARCHIVE_VERSION_UUID_RE,
  describeManifestVersion,
  findVersionByIndex,
  formatManifestVersionDate,
  hasFullArchiveManifest,
  parseVersionIndexParam,
  sortVersionsNewestFirst,
} from '../versionOptions';

function makeVersion(
  overrides: Partial<HistoryVersionMeta> & Pick<HistoryVersionMeta, 'i'>,
): HistoryVersionMeta {
  return {
    id: `sqlite-${overrides.i}`,
    date: '2024-01-02T00:00:00.000Z',
    source: 'sqlite',
    ...overrides,
  };
}

describe('hasFullArchiveManifest', () => {
  it('accepts UUID-shaped full-archive snapshot IDs', () => {
    expect(hasFullArchiveManifest({ id: 'a1b2c3d4-e5f6-4789-a012-3456789abcde' })).toBe(true);
    expect(ARCHIVE_VERSION_UUID_RE.test('A1B2C3D4-E5F6-4789-A012-3456789ABCDE')).toBe(true);
  });

  it('rejects the pre-2020 diff-only sqlite capture IDs', () => {
    expect(hasFullArchiveManifest({ id: 'v-4' })).toBe(false);
    expect(hasFullArchiveManifest({ id: '2024-01-02-sqlite' })).toBe(false);
    // Missing separators, trailing junk, and empty strings are not snapshots.
    expect(hasFullArchiveManifest({ id: 'a1b2c3d4e5f64789a0123456789abcde' })).toBe(false);
    expect(hasFullArchiveManifest({ id: 'a1b2c3d4-e5f6-4789-a012-3456789abcdeX' })).toBe(false);
    expect(hasFullArchiveManifest({ id: '' })).toBe(false);
  });
});

describe('parseVersionIndexParam', () => {
  it('parses strict non-negative integer strings', () => {
    expect(parseVersionIndexParam('200')).toBe(200);
    expect(parseVersionIndexParam('0')).toBe(0);
    expect(parseVersionIndexParam('007')).toBe(7);
    expect(parseVersionIndexParam('8675309')).toBe(8675309);
  });

  it('rejects empty, negative, fractional, and garbage values', () => {
    expect(parseVersionIndexParam('')).toBeNull();
    expect(parseVersionIndexParam(null)).toBeNull();
    expect(parseVersionIndexParam(undefined)).toBeNull();
    expect(parseVersionIndexParam('abc')).toBeNull();
    expect(parseVersionIndexParam('live')).toBeNull();
    expect(parseVersionIndexParam('-1')).toBeNull();
    expect(parseVersionIndexParam('+2')).toBeNull();
    expect(parseVersionIndexParam(' 200')).toBeNull();
    expect(parseVersionIndexParam('1.5')).toBeNull();
    expect(parseVersionIndexParam('99999999999999999999')).toBeNull();
  });
});

describe('formatManifestVersionDate', () => {
  it('formats full labels in UTC so local timezones cannot shift the day', () => {
    expect(formatManifestVersionDate('2026-10-20T17:42:00.000Z')).toBe('Oct 20, 2026');
    expect(formatManifestVersionDate('2024-06-04')).toBe('Jun 4, 2024');
    // Midnight-adjacent UTC timestamps must keep their UTC calendar date.
    expect(formatManifestVersionDate('2026-01-01T00:30:00.000Z')).toBe('Jan 1, 2026');
    expect(formatManifestVersionDate('2025-12-31T23:30:00.000Z')).toBe('Dec 31, 2025');
  });

  it('returns the raw input for unparseable dates', () => {
    expect(formatManifestVersionDate('not-a-date')).toBe('not-a-date');
  });

  it('renders compact short labels, dropping the current year', () => {
    const currentYear = new Date().getUTCFullYear();
    expect(formatManifestVersionDate(`${currentYear}-10-20T00:00:00.000Z`, 'short')).toBe('Oct 20');
    // 2017 can never be the current year for this archive.
    expect(formatManifestVersionDate('2017-10-20T00:00:00.000Z', 'short')).toBe("Oct 20 '17");
  });
});

describe('describeManifestVersion', () => {
  it('resolves release names, patch notes, and search keywords like the history page', () => {
    const summary = describeManifestVersion(
      makeVersion({
        i: 222,
        id: 'a1b2c3d4-e5f6-4789-a012-3456789abcde',
        version: '8.0.0.1',
        date: '2024-06-04T17:00:00.000Z',
        counts: { a: 1200, m: 300, r: 40, u: 5, c: 2 },
      }),
    );

    expect(summary).toMatchObject({
      index: 222,
      id: 'a1b2c3d4-e5f6-4789-a012-3456789abcde',
      date: '2024-06-04T17:00:00.000Z',
      fullDateLabel: 'Jun 4, 2024',
      buildVersion: '8.0.0.1',
      releaseLabel: 'The Final Shape',
      patchNoteLabel: 'Update 8.0.0.1',
      patchNoteUrl: 'https://www.bungie.net/7/en/News/Article/destiny_2_update_8_0_0_1',
      hasFullManifest: true,
    });
    expect(summary.counts).toEqual({ a: 1200, m: 300, r: 40 });
    const currentYear = new Date().getUTCFullYear();
    expect(summary.shortDateLabel).toBe(currentYear === 2024 ? 'Jun 4' : "Jun 4 '24");
    expect(summary.keywords).toContain('The Final Shape');
    expect(summary.keywords).toContain('Update 8.0.0.1');
    expect(summary.keywords).toContain('8.0.0.1');
    expect(summary.keywords).toContain('222');
    expect(summary.keywords).toContain('Jun 4, 2024');
  });

  it('falls back to legacy totals and leaves missing metadata null', () => {
    const summary = describeManifestVersion(
      makeVersion({
        i: 1,
        id: 'legacy-sqlite-diff',
        date: '2017-09-14T00:00:00.000Z',
        added: 10,
        modified: 3,
        removed: 1,
      }),
    );

    expect(summary.buildVersion).toBe('legacy-sqlite-diff');
    expect(summary.releaseLabel).toBeNull();
    expect(summary.patchNoteLabel).toBeNull();
    expect(summary.patchNoteUrl).toBeNull();
    expect(summary.hasFullManifest).toBe(false);
    expect(summary.counts).toEqual({ a: 10, m: 3, r: 1 });

    const bare = describeManifestVersion(makeVersion({ i: 2, date: '2017-09-21T00:00:00.000Z' }));
    expect(bare.counts).toEqual({ a: 0, m: 0, r: 0 });
    expect(bare.hasFullManifest).toBe(false);
  });
});

describe('sortVersionsNewestFirst', () => {
  it('sorts descending by version index without mutating the input', () => {
    const versions = [makeVersion({ i: 1 }), makeVersion({ i: 3 }), makeVersion({ i: 2 })];
    const sorted = sortVersionsNewestFirst(versions);
    expect(sorted.map((version) => version.i)).toEqual([3, 2, 1]);
    expect(versions.map((version) => version.i)).toEqual([1, 3, 2]);
    expect(sorted[0]).toBe(versions[1]);
  });

  it('keeps ties, singleton, and empty inputs stable', () => {
    expect(sortVersionsNewestFirst([])).toEqual([]);
    expect(sortVersionsNewestFirst([makeVersion({ i: 9 })]).map((v) => v.i)).toEqual([9]);
    const tied = [makeVersion({ i: 5, id: 'a' }), makeVersion({ i: 5, id: 'b' })];
    expect(sortVersionsNewestFirst(tied).map((version) => version.id)).toEqual(['a', 'b']);
  });
});

describe('findVersionByIndex', () => {
  it('finds versions by their release index', () => {
    const target = makeVersion({ i: 7 });
    const versions = [makeVersion({ i: 1 }), target, makeVersion({ i: 12 })];
    expect(findVersionByIndex(versions, 7)).toBe(target);
    expect(findVersionByIndex(versions, 8)).toBeUndefined();
    expect(findVersionByIndex([], 0)).toBeUndefined();
  });
});
