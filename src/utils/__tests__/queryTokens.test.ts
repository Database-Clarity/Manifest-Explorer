import { describe, expect, it } from 'vitest';
import {
  clearQueryFilterTokens,
  clearQueryTableTerms,
  countQueryFilterTokens,
  filterGroupIdForToken,
  hasQueryToken,
  readQueryTokens,
  toggleQueryToken,
  toggleQueryTokenInGroup,
} from '../queryTokens';

const damage = (query: string, token: string): string =>
  toggleQueryTokenInGroup(query, token, 'damage');
const tier = (query: string, token: string): string =>
  toggleQueryTokenInGroup(query, token, 'tier');
const category = (query: string, token: string): string =>
  toggleQueryTokenInGroup(query, token, 'category');

describe('readQueryTokens', () => {
  it('reuses normalized positive membership and reports typed table terms', () => {
    const tokens = readQueryTokens('(t:perk or table:stat) not (table:lore or dmg:arc) Damage:Solar');
    expect(tokens.count).toBe(5);
    expect(tokens.has('table:PERK')).toBe(true);
    expect(tokens.has('element:solar')).toBe(true);
    expect(tokens.has('element:arc')).toBe(false);
    expect(tokens.tableTerms).toEqual(['t:perk', 'table:stat', 'not table:lore']);
  });

  it('clears only typed table terms and keeps the remaining Boolean filters', () => {
    expect(clearQueryTableTerms('weapon (table:stat or t:perk) and (tier:exotic or -is:enhanced)'))
      .toBe('weapon and (tier:exotic or -is:enhanced)');
    expect(clearQueryTableTerms('weapon -(table:stat or tier:exotic)'))
      .toBe('weapon -(tier:exotic)');
  });
});

describe('toggleQueryTokenInGroup — adding chips', () => {
  it('writes a bare token for the first chip in a category', () => {
    expect(damage('', 'damage:solar')).toBe('damage:solar');
    expect(damage('tier:exotic', 'damage:solar')).toBe('tier:exotic damage:solar');
  });

  it('replaces a lone category token with a parenthesized OR group', () => {
    expect(damage('damage:solar', 'damage:arc')).toBe('(damage:solar or damage:arc)');
    expect(damage('tier:exotic damage:solar', 'damage:arc')).toBe(
      'tier:exotic (damage:solar or damage:arc)',
    );
  });

  it('extends an existing OR group with a third chip', () => {
    expect(damage('(damage:solar or damage:arc)', 'damage:void')).toBe(
      '(damage:solar or damage:arc or damage:void)',
    );
    expect(damage('tier:exotic (damage:solar or damage:arc)', 'damage:void')).toBe(
      'tier:exotic (damage:solar or damage:arc or damage:void)',
    );
  });

  it('ANDs other categories alongside the OR group', () => {
    expect(tier('(damage:solar or damage:arc) tier:exotic', 'tier:legendary')).toBe(
      '(damage:solar or damage:arc) (tier:exotic or tier:legendary)',
    );
    expect(toggleQueryTokenInGroup('tier:exotic damage:solar', 'is:enhanced', 'highlights')).toBe(
      'tier:exotic damage:solar is:enhanced',
    );
  });

  it('keeps ammo and slot as separate categories', () => {
    expect(toggleQueryTokenInGroup('ammo:special slot:energy', 'slot:power', 'slot')).toBe(
      'ammo:special (slot:energy or slot:power)',
    );
    expect(toggleQueryTokenInGroup('ammo:special', 'slot:energy', 'slot')).toBe(
      'ammo:special slot:energy',
    );
  });

  it('groups scattered bare tokens from one category without touching other terms', () => {
    expect(damage('damage:solar damage:arc', 'damage:void')).toBe(
      '(damage:solar or damage:arc or damage:void)',
    );
    expect(damage('damage:solar or damage:arc', 'damage:void')).toBe(
      '(damage:solar or damage:arc or damage:void)',
    );
    expect(damage('tier:exotic damage:solar damage:arc', 'damage:void')).toBe(
      'tier:exotic (damage:solar or damage:arc or damage:void)',
    );
  });

  it('joins bare and grouped chips of one category into a single OR group', () => {
    expect(damage('damage:solar (damage:arc or damage:void)', 'damage:stasis')).toBe(
      '(damage:solar or damage:arc or damage:void or damage:stasis)',
    );
  });

  it('does not treat negated category tokens as chips to join', () => {
    expect(damage('-damage:solar tier:exotic', 'damage:arc')).toBe(
      '-damage:solar tier:exotic damage:arc',
    );
  });

  it('reuses a dangling trailing operator inside a group', () => {
    expect(damage('(damage:solar or)', 'damage:arc')).toBe('(damage:solar or damage:arc)');
  });

  it('preserves free text while editing groups', () => {
    expect(damage('Gjallarhorn damage:solar', 'damage:arc')).toBe(
      'Gjallarhorn (damage:solar or damage:arc)',
    );
  });
});

describe('toggleQueryTokenInGroup — removing chips', () => {
  it('removes a standalone token cleanly', () => {
    expect(damage('damage:solar', 'damage:solar')).toBe('');
    expect(damage('tier:exotic damage:solar', 'damage:solar')).toBe('tier:exotic');
  });

  it('unwraps a two-item OR group back to a bare token', () => {
    expect(damage('(damage:solar or damage:arc)', 'damage:arc')).toBe('damage:solar');
    expect(damage('tier:exotic (damage:solar or damage:arc)', 'damage:arc')).toBe(
      'tier:exotic damage:solar',
    );
  });

  it('keeps parentheses when three or more chips remain', () => {
    expect(damage('(damage:solar or damage:arc or damage:void)', 'damage:arc')).toBe(
      '(damage:solar or damage:void)',
    );
  });

  it('removes the whole group with its last chip', () => {
    expect(damage('(damage:solar or damage:arc) tier:exotic', 'damage:arc')).toBe(
      'damage:solar tier:exotic',
    );
    expect(damage('damage:solar tier:exotic', 'damage:solar')).toBe('tier:exotic');
  });

  it('removes every duplicate occurrence', () => {
    expect(damage('damage:solar (damage:solar or damage:arc)', 'damage:solar')).toBe('damage:arc');
  });

  it('drops a dangling operator when the first chip is removed', () => {
    expect(damage('damage:solar or tier:exotic', 'damage:solar')).toBe('tier:exotic');
    expect(damage('tier:exotic and damage:solar', 'damage:solar')).toBe('tier:exotic');
  });

  it('treats a negated token as off and adds a positive copy', () => {
    expect(damage('not damage:solar tier:exotic', 'damage:solar')).toBe(
      'not damage:solar tier:exotic damage:solar',
    );
  });

  it('leaves other categories and their groups untouched', () => {
    expect(
      damage('(tier:exotic or tier:legendary) damage:solar', 'damage:solar'),
    ).toBe('(tier:exotic or tier:legendary)');
  });
});

describe('quoted category tokens', () => {
  it('adds and ORs quoted values', () => {
    expect(category('', 'cat:"Hand Cannon"')).toBe('cat:"Hand Cannon"');
    expect(category('cat:"Hand Cannon"', 'cat:"Pulse Rifle"')).toBe(
      '(cat:"Hand Cannon" or cat:"Pulse Rifle")',
    );
    expect(category('(cat:"Hand Cannon" or cat:"Pulse Rifle")', 'cat:"Auto Rifle"')).toBe(
      '(cat:"Hand Cannon" or cat:"Pulse Rifle" or cat:"Auto Rifle")',
    );
  });

  it('unwraps a quoted pair back to one token', () => {
    expect(category('(cat:"Hand Cannon" or cat:"Pulse Rifle")', 'cat:"Pulse Rifle"')).toBe(
      'cat:"Hand Cannon"',
    );
  });
});

describe('full chip lifecycle', () => {
  it('builds up and tears down a mixed-category query', () => {
    let query = '';
    query = damage(query, 'damage:solar');
    expect(query).toBe('damage:solar');
    query = damage(query, 'damage:arc');
    expect(query).toBe('(damage:solar or damage:arc)');
    query = damage(query, 'damage:void');
    expect(query).toBe('(damage:solar or damage:arc or damage:void)');
    query = tier(query, 'tier:exotic');
    expect(query).toBe('(damage:solar or damage:arc or damage:void) tier:exotic');
    query = toggleQueryTokenInGroup(query, 'is:enhanced', 'highlights');
    expect(query).toBe('(damage:solar or damage:arc or damage:void) tier:exotic is:enhanced');
    query = damage(query, 'damage:arc');
    expect(query).toBe('(damage:solar or damage:void) tier:exotic is:enhanced');
    query = damage(query, 'damage:void');
    expect(query).toBe('damage:solar tier:exotic is:enhanced');
    query = damage(query, 'damage:solar');
    expect(query).toBe('tier:exotic is:enhanced');
  });
});

describe('hasQueryToken', () => {
  it('recognizes tokens inside parentheses', () => {
    expect(hasQueryToken('(damage:solar or damage:arc) tier:exotic', 'damage:solar')).toBe(true);
    expect(hasQueryToken('(cat:"Hand Cannon" or cat:Weapon)', 'cat:"Hand Cannon"')).toBe(true);
  });

  it('matches case- and quote-insensitively', () => {
    expect(hasQueryToken('Damage:Solar', 'damage:solar')).toBe(true);
    expect(hasQueryToken('cat:Weapon', 'cat:"Weapon"')).toBe(true);
  });

  it('ignores negated tokens', () => {
    expect(hasQueryToken('-damage:solar', 'damage:solar')).toBe(false);
    expect(hasQueryToken('not damage:solar', 'damage:solar')).toBe(false);
    expect(hasQueryToken('-(damage:solar or damage:arc)', 'damage:solar')).toBe(false);
    expect(hasQueryToken('not (damage:solar or damage:arc)', 'damage:solar')).toBe(false);
    expect(hasQueryToken('-tier:exotic damage:solar', 'tier:exotic')).toBe(false);
  });

  it('still sees a positive copy next to a negated one', () => {
    expect(hasQueryToken('-damage:solar damage:solar', 'damage:solar')).toBe(true);
  });
});

describe('countQueryFilterTokens', () => {
  it('counts filters inside parentheses without counting operators', () => {
    expect(countQueryFilterTokens('(damage:solar or damage:arc) tier:exotic')).toBe(3);
    expect(countQueryFilterTokens('(cat:"Hand Cannon" or cat:Weapon)')).toBe(2);
    expect(countQueryFilterTokens('or and not')).toBe(0);
    expect(countQueryFilterTokens('')).toBe(0);
  });

  it('counts negated filters as structured tokens', () => {
    expect(countQueryFilterTokens('not is:ornament')).toBe(1);
    expect(countQueryFilterTokens('-source:eververse')).toBe(1);
    expect(countQueryFilterTokens('-(tier:common or tier:uncommon)')).toBe(2);
  });

  it('leaves free text and bare hashes out of the count', () => {
    expect(countQueryFilterTokens('Gjallarhorn tier:exotic')).toBe(1);
    expect(countQueryFilterTokens('deep:wolfpack 1363886209')).toBe(0);
    expect(countQueryFilterTokens('hash:123 Gjallarhorn')).toBe(1);
  });
});

describe('clearQueryFilterTokens', () => {
  it('strips filters, parens, and operators but keeps free text', () => {
    expect(clearQueryFilterTokens('Gjallarhorn (damage:solar or damage:arc) tier:exotic')).toBe(
      'Gjallarhorn',
    );
    expect(clearQueryFilterTokens('deep:wolfpack -engram tier:exotic damage:solar')).toBe(
      'deep:wolfpack -engram',
    );
    expect(clearQueryFilterTokens('hash:123 Gjallarhorn')).toBe('Gjallarhorn');
    expect(clearQueryFilterTokens('1363886209 Gjallarhorn')).toBe('1363886209 Gjallarhorn');
  });

  it('removes negated filters and their groups', () => {
    expect(clearQueryFilterTokens('-(tier:common or tier:uncommon) Gjallarhorn')).toBe(
      'Gjallarhorn',
    );
    expect(clearQueryFilterTokens('not is:ornament Gjallarhorn')).toBe('Gjallarhorn');
    expect(clearQueryFilterTokens('-source:eververse Gjallarhorn')).toBe('Gjallarhorn');
  });

  it('keeps or between surviving free-text words', () => {
    expect(clearQueryFilterTokens('gjallarhorn or wolfpack tier:exotic')).toBe(
      'gjallarhorn or wolfpack',
    );
  });

  it('keeps parentheses that still hold free text', () => {
    expect(clearQueryFilterTokens('Gjallarhorn (gjaller or damage:solar)')).toBe(
      'Gjallarhorn (gjaller)',
    );
  });

  it('clears an all-filter query to the empty string', () => {
    expect(clearQueryFilterTokens('(damage:solar or damage:arc) is:enhanced')).toBe('');
  });
});

describe('toggleQueryToken (compat signature)', () => {
  it('infers the category from the token key', () => {
    expect(toggleQueryToken('', 'damage:solar')).toBe('damage:solar');
    expect(toggleQueryToken('is:enhanced', 'is:adept')).toBe('(is:enhanced or is:adept)');
    expect(toggleQueryToken('season:latest', 's:26')).toBe('(season:latest or s:26)');
  });

  it('toggles unstructured keys plainly', () => {
    expect(toggleQueryToken('Gjallarhorn', 'table:perk')).toBe('Gjallarhorn table:perk');
    expect(toggleQueryToken('Gjallarhorn table:perk', 'table:perk')).toBe('Gjallarhorn');
  });

  it('honors an explicit category token list', () => {
    const seasons = ['season:latest', 's:26', 'season:heresy'] as const;
    expect(toggleQueryToken('tier:exotic', 's:26', seasons)).toBe('tier:exotic s:26');
    expect(toggleQueryToken('tier:exotic s:26', 'season:heresy', seasons)).toBe(
      'tier:exotic (s:26 or season:heresy)',
    );
    expect(toggleQueryToken('tier:exotic (s:26 or season:heresy)', 's:26', seasons)).toBe(
      'tier:exotic season:heresy',
    );
  });
});

describe('filterGroupIdForToken', () => {
  it('maps every filter key to its category', () => {
    expect(filterGroupIdForToken('is:enhanced')).toBe('highlights');
    expect(filterGroupIdForToken('has:lore')).toBe('highlights');
    expect(filterGroupIdForToken('tier:exotic')).toBe('tier');
    expect(filterGroupIdForToken('rarity:exotic')).toBe('tier');
    expect(filterGroupIdForToken('damage:solar')).toBe('damage');
    expect(filterGroupIdForToken('element:void')).toBe('damage');
    expect(filterGroupIdForToken('el:arc')).toBe('damage');
    expect(filterGroupIdForToken('dmg:solar')).toBe('damage');
    expect(filterGroupIdForToken('ammo:primary')).toBe('ammo');
    expect(filterGroupIdForToken('slot:energy')).toBe('slot');
    expect(filterGroupIdForToken('class:titan')).toBe('class');
    expect(filterGroupIdForToken('type:weapon')).toBe('type');
    expect(filterGroupIdForToken('subtype:bow')).toBe('subtype');
    expect(filterGroupIdForToken('weapon:handcannon')).toBe('subtype');
    expect(filterGroupIdForToken('season:latest')).toBe('season');
    expect(filterGroupIdForToken('s:26')).toBe('season');
    expect(filterGroupIdForToken('source:raid')).toBe('source');
    expect(filterGroupIdForToken('cat:"Hand Cannon"')).toBe('category');
    expect(filterGroupIdForToken('categories:Weapon')).toBe('category');
  });

  it('returns null for unstructured keys and free text', () => {
    expect(filterGroupIdForToken('table:perk')).toBeNull();
    expect(filterGroupIdForToken('t:perk')).toBeNull();
    expect(filterGroupIdForToken('trait:rapid')).toBeNull();
    expect(filterGroupIdForToken('hash:123')).toBeNull();
    expect(filterGroupIdForToken('Gjallarhorn')).toBeNull();
    expect(filterGroupIdForToken('deep:wolfpack')).toBeNull();
  });
});

describe('spaced dash negation', () => {
  it('negates the next filter like `not`', () => {
    expect(hasQueryToken('- is:exotic', 'is:exotic')).toBe(false);
    expect(hasQueryToken('- is:exotic is:exotic', 'is:exotic')).toBe(true);
  });

  it('negates the next parenthesized group', () => {
    expect(hasQueryToken('- (damage:solar or damage:arc)', 'damage:solar')).toBe(false);
    expect(hasQueryToken('- (damage:solar or damage:arc)', 'damage:arc')).toBe(false);
    expect(hasQueryToken('- (damage:solar or damage:arc) damage:solar', 'damage:solar')).toBe(
      true,
    );
  });

  it('counts and clears spaced-dash negations with their targets', () => {
    expect(countQueryFilterTokens('- is:exotic')).toBe(1);
    expect(clearQueryFilterTokens('- is:exotic Gjallarhorn')).toBe('Gjallarhorn');
    expect(clearQueryFilterTokens('- (damage:solar or damage:arc) Gjallarhorn')).toBe(
      'Gjallarhorn',
    );
  });
});

describe('not: shorthand', () => {
  it('reads as a negated is: filter, never a positive chip', () => {
    expect(hasQueryToken('not:adept', 'is:adept')).toBe(false);
    expect(hasQueryToken('Gjallarhorn not:adept', 'is:adept')).toBe(false);
    expect(hasQueryToken('not:adept is:adept', 'is:adept')).toBe(true);
  });

  it('counts as one structured filter token', () => {
    expect(countQueryFilterTokens('not:adept')).toBe(1);
    expect(countQueryFilterTokens('Gjallarhorn not:adept')).toBe(1);
  });

  it('is stripped by clearing along with other filters', () => {
    expect(clearQueryFilterTokens('Gjallarhorn not:adept')).toBe('Gjallarhorn');
    expect(clearQueryFilterTokens('not:ornament tier:exotic')).toBe('');
  });
});

describe('single, smart, and escaped quotes', () => {
  it('matches single-quoted values against double-quoted needles', () => {
    expect(hasQueryToken("cat:'Hand Cannon'", 'cat:"Hand Cannon"')).toBe(true);
    expect(countQueryFilterTokens("cat:'Hand Cannon'")).toBe(1);
    expect(clearQueryFilterTokens("Gjallarhorn cat:'Hand Cannon'")).toBe('Gjallarhorn');
  });

  it('canonicalizes smart quotes before matching', () => {
    expect(hasQueryToken('cat:“Hand Cannon”', 'cat:"Hand Cannon"')).toBe(true);
    expect(hasQueryToken('cat:‘Hand Cannon’', 'cat:"Hand Cannon"')).toBe(true);
    expect(hasQueryToken('cat:“Hand Cannon”', "cat:'Hand Cannon'")).toBe(true);
  });

  it('keeps escaped quotes literal', () => {
    expect(hasQueryToken('cat:"Hand \\"Cannon\\""', 'cat:Hand "Cannon"')).toBe(true);
    expect(hasQueryToken('cat:"Hand \\"Cannon\\""', 'cat:"Hand Cannon"')).toBe(false);
    expect(hasQueryToken("cat:'Izanagi\\'s Burden'", "cat:Izanagi's Burden")).toBe(true);
  });

  it('leaves plain apostrophes inside words alone', () => {
    expect(hasQueryToken("Izanagi's Burden tier:exotic", 'tier:exotic')).toBe(true);
    expect(clearQueryFilterTokens("Izanagi's Burden tier:exotic")).toBe("Izanagi's Burden");
    expect(hasQueryToken('Izanagi’s Burden tier:exotic', 'tier:exotic')).toBe(true);
  });
});

describe('range comparison tokens', () => {
  it('counts and clears like any structured filter', () => {
    expect(countQueryFilterTokens('season:>=24')).toBe(1);
    expect(countQueryFilterTokens('tier:>=legendary season:<=20')).toBe(2);
    expect(clearQueryFilterTokens('Gjallarhorn season:>=24')).toBe('Gjallarhorn');
    expect(clearQueryFilterTokens('tier:>=legendary season:>=24')).toBe('');
  });

  it('never matches its plain-value form', () => {
    expect(hasQueryToken('season:>=24', 'season:24')).toBe(false);
    expect(hasQueryToken('tier:>=legendary', 'tier:legendary')).toBe(false);
    expect(hasQueryToken('season:>=24', 'season:>=24')).toBe(true);
  });
});

describe('filter-key aliases', () => {
  it('selects element chips through every damage-key alias', () => {
    for (const key of ['element', 'damage', 'el', 'dmg']) {
      expect(hasQueryToken(`${key}:solar`, 'element:solar')).toBe(true);
      expect(toggleQueryTokenInGroup(`${key}:solar`, 'element:solar', 'damage')).toBe('');
    }

    expect(toggleQueryTokenInGroup('el:solar', 'element:arc', 'damage')).toBe(
      '(el:solar or element:arc)',
    );
    expect(
      toggleQueryTokenInGroup(
        'damage:solar element:solar (el:solar or dmg:arc)',
        'element:solar',
        'damage',
      ),
    ).toBe('dmg:arc');
  });

  it('selects tier, category, highlight, season, and subtype chips through aliases', () => {
    expect(hasQueryToken('rarity:exotic', 'tier:exotic')).toBe(true);
    expect(toggleQueryTokenInGroup('rarity:exotic', 'tier:exotic', 'tier')).toBe('');

    for (const key of ['cat', 'category', 'categories']) {
      expect(hasQueryToken(`${key}:"Hand Cannon"`, 'cat:"Hand Cannon"')).toBe(true);
      expect(
        toggleQueryTokenInGroup(`${key}:"Hand Cannon"`, 'cat:"Hand Cannon"', 'category'),
      ).toBe('');
    }

    expect(hasQueryToken('has:enhanced', 'is:enhanced')).toBe(true);
    expect(toggleQueryTokenInGroup('has:enhanced', 'is:enhanced', 'highlights')).toBe('');
    expect(hasQueryToken('s:28', 'season:28')).toBe(true);
    expect(toggleQueryTokenInGroup('s:28', 'season:28', 'season')).toBe('');
    expect(hasQueryToken('weapon:handcannon', 'subtype:handcannon')).toBe(true);
    expect(toggleQueryTokenInGroup('weapon:handcannon', 'subtype:handcannon', 'subtype')).toBe('');
  });

  it('canonicalizes table and hash short keys for direct token matching', () => {
    expect(hasQueryToken('t:InventoryItem', 'table:InventoryItem')).toBe(true);
    expect(hasQueryToken('t:InventoryItem', 'table:DestinyInventoryItemDefinition')).toBe(true);
    expect(toggleQueryToken('t:InventoryItem', 'table:InventoryItem')).toBe('');
    expect(toggleQueryToken('t:InventoryItem', 'table:DestinyInventoryItemDefinition')).toBe('');
    expect(hasQueryToken('h:123456', 'hash:123456')).toBe(true);
  });

  it('counts and clears every structured key accepted by the manifest parser', () => {
    const aliases = [
      'table:InventoryItem',
      't:InventoryItem',
      'tier:exotic',
      'rarity:exotic',
      'damage:solar',
      'element:solar',
      'el:solar',
      'dmg:solar',
      'class:titan',
      'type:weapon',
      'ammo:primary',
      'slot:energy',
      'subtype:bow',
      'weapon:bow',
      'season:28',
      's:28',
      'source:raid',
      'trait:rapid',
      'cat:weapon',
      'category:weapon',
      'categories:weapon',
      'is:adept',
      'has:lore',
      'hash:123456',
      'h:654321',
      'not:adept',
    ];
    const query = `Gjallarhorn ${aliases.join(' ')}`;

    expect(countQueryFilterTokens(query)).toBe(aliases.length);
    expect(clearQueryFilterTokens(query)).toBe('Gjallarhorn');
  });

  it('clears the recognized not shorthand while preserving ordinary free text', () => {
    expect(countQueryFilterTokens('not:enhanced 1363886209')).toBe(1);
    expect(clearQueryFilterTokens('not:enhanced 1363886209')).toBe('1363886209');
  });
});
