import { describe, expect, it } from 'vitest';
import { resultDateDisplay } from '../ResultsPane';
import type { SearchResultItem } from '../../types/manifest';

const versionDates = [
  Date.UTC(2020, 0, 1),
  Date.UTC(2021, 0, 1),
  Date.UTC(2022, 0, 1),
];

const item: SearchResultItem = {
  hash: 1,
  table: 'DestinyInventoryItemDefinition',
  name: 'Test',
  subtitle: 'Weapon',
  firstVersionIndex: 0,
  lastVersionIndex: 2,
};

describe('resultDateDisplay in archived manifests', () => {
  it('clamps a later Live update back to the selected archive version', () => {
    const display = resultDateDisplay(item, 'update-desc', versionDates, 1);
    expect(display?.label).toBe('Jan 2021');
    expect(display?.dateTime).toBe(new Date(versionDates[1]!).toISOString());
    expect(display?.title).toContain('as of this archived version');
  });

  it('leaves Live dates untouched', () => {
    const display = resultDateDisplay(item, 'update-desc', versionDates);
    expect(display?.dateTime).toBe(new Date(versionDates[2]!).toISOString());
    expect(display?.title).not.toContain('archived version');
  });

  it('marks entries added after the selected version as absent for release sorting', () => {
    const laterItem: SearchResultItem = {
      ...item,
      firstVersionIndex: 2,
      firstDateInferred: false,
    };
    const display = resultDateDisplay(laterItem, 'release-desc', versionDates, 1);
    expect(display).toEqual({
      label: '—',
      title: 'Not present in this manifest version',
    });
  });
});
