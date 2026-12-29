import { describe, expect, it } from 'vitest';
import type { DefinitionUsageGroup } from '../../../../types/manifest';
import { toUsageGroups } from '../viewModel';

const ACTIVITY = 'DestinyActivityDefinition';
const REWARD = 'rewards[].rewardItems[].itemHash';
const COST = 'insertionPoints[].itemHash';

function group(
  total: number,
  fields: DefinitionUsageGroup['fields'],
  entryFields: string[],
): DefinitionUsageGroup {
  return {
    key: ACTIVITY,
    total,
    fields,
    entries: entryFields.map((field, index) => ({
      table: ACTIVITY,
      hash: index + 1,
      name: `Activity ${index + 1}`,
      subtitle: '',
      field,
    })),
  };
}

describe('toUsageGroups', () => {
  it('names the field once above a long list and in each row of a short one', () => {
    const long = toUsageGroups([group(4, [{ path: REWARD, total: 4 }], [REWARD, REWARD])])[0]!;
    expect(long.fields).toEqual([{ path: REWARD, total: 4 }]);
    expect(long.rows.every((row) => row.field === undefined && row.path === REWARD)).toBe(true);

    const short = toUsageGroups([group(2, [{ path: REWARD, total: 2 }], [REWARD, REWARD])])[0]!;
    expect(short.fields).toEqual([]);
    expect(short.rows.map((row) => row.field)).toEqual([REWARD, REWARD]);
  });

  it('marks only the rows of a long list that use another field than most', () => {
    const fields = [{ path: REWARD, total: 700 }, { path: COST, total: 3 }];
    const mixed = toUsageGroups([group(703, fields, [REWARD, COST])])[0]!;
    expect(mixed.fields).toEqual(fields);
    expect(mixed.rows.map((row) => row.field)).toEqual([undefined, COST]);
  });
});
