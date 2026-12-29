import { describe, expect, it } from 'vitest';
import {
  createReferencePostings,
  findReferences,
  isReferenceIndex,
  locateField,
  type ReferenceIndex,
} from '../referenceIndex';

const TARGET = 0xf000_0001;

const listsOf = (index: ReferenceIndex, target: number): [string, number[]][] =>
  findReferences(index, target).map(({ field, sources }) => [field, [...sources]]);

describe('reference index', () => {
  it('keeps one list per field and reads signed hashes as unsigned', () => {
    const references = createReferencePostings();
    references.add(10, { rewards: [{ itemHash: TARGET }, { itemHash: TARGET | 0 }] });
    references.add(3, { stats: { stats: { 7: { statHash: TARGET } } }, rewards: [{ itemHash: TARGET }] });
    const index = references.pack();
    expect(listsOf(index, TARGET)).toEqual([
      ['rewards[].itemHash', [10, 3]],
      ['stats.stats{}.statHash', [3]],
    ]);
    expect(listsOf(index, TARGET + 1)).toEqual([]);
    expect(listsOf(index, TARGET - 1)).toEqual([]);
  });

  it('files small numbers under their field only when its name says hash', () => {
    const definition = { index: 669, hash: 5, reusablePlugSetHash: 669, itemCategoryHashes: [1, 669], tier: 5 };
    const all = createReferencePostings();
    all.add(5, definition);
    expect(listsOf(all.pack(), 669)).toEqual([
      ['', [5]],
      ['reusablePlugSetHash', [5]],
      ['itemCategoryHashes[]', [5]],
    ]);
    // The entry's own hash is not a reference; the tier of 5 is just a number.
    expect(listsOf(all.pack(), 5)).toEqual([['', [5]]]);

    const links = createReferencePostings({ linksOnly: true });
    links.add(5, definition);
    links.addField(5, 'displayProperties.iconHash', TARGET);
    expect(listsOf(links.pack(), 669).map(([field]) => field)).toEqual([
      'reusablePlugSetHash',
      'itemCategoryHashes[]',
    ]);
    expect(listsOf(links.pack(), 5)).toEqual([]);
    expect(listsOf(links.pack(), TARGET)).toEqual([['displayProperties.iconHash', [5]]]);
  });

  it('leaves display text out and survives an empty table', () => {
    const references = createReferencePostings();
    references.add(1, { displayProperties: { iconHash: TARGET }, flavorText: { id: TARGET }, text: 'a' });
    const index = references.pack();
    expect(index.hashes).toHaveLength(0);
    expect(findReferences(index, TARGET)).toEqual([]);
    expect(findReferences(undefined, TARGET)).toEqual([]);
  });

  it('accepts only its own format from storage', () => {
    const references = createReferencePostings();
    references.add(1, { itemHash: TARGET });
    const index = references.pack();
    expect(isReferenceIndex({ ...index })).toBe(true);
    const { hashes, offsets, sources } = index;
    expect(isReferenceIndex({ hashes, offsets, sources })).toBe(false);
    expect(isReferenceIndex(undefined)).toBe(false);
  });
});

describe('locateField', () => {
  it('finds the first place where a field holds the hash', () => {
    const definition = {
      rewards: [{ itemHash: 1 }, { itemHash: TARGET | 0 }],
      stats: { stats: { 7: { statHash: 7 }, 8: { statHash: TARGET } } },
      nested: [[1, 2], [TARGET]],
    };
    expect(locateField(definition, 'rewards[].itemHash', TARGET)).toBe('rewards[1].itemHash');
    expect(locateField(definition, 'stats.stats{}.statHash', TARGET)).toBe('stats.stats.8.statHash');
    expect(locateField(definition, 'nested[][]', TARGET)).toBe('nested[1][0]');
    expect(locateField(definition, 'rewards[].itemHash', 99)).toBeUndefined();
    expect(locateField(definition, 'missing[].itemHash', TARGET)).toBeUndefined();
  });
});
