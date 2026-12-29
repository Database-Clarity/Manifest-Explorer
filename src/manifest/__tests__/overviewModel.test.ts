import { describe, expect, it } from 'vitest';
import type {
  DefinitionDetailPayload,
  DefinitionOverview,
  OverviewContext,
  ResolvedHashSummary,
} from '../../types/manifest';
import {
  formatMinutes,
  formatObjectiveGoal,
  formatOverviewDate,
  formatOverviewNumber,
  formatSeconds,
  humanizeField,
  splitWords,
} from '../overviewFormat';
import {
  buildOverviewModel,
  listedStats,
  realIcon,
  SET_BONUSES,
  type OverviewModel,
} from '../overviewModel';

const ITEMS = 'DestinyInventoryItemDefinition';
const OBJECTIVES = 'DestinyObjectiveDefinition';
const TRAITS = 'DestinyTraitDefinition';
const LOCATIONS = 'DestinyLocationDefinition';
const STATS = 'DestinyStatDefinition';
const ACTIVITY = 'DestinyActivityDefinition';

function summary(
  table: string,
  hash: number,
  name = '',
  extra: Partial<ResolvedHashSummary> = {},
): ResolvedHashSummary {
  return { table, hash, name, subtitle: '', ...extra };
}

function build(
  table: string,
  data: Record<string, unknown>,
  options: {
    hash?: number;
    refs?: Record<string, ResolvedHashSummary>;
    overview?: DefinitionOverview;
    context?: OverviewContext;
  } = {},
): OverviewModel {
  const detail: DefinitionDetailPayload = {
    table,
    hash: options.hash ?? 0x1234,
    data,
    coTables: [],
    resolvedRefs: options.refs ?? {},
  };
  if (options.overview) detail.overview = options.overview;
  return buildOverviewModel(detail, options.context);
}

function fact(model: OverviewModel, path: string, label?: string) {
  return [...model.facts, ...model.technical].find(
    (entry) => entry.path === path && (label === undefined || entry.label === label),
  );
}

function section(model: OverviewModel, id: string) {
  return model.sections.find((entry) => entry.id === id);
}

/** Follow a JSON path such as `rewards[0].rewardItems[1].itemHash`. */
function resolvePath(root: unknown, path: string): unknown {
  let current = root;
  for (const token of path.match(/[^.[\]]+/g) ?? []) {
    if (Array.isArray(current)) {
      current = current[Number(token)];
    } else if (typeof current === 'object' && current !== null) {
      current = (current as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return current;
}

describe('overview formatting helpers', () => {
  it('formats minute and second durations with plural units', () => {
    expect(formatMinutes(0)).toBe('0 minutes');
    expect(formatMinutes(10080)).toBe('1 week');
    expect(formatMinutes(20160)).toBe('2 weeks');
    expect(formatMinutes(1440)).toBe('1 day');
    expect(formatMinutes(1860)).toBe('1 day 7 hours');
    expect(formatMinutes(61)).toBe('1 hour 1 minute');
    expect(formatMinutes(-90)).toBe('1 hour 30 minutes');

    expect(formatSeconds(1)).toBe('1 second');
    expect(formatSeconds(1.5)).toBe('1.5 seconds');
    expect(formatSeconds(60)).toBe('1 minute');
    expect(formatSeconds(61)).toBe('1 minute 1 second');
    expect(formatSeconds(3601)).toBe('1 hour 1 second');
    expect(formatSeconds(43200)).toBe('12 hours');
  });

  it('formats objective goals by the unlock value UI style', () => {
    expect(formatObjectiveGoal(1)).toBeUndefined();
    expect(formatObjectiveGoal(5)).toBe('5');
    expect(formatObjectiveGoal(1, 2)).toBeUndefined();
    expect(formatObjectiveGoal(3, 2)).toBe('3');
    expect(formatObjectiveGoal(2, 8)).toBe('2');
    expect(formatObjectiveGoal(25, 12)).toBe('25%');
    expect(formatObjectiveGoal(150, 5)).toBe((1.5).toLocaleString());
    expect(formatObjectiveGoal(90000, 7)).toBe('1:30');
    expect(formatObjectiveGoal(3723000, 7)).toBe('1:02:03');
    expect(formatObjectiveGoal(0, 12)).toBeUndefined();
    expect(formatObjectiveGoal(-5)).toBeUndefined();
  });

  it('formats dates, numbers, words, and field labels', () => {
    const iso = '2024-06-04T17:00:00Z';
    const expected = new Date(iso).toLocaleDateString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
    });
    expect(formatOverviewDate(iso)).toBe(expected);
    expect(formatOverviewDate(1700000000)).toBe(
      new Date(1700000000 * 1000).toLocaleDateString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric',
      }),
    );
    expect(formatOverviewDate('not a date')).toBeUndefined();

    expect(formatOverviewNumber(1.23456)).toBe(
      (1.23456).toLocaleString(undefined, { maximumFractionDigits: 3 }),
    );
    expect(formatOverviewNumber(0)).toBe('0');

    expect(splitWords('AutoRifle')).toBe('Auto Rifle');
    expect(splitWords('PvP_Clash')).toBe('PvP Clash');
    expect(splitWords('ui_display-style')).toBe('ui display style');
    expect(splitWords('Pv E')).toBe('PvE');

    expect(humanizeField('requiredTraitHash')).toBe('Required trait');
    expect(humanizeField('itemCategoryHashes')).toBe('Item categories');
    expect(humanizeField('optionHashes')).toBe('Options');
    expect(humanizeField('rewardProgressionHashList')).toBe('Reward progressions');
    expect(humanizeField('pgcrImage')).toBe('PGCR image');
    expect(humanizeField('isPvP')).toBe('Is PvP');
    expect(humanizeField('gildingPresentationNode')).toBe('Gilding');
  });
});

describe('buildOverviewModel', () => {
  it('treats sentinel values as empty while keeping flags, media, and technical fields', () => {
    const model = build(
      'DestinyTestDefinition',
      {
        index: 7,
        displayProperties: { name: 'Thing', description: 'A thing' },
        zero: 0,
        negOne: -1,
        fnv: 2166136261,
        intMin: -2147483648,
        intMax: 2147483647,
        zeroText: '0',
        blankText: '   ',
        falseFlag: false,
        emptyObject: { nested: 0, list: [] },
        emptyArray: [0, -1, 2166136261, -2147483648, 2147483647, '', '0', false],
        mixed: [0, -1, 'kept', 2166136261],
        real: 12,
        enabled: true,
        isPvP: true,
      },
      { hash: 0xffff_fffe },
    );

    const omitted = [
      'zero', 'negOne', 'fnv', 'intMin', 'intMax', 'zeroText', 'blankText',
      'falseFlag', 'emptyObject', 'emptyObject.nested', 'emptyArray',
    ];
    const allFactPaths = [...model.facts, ...model.technical].map((entry) => entry.path);
    for (const path of omitted) {
      expect(allFactPaths).not.toContain(path);
      expect(model.sections.some((entry) => entry.path.startsWith(path))).toBe(false);
    }

    expect(model.sections).toHaveLength(1);
    expect(model.sections[0]).toMatchObject({
      id: 'mixed',
      path: 'mixed',
      rows: [{ path: 'mixed[2]', title: 'kept', badges: [], links: [] }],
    });

    expect(fact(model, 'real')).toMatchObject({ label: 'Real', text: '12' });
    expect(model.facts.find((entry) => entry.flags)).toMatchObject({
      label: 'Flags',
      flags: [{ path: 'isPvP', label: 'PvP' }],
    });
    expect(model.technical.find((entry) => entry.path === 'enabled')).toMatchObject({
      label: 'Enabled',
      text: 'true',
    });
    expect(model.technical).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Hash', text: '4294967294' }),
      expect.objectContaining({
        label: 'SQLite ID',
        text: '-2',
        note: expect.stringContaining('signed 32-bit'),
      }),
      expect.objectContaining({ path: 'index', label: 'Index', text: '7' }),
    ]));
    expect(model.texts).toEqual([
      { path: 'displayProperties.description', text: 'A thing', tone: 'body' },
    ]);
  });

  it('shows the SQLite ID only when the signed hash differs and drops the hex hash', () => {
    const small = build('DestinyTestDefinition', { displayProperties: { name: 'Small' } }, { hash: 123 });
    expect(fact(small, 'hash', 'Hash')).toMatchObject({ text: '123' });
    expect(small.technical.map(({ label }) => label)).not.toContain('SQLite ID');
    expect(small.technical.map(({ label }) => label)).not.toContain('Hex hash');

    const large = build('DestinyTestDefinition', { displayProperties: { name: 'Large' } }, { hash: 0xffff_fffe });
    expect(fact(large, 'hash', 'Hash')).toMatchObject({ text: '4294967294' });
    expect(fact(large, 'hash', 'SQLite ID')).toMatchObject({
      text: '-2',
      note: expect.stringContaining('signed 32-bit'),
    });
    expect(large.technical.some(({ label }) => label === 'Hex hash' || label === 'Signed hash')).toBe(false);
  });

  it('accounts for unlisted leftovers and scalar arrays without repeating shown fields', () => {
    const model = build(ITEMS, {
      displayProperties: { name: 'Gun', description: 'A gun.' },
      flavorText: 'Flavor.',
      quality: {
        currentVersion: 42,
        versions: [{ version: 1 }],
        infusionCategoryHashes: [7, 8],
      },
      talentGrid: { gridHash: 9 },
      damageTypeHashes: [1, 2],
      sockets: { socketEntries: [{ plugSetHash: 5 }] },
    }, {
      refs: {
        'DestinyDamageTypeDefinition:1': summary('DestinyDamageTypeDefinition', 1, 'Kinetic'),
        'DestinyDamageTypeDefinition:2': summary('DestinyDamageTypeDefinition', 2, 'Arc'),
      },
    });

    expect([...model.unlisted].sort()).toEqual(['quality.versions', 'sockets', 'talentGrid']);
    expect(model.unlisted).not.toContain('damageTypeHashes');
    expect(model.unlisted).not.toContain('displayProperties');
    expect(fact(model, 'quality.currentVersion')).toMatchObject({ raw: '42', text: '42' });
    expect(fact(model, 'quality.infusionCategoryHashes')).toMatchObject({ text: '7, 8' });
    const damageTypes = fact(model, 'damageTypeHashes');
    expect(damageTypes).toMatchObject({
      links: [
        expect.objectContaining({ hash: 1, label: 'Kinetic' }),
        expect.objectContaining({ hash: 2, label: 'Arc' }),
      ],
    });
    expect(damageTypes).not.toHaveProperty('text');

    expect(model.texts.map(({ path }) => path)).toEqual([
      'displayProperties.description',
      'flavorText',
    ]);
    expect(model.technical.some(({ path }) => path === 'flavorText')).toBe(false);
    expect(model.technical.some(({ path }) => path === 'displayProperties.description')).toBe(false);
  });

  it('lists a stat unless it is both hidden and zero', () => {
    const stat = (statHash: number, value: number, isHidden?: boolean) => ({
      statHash,
      name: `Stat ${statHash}`,
      value,
      maximumValue: 100,
      isBar: true,
      ...(isHidden === undefined ? {} : { isHidden }),
    });
    const stats = [stat(1, 0), stat(2, 0, true), stat(3, 5, true), stat(4, 0, false), stat(5, 5)];
    expect(listedStats(stats).map(({ statHash }) => statHash)).toEqual([1, 3, 4, 5]);
    expect(listedStats()).toEqual([]);
  });

  it('resolves signed hashes, unnamed links, and fallback bare-hash references', () => {
    const model = build(
      'DestinyTestDefinition',
      {
        displayProperties: { name: 'Links' },
        itemHash: -2,
        objectiveHash: 777_777,
        locationHash: 888_888,
        customHash: -2,
        statHash: -2,
        traitHashes: [111, 222],
      },
      {
        refs: {
          [`${ITEMS}:4294967294`]: summary(ITEMS, 4_294_967_294, 'Omega'),
          '4294967294': summary(ITEMS, 4_294_967_294, 'Fallback'),
          [`${OBJECTIVES}:777777`]: summary(OBJECTIVES, 777_777),
          [`${LOCATIONS}:888888`]: summary(LOCATIONS, 888_888),
          [`${TRAITS}:111`]: summary(TRAITS, 111, 'Rampage'),
          [`${TRAITS}:222`]: summary(TRAITS, 222),
        },
      },
    );

    expect(fact(model, 'itemHash')).toMatchObject({
      label: 'Item',
      links: [{ table: ITEMS, hash: 4_294_967_294, label: 'Omega' }],
    });
    expect(fact(model, 'objectiveHash', 'Objective')).toMatchObject({
      links: [{ table: OBJECTIVES, hash: 777_777, label: 'Objective 777777', isUnnamed: true }],
    });
    expect(model.technical.find((entry) => entry.path === 'locationHash')).toMatchObject({
      label: 'Location',
      links: [{ table: LOCATIONS, hash: 888_888, label: 'Location 888888', isUnnamed: true }],
    });
    expect(fact(model, 'customHash')).toMatchObject({
      label: 'Custom',
      links: [{ table: ITEMS, hash: 4_294_967_294, label: 'Fallback' }],
    });
    expect(model.technical.find((entry) => entry.path === 'statHash')).toMatchObject({
      label: 'Stat',
      text: '4294967294',
    });

    const traitFacts = model.facts.filter((entry) => entry.path === 'traitHashes');
    expect(traitFacts).toHaveLength(1);
    expect(traitFacts[0]).toMatchObject({
      label: 'Traits',
      links: [{ table: TRAITS, hash: 111, label: 'Rampage' }],
    });
    const traitTechnical = model.technical.filter((entry) => entry.path === 'traitHashes');
    expect(traitTechnical).toHaveLength(1);
    expect(traitTechnical[0]).toMatchObject({
      links: [{ table: TRAITS, hash: 222, label: 'Trait 222', isUnnamed: true }],
    });
  });

  it('does not guess a link from a small number or from the hash of the entry itself', () => {
    const own = 3_922_217_119;
    const other = 1_051_733_786;
    const model = build(
      'DestinySandboxPatternDefinition',
      { patternHash: own, weaponGroupHash: other, constants: { hash: 1 } },
      {
        hash: own,
        refs: {
          [String(own)]: summary(ITEMS, own, 'Lotus-Eater'),
          [String(other)]: summary(ITEMS, other, 'Known'),
          '1': summary('DestinyItemCategoryDefinition', 1, 'Weapon'),
        },
      },
    );
    expect(fact(model, 'patternHash')).toMatchObject({ text: String(own) });
    expect(fact(model, 'patternHash')?.links).toBeUndefined();
    expect(fact(model, 'constants.hash')?.links).toBeUndefined();
    expect(fact(model, 'weaponGroupHash')).toMatchObject({ links: [{ label: 'Known' }] });
  });

  it('writes large numbers without a known meaning as IDs', () => {
    const model = build('DestinyTestDefinition', { displayValue: 2_194_048_905, progressAmount: 26_950 });
    expect(fact(model, 'displayValue')?.text).toBe('2194048905');
    expect(fact(model, 'progressAmount')?.text).toBe((26_950).toLocaleString());
  });

  it('names an objective by its hash where its name only repeats the description', () => {
    const text = 'Tracks defeats.\n\nFrom Season 12.';
    const model = build(
      'DestinyMetricDefinition',
      { displayProperties: { name: 'Defeats', description: text }, trackingObjectiveHash: 777_777 },
      { refs: { [`${OBJECTIVES}:777777`]: summary(OBJECTIVES, 777_777, 'Tracks defeats. From Season 12.') } },
    );
    expect(fact(model, 'trackingObjectiveHash')?.links?.[0]?.label).toBe('Objective 777777');
  });

  it('says how many entries of a list it can show', () => {
    const model = build(
      'DestinyActivityGraphDefinition',
      {
        nodes: [
          { nodeId: 1, activities: [{ activityHash: 555_555 }], states: [{ state: 4 }] },
          { nodeId: 2, activities: [], states: [{ state: 0 }, { state: 4 }] },
        ],
      },
      { refs: { [`${ACTIVITY}:555555`]: summary(ACTIVITY, 555_555, 'Shadowkeep') } },
    );
    expect(section(model, 'nodes')).toMatchObject({ summary: '1 of 2', rows: [{ title: 'Shadowkeep' }] });
  });

  it('never links the hash of a category that has no table', () => {
    const icons = 'DestinyIconDefinition';
    const model = build('DestinySocketTypeDefinition', {
      plugWhitelist: [{ categoryHash: 555_555, categoryIdentifier: 'barrels' }],
    }, { refs: { [`${icons}:555555`]: summary(icons, 555_555, 'Same Hash'), 555555: summary(icons, 555_555, 'Same Hash') } });
    expect(JSON.stringify(model)).not.toContain('Same Hash');
  });

  it('leaves blank entries out of the count and still counts repeated ones', () => {
    const rewardsOf = (...hashes: number[]) => section(build(ITEMS, {
      value: { itemValue: hashes.map((itemHash) => ({ itemHash, quantity: 0 })) },
    }, {
      refs: { [`${ITEMS}:4001`]: summary(ITEMS, 4001, 'Reward A') },
    }), 'value.itemValue');
    expect(rewardsOf(4001, 0, 0)?.rows).toHaveLength(1);
    expect(rewardsOf(4001, 0, 0)?.summary).toBeUndefined();
    expect(rewardsOf(4001, 4001, 0)?.summary).toBe('1 of 2');
  });

  it('shows every amount of a material requirement', () => {
    const model = build('DestinyMaterialRequirementSetDefinition', {
      materials: [{ itemHash: 4001, count: 0 }, { itemHash: 4002, count: 1 }],
    }, {
      refs: {
        [`${ITEMS}:4001`]: summary(ITEMS, 4001, 'Glimmer'),
        [`${ITEMS}:4002`]: summary(ITEMS, 4002, 'Enhancement Core'),
      },
    });
    expect(section(model, 'materials')?.rows.map(({ badges }) => badges)).toEqual([['×0'], ['×1']]);
  });

  it('tells rows apart from the entries that hold them', () => {
    const model = build(ACTIVITY, {
      rewards: [
        { rewardItems: [{ itemHash: 4001 }, { itemHash: 4002 }] },
        { rewardItems: [{ itemHash: 4003 }] },
      ],
    }, {
      refs: {
        [`${ITEMS}:4001`]: summary(ITEMS, 4001, 'Reward A'),
        [`${ITEMS}:4002`]: summary(ITEMS, 4002, 'Reward B'),
        [`${ITEMS}:4003`]: summary(ITEMS, 4003, 'Reward C'),
      },
    });
    expect(section(model, 'rewards')?.summary).toBe('3 in 2 entries');

    const single = build(ACTIVITY, {
      rewards: [{ rewardItems: [{ itemHash: 4001 }, { itemHash: 4002 }] }],
    }, {
      refs: {
        [`${ITEMS}:4001`]: summary(ITEMS, 4001, 'Reward A'),
        [`${ITEMS}:4002`]: summary(ITEMS, 4002, 'Reward B'),
      },
    });
    expect(section(single, 'rewards')?.rows).toHaveLength(2);
    expect(section(single, 'rewards')?.summary).toBeUndefined();
  });

  it('shows a zero where the table gives it a meaning', () => {
    const scopeOf = (scope: number) =>
      fact(build('DestinyInventoryBucketDefinition', { scope }), 'scope')?.text;
    expect([scopeOf(0), scopeOf(1)]).toEqual(['Character', 'Account']);
    expect(fact(build('DestinyMilestoneDefinition', { milestoneType: 0 }), 'milestoneType')).toBeUndefined();
  });

  it('keeps an unnamed link on top where the profile of the table asks for it', () => {
    const costs = 'DestinyMaterialRequirementSetDefinition';
    const model = build('DestinyCollectibleDefinition', {
      acquisitionInfo: { acquireMaterialRequirementHash: 1920773870 },
    }, { refs: { [`${costs}:1920773870`]: summary(costs, 1920773870) } });
    expect(model.facts).toMatchObject([
      { label: 'Pull cost', links: [{ label: 'Material Requirement Set 1920773870' }] },
    ]);
  });

  it('keeps the task of every quest step, even where steps share it', () => {
    const task = 'Speak with Ikora.';
    const model = build(ITEMS, {
      displayProperties: { description: task },
      setData: { itemList: [{ itemHash: 3001 }, { itemHash: 3002 }] },
    }, {
      hash: 3001,
      refs: {
        [`${ITEMS}:3001`]: summary(ITEMS, 3001, 'Quest'),
        [`${ITEMS}:3002`]: summary(ITEMS, 3002, 'Quest'),
      },
      context: {
        notes: {
          [`${ITEMS}:3001`]: { description: task },
          [`${ITEMS}:3002`]: { description: task },
        },
        trails: [],
      },
    });
    expect(section(model, 'setData.itemList')?.rows).toMatchObject([
      { description: task, isNamedByDescription: true, isCurrent: true },
      { description: task, isNamedByDescription: true },
    ]);
  });

  it('drops glyphs of the game font and marks numbers that only a player has', () => {
    const duration = build(ACTIVITY, {
      durationEstimate: { durationEstimateText: '\uef3f 10-15 Minutes' },
    });
    expect(fact(duration, 'durationEstimate.durationEstimateText')?.text).toBe('10-15 Minutes');
    expect(duration.hasPlayerValues).toBe(false);

    const points = build(OBJECTIVES, { progressDescription: '{var:123} Points' });
    expect(fact(points, 'progressDescription')).toMatchObject({ text: '? Points', raw: '{var:123} Points' });
    expect(points.hasPlayerValues).toBe(true);
  });

  it('gives each group of character looks one row', () => {
    const group = (displayName: string, count: number) => ({
      displayName,
      options: Array.from({ length: count }, (_, index) => ({ value: 2_194_048_900 + index })),
    });
    const model = build('DestinyCharacterCustomizationOptionDefinition', {
      eyeColorOptions: group('Eye Color', 9),
      faceOptions: group('Face', 1),
    });
    expect(section(model, 'options')?.rows).toMatchObject([
      { path: 'eyeColorOptions', title: 'Eye Color', subtitle: '9 options' },
      { path: 'faceOptions', title: 'Face', subtitle: '1 option' },
    ]);
    expect(model.facts).toEqual([]);
    expect(model.unlisted).toEqual([]);
  });

  it('pairs both sides of a level requirement curve', () => {
    const model = build('DestinyProgressionLevelRequirementDefinition', {
      requirementCurve: [{ value: 1, weight: 1 }, { value: 30.1, weight: 21 }],
    });
    expect(model.sections).toHaveLength(1);
    expect(model.sections[0]?.rows.map(({ title }) => title)).toEqual(['1 → 1', `${(30.1).toLocaleString()} → 21`]);
  });

  it('unwraps wrapper lists and merges repeated rows', () => {
    const data = {
      displayProperties: { name: 'Strike', description: 'Go here' },
      rewards: [
        { rewardItems: [{ itemHash: 1001, quantity: 2 }] },
        { rewardItems: [{ itemHash: 1001, quantity: 2 }, { itemHash: 1002 }] },
        { rewardItems: [{ itemHash: 1001, quantity: 2 }] },
      ],
    };
    const model = build(ACTIVITY, data, {
      refs: {
        [`${ITEMS}:1001`]: summary(ITEMS, 1001, 'Gun'),
        [`${ITEMS}:1002`]: summary(ITEMS, 1002, 'Armor'),
      },
    });

    const rewards = section(model, 'rewards');
    expect(rewards).toMatchObject({ title: 'Rewards', path: 'rewards' });
    expect(rewards?.rows).toHaveLength(2);
    expect(rewards?.rows[0]).toMatchObject({
      title: 'Gun',
      path: 'rewards[0].rewardItems[0]',
      badges: ['×2', 'Listed 3 times'],
      link: { table: ITEMS, hash: 1001, label: 'Gun' },
    });
    expect(rewards?.rows[1]).toMatchObject({
      title: 'Armor',
      path: 'rewards[1].rewardItems[1]',
      badges: [],
      link: { table: ITEMS, hash: 1002, label: 'Armor' },
    });
    expect(resolvePath(data, `${rewards!.rows[0]!.path}.itemHash`)).toBe(1001);
    expect(resolvePath(data, `${rewards!.rows[1]!.path}.itemHash`)).toBe(1002);
  });

  it('groups vendor items by category with costs and failure text', () => {
    const data = {
      displayProperties: { name: 'Vendor', subtitle: 'Weapons' },
      displayCategories: [
        { displayProperties: { name: 'Featured' } },
        { displayProperties: { name: 'Daily' } },
      ],
      failureStrings: ['Not enough Glimmer', 'Already owned', ''],
      itemList: [
        {
          itemHash: 2001,
          quantity: 1,
          currencies: [{ itemHash: 9001, quantity: 50 }],
          failureIndexes: [1, 1],
          displayCategoryIndex: 1,
        },
        {
          itemHash: 2002,
          quantity: 3,
          currencies: [{ itemHash: 9002, quantity: 150 }, { itemHash: 9001, quantity: 0 }],
          failureIndexes: [0, 2],
          displayCategoryIndex: 0,
        },
        {
          itemHash: 2003,
          unpurchasable: true,
          displayCategoryIndex: 1,
        },
        {
          itemHash: 2004,
          quantity: 1,
          displayCategory: 'Featured',
          displayCategoryIndex: 1,
          currencies: [{ itemHash: 9002, quantity: 10 }],
        },
      ],
    };
    const model = build('DestinyVendorDefinition', data, {
      refs: {
        [`${ITEMS}:2001`]: summary(ITEMS, 2001, 'Ace'),
        [`${ITEMS}:2002`]: summary(ITEMS, 2002, 'Sleepless'),
        [`${ITEMS}:2003`]: summary(ITEMS, 2003, 'Preview Rifle'),
        [`${ITEMS}:2004`]: summary(ITEMS, 2004, 'Mod'),
        [`${ITEMS}:9001`]: summary(ITEMS, 9001, 'Legendary Shards'),
        [`${ITEMS}:9002`]: summary(ITEMS, 9002, 'Glimmer'),
      },
    });

    const items = section(model, 'itemList');
    expect(items).toMatchObject({ title: 'Items', path: 'itemList' });
    expect(items?.rows.map((row) => [row.title, row.group])).toEqual([
      ['Ace', 'Daily'],
      ['Preview Rifle', 'Daily'],
      ['Sleepless', 'Featured'],
      ['Mod', 'Featured'],
    ]);

    const ace = items!.rows[0]!;
    expect(ace).toMatchObject({
      path: 'itemList[0]',
      badges: [],
      description: 'Already owned',
      links: [{ table: ITEMS, hash: 9001, label: 'Legendary Shards', quantity: 50 }],
    });
    expect(resolvePath(data, `${ace.path}.failureIndexes[0]`)).toBe(1);

    const sleepless = items!.rows[2]!;
    expect(sleepless).toMatchObject({
      path: 'itemList[1]',
      badges: ['×3'],
      description: 'Not enough Glimmer',
      links: [{ table: ITEMS, hash: 9002, label: 'Glimmer', quantity: 150 }],
    });
    expect(items!.rows[1]).toMatchObject({
      path: 'itemList[2]',
      badges: ['Preview only'],
      links: [],
    });
    expect(items!.rows[1]).not.toHaveProperty('description');
    expect(items!.rows[3]).toMatchObject({
      path: 'itemList[3]',
      group: 'Featured',
      links: [{ table: ITEMS, hash: 9002, label: 'Glimmer', quantity: 10 }],
    });
  });

  it('shows quest step position, plug requirements, stat effects, and the parent artifact', () => {
    const data = {
      displayProperties: { name: 'Quest Step', description: 'Do the quest' },
      flavorText: 'Flavor text',
      displaySource: 'Source text',
      classType: 0,
      traitIds: ['quest_step_a', 'quest_step_b'],
      plug: {
        energyCost: { energyCost: 4 },
        energyCapacity: { capacityValue: 10 },
        insertionRules: [
          { failureMessage: 'Locked' },
          { failureMessage: 'Needs mod' },
        ],
        enabledRules: [{ failureMessage: 'Locked' }],
      },
      investmentStats: [
        { statTypeHash: 5001, value: 5 },
        { statTypeHash: 5002, value: -3, isConditionallyActive: true },
        { statTypeHash: 5001, value: 0 },
      ],
      setData: {
        itemList: [{ itemHash: 3001 }, { itemHash: 3002 }, { itemHash: 3003 }],
      },
    };
    const model = build(ITEMS, data, {
      hash: 3002,
      overview: {
        parentArtifact: { hash: 9999, name: 'Relic', icon: '/common/relic.png' },
      },
      context: {
        notes: {
          [`${ITEMS}:3001`]: { description: 'Find the thing' },
        },
        trails: [],
      },
      refs: {
        [`${ITEMS}:3001`]: summary(ITEMS, 3001, 'Step One'),
        [`${ITEMS}:3002`]: summary(ITEMS, 3002, 'Quest Step'),
        [`${ITEMS}:3003`]: summary(ITEMS, 3003, 'Step Three'),
        [`${STATS}:5001`]: summary(STATS, 5001, 'Impact'),
        [`${STATS}:5002`]: summary(STATS, 5002, 'Stability'),
      },
    });

    expect(model.texts.map((text) => [text.tone, text.text])).toEqual([
      ['body', 'Do the quest'],
      ['flavor', 'Flavor text'],
      ['source', 'Source text'],
    ]);
    expect(fact(model, 'classType', 'Class')).toMatchObject({ text: 'Titan' });
    expect(fact(model, 'hash', 'Artifact')).toMatchObject({
      links: [{ table: ITEMS, hash: 9999, label: 'Relic', icon: '/common/relic.png' }],
    });
    expect(model.technical.find((entry) => entry.path === 'traitIds')).toMatchObject({
      label: 'Trait IDs',
      text: 'quest_step_a, quest_step_b',
    });
    expect(fact(model, 'plug.energyCost')).toMatchObject({ label: 'Energy cost', text: '4' });
    expect(fact(model, 'plug.energyCapacity')).toMatchObject({
      label: 'Energy capacity', text: '10',
    });
    expect(fact(model, 'setData.itemList[1]', 'Quest step')).toMatchObject({
      text: '2 of 3',
    });

    const requirements = section(model, 'plug');
    expect(requirements).toMatchObject({ title: 'Requirements' });
    expect(requirements?.rows.map((row) => [row.title, row.badges, row.path])).toEqual([
      ['Locked', [], 'plug.insertionRules[0]'],
      ['Needs mod', ['To insert'], 'plug.insertionRules[1]'],
    ]);

    const effects = section(model, 'investmentStats');
    expect(effects).toMatchObject({ title: 'Stat effects' });
    expect(effects?.isSecondary).toBeUndefined();
    expect(effects?.rows.map((row) => [row.title, row.badges, row.path])).toEqual([
      ['Impact', ['+5'], 'investmentStats[0]'],
      ['Stability', ['-3', 'Conditional'], 'investmentStats[1]'],
    ]);

    const steps = section(model, 'setData.itemList');
    expect(steps).toMatchObject({ title: 'Quest steps' });
    expect(steps?.rows.map((row) => [row.title, row.subtitle, row.description, row.isCurrent])).toEqual([
      ['Step 1', undefined, 'Find the thing', undefined],
      ['Step 2', 'Quest Step', undefined, true],
      ['Step 3', 'Step Three', undefined, undefined],
    ]);
    expect(resolvePath(data, `${steps!.rows[1]!.path}.itemHash`)).toBe(3002);
  });

  it('collapses progression steps into rank ranges and sorts rewards by rank', () => {
    const data = {
      displayProperties: { name: 'Season Rank' },
      steps: [
        { stepName: 'Rank', progressTotal: 1000, icon: '/common/destiny2_content/icons/rank.png' },
        { stepName: 'Rank', progressTotal: 1000 },
        { stepName: 'Rank', progressTotal: 5000 },
        { stepName: '', progressTotal: 0 },
        { stepName: '', progressTotal: 0 },
        { stepName: 'Rank', progressTotal: 5000, icon: '/common/missing_icon_d2.png' },
      ],
      rewardItems: [
        { itemHash: 4001, quantity: 2, uiDisplayStyle: 'Featured Reward', rewardedAtProgressionLevel: 2 },
        { itemHash: 4002, rewardedAtProgressionLevel: 10 },
        { itemHash: 4003, uiDisplayStyle: 'ui_display_style_perk_info', rewardedAtProgressionLevel: 1 },
      ],
    };
    const model = build('DestinyProgressionDefinition', data, {
      refs: {
        [`${ITEMS}:4001`]: summary(ITEMS, 4001, 'Reward A'),
        [`${ITEMS}:4002`]: summary(ITEMS, 4002, 'Reward B'),
        [`${ITEMS}:4003`]: summary(ITEMS, 4003, 'Reward C'),
      },
    });

    expect(fact(model, 'steps', 'Ranks')).toMatchObject({ text: '6' });
    expect(fact(model, 'steps', 'Total progress')).toMatchObject({
      text: (12000).toLocaleString(),
    });
    expect(model.sections.map((entry) => entry.id)).toEqual(['rewardItems', 'steps']);

    const steps = section(model, 'steps');
    expect(steps?.title).toBe('Ranks');
    expect(steps?.summary).toBe('6');
    expect(steps?.rows.map((row) => ({
      title: row.title,
      subtitle: row.subtitle,
      badges: row.badges,
      icon: row.icon,
      path: row.path,
    }))).toEqual([
      {
        title: 'Rank',
        subtitle: 'Ranks 1–2',
        badges: [`${(1000).toLocaleString()} each`],
        icon: 'https://www.bungie.net/common/destiny2_content/icons/rank.png',
        path: 'steps[0]',
      },
      {
        title: 'Rank',
        subtitle: 'Rank 3',
        badges: [`${(5000).toLocaleString()} progress`],
        icon: undefined,
        path: 'steps[2]',
      },
      {
        title: 'Ranks 4–5',
        subtitle: undefined,
        badges: [],
        icon: undefined,
        path: 'steps[3]',
      },
      {
        title: 'Rank',
        subtitle: 'Rank 6',
        badges: [`${(5000).toLocaleString()} progress`],
        icon: undefined,
        path: 'steps[5]',
      },
    ]);

    const rewards = section(model, 'rewardItems');
    expect(rewards?.title).toBe('Rewards');
    expect(rewards?.rows.map((row) => [
      row.title, row.group, row.badges, row.path,
    ])).toEqual([
      ['Reward C', 'Rank 1', [], 'rewardItems[2]'],
      ['Reward A', 'Rank 2', ['×2', 'Featured Reward'], 'rewardItems[0]'],
      ['Reward B', 'Rank 10', [], 'rewardItems[1]'],
    ]);
  });

  it('lists record interval objectives with scores and their matching rewards', () => {
    const data = {
      displayProperties: { name: 'Triumph' },
      titleInfo: {
        titlesByGender: { '0': 'Chosen', '1': 'Chosen', '2': 'Other' },
      },
      intervalInfo: {
        intervalObjectives: [
          { intervalObjectiveHash: 5001, intervalScoreValue: 100 },
          { intervalObjectiveHash: 5002 },
          { intervalScoreValue: 50 },
          { intervalObjectiveHash: 5003 },
        ],
        intervalRewards: [
          { intervalRewardItems: [{ itemHash: 6001, quantity: 2 }, { itemHash: 6002 }] },
          { intervalRewardItems: [{ itemHash: 6003 }] },
          {},
          { intervalRewardItems: [{ itemHash: 6004, quantity: 0 }] },
        ],
      },
    };
    const model = build('DestinyRecordDefinition', data, {
      refs: {
        [`${OBJECTIVES}:5001`]: summary(OBJECTIVES, 5001, 'Slay'),
        [`${OBJECTIVES}:5002`]: summary(OBJECTIVES, 5002, 'Collect'),
        [`${OBJECTIVES}:5003`]: summary(OBJECTIVES, 5003, 'Complete'),
        [`${ITEMS}:6001`]: summary(ITEMS, 6001, 'Shard'),
        [`${ITEMS}:6002`]: summary(ITEMS, 6002, 'Engram'),
        [`${ITEMS}:6003`]: summary(ITEMS, 6003, 'Armor'),
        [`${ITEMS}:6004`]: summary(ITEMS, 6004, 'Token'),
      },
    });

    expect(fact(model, 'titleInfo.titlesByGender')).toMatchObject({
      label: 'Title',
      text: 'Chosen / Other',
    });

    const steps = section(model, 'intervalInfo');
    expect(steps).toMatchObject({ title: 'Progress' });
    expect(steps?.rows).toHaveLength(4);
    expect(steps?.rows[0]).toMatchObject({
      title: 'Slay',
      subtitle: 'Step 1',
      badges: ['100 score'],
      path: 'intervalInfo.intervalObjectives[0]',
      link: { table: OBJECTIVES, hash: 5001 },
      links: [
        { table: ITEMS, hash: 6001, label: 'Shard', quantity: 2 },
        { table: ITEMS, hash: 6002, label: 'Engram' },
      ],
    });
    expect(steps?.rows[0]?.links[1]).not.toHaveProperty('quantity');
    expect(steps?.rows[1]).toMatchObject({
      title: 'Collect',
      subtitle: 'Step 2',
      badges: [],
      links: [{ table: ITEMS, hash: 6003, label: 'Armor' }],
    });
    expect(steps?.rows[2]).toEqual({
      key: 'intervalInfo.intervalObjectives[2]',
      path: 'intervalInfo.intervalObjectives[2]',
      title: 'Step 3',
      badges: ['50 score'],
      links: [],
    });
    expect(steps?.rows[3]).toMatchObject({
      title: 'Complete',
      subtitle: 'Step 4',
      badges: [],
      links: [{ table: ITEMS, hash: 6004, label: 'Token' }],
    });
    expect(resolvePath(data, 'intervalInfo.intervalRewards[0].intervalRewardItems[0].itemHash')).toBe(6001);
  });

  it('draws a track when every interval step shares one goal', () => {
    const data = {
      displayProperties: { name: 'Triumph' },
      intervalInfo: {
        intervalObjectives: [
          { intervalObjectiveHash: 5001, intervalScoreValue: 100 },
          { intervalObjectiveHash: 5002, intervalScoreValue: 50 },
        ],
        intervalRewards: [
          { intervalRewardItems: [{ itemHash: 6001 }] },
          { intervalRewardItems: [{ itemHash: 6002 }] },
        ],
      },
    };
    const model = build('DestinyRecordDefinition', data, {
      refs: {
        [`${OBJECTIVES}:5001`]: summary(OBJECTIVES, 5001, 'Slay'),
        [`${OBJECTIVES}:5002`]: summary(OBJECTIVES, 5002, 'Slay'),
        [`${ITEMS}:6001`]: summary(ITEMS, 6001, 'Shard'),
        [`${ITEMS}:6002`]: summary(ITEMS, 6002, 'Engram'),
      },
      context: {
        notes: {
          [`${OBJECTIVES}:5001`]: { goal: 5 },
          [`${OBJECTIVES}:5002`]: { goal: 10 },
        },
        trails: [],
      },
    });

    const steps = section(model, 'intervalInfo');
    expect(steps).toMatchObject({
      title: 'Progress',
      summary: '2 steps · 150 score in total',
    });
    expect(steps?.track).toEqual([
      {
        path: 'intervalInfo.intervalObjectives[0]',
        goal: '5',
        gain: '100 score',
        link: expect.objectContaining({ table: OBJECTIVES, hash: 5001, label: 'Slay' }),
        rewards: [expect.objectContaining({ table: ITEMS, hash: 6001, label: 'Shard' })],
      },
      {
        path: 'intervalInfo.intervalObjectives[1]',
        goal: '10',
        gain: '50 score',
        link: expect.objectContaining({ table: OBJECTIVES, hash: 5002, label: 'Slay' }),
        rewards: [expect.objectContaining({ table: ITEMS, hash: 6002, label: 'Engram' })],
      },
    ]);
  });

  it('merges activity requirement lists, badging only rules that differ', () => {
    const data = {
      displayProperties: { name: 'Raid' },
      originalDisplayProperties: { name: 'Raid Old' },
      selectionScreenDisplayProperties: { name: 'Raid Listed', description: 'Team up' },
      requirements: {
        leaderRequirementLabels: [
          { displayString: 'Be leader' },
          { displayString: 'Shared rule' },
          { displayString: '  ' },
        ],
        fireteamRequirementLabels: [
          { displayString: 'Shared rule' },
          { displayString: 'Fireteam only' },
        ],
      },
      matchmaking: { minParty: 2, maxParty: 6, maxPlayers: 12 },
    };
    const model = build(ACTIVITY, data);

    expect(fact(model, 'originalDisplayProperties.name')).toMatchObject({
      label: 'Original name',
      text: 'Raid Old',
    });
    expect(fact(model, 'selectionScreenDisplayProperties.name')).toMatchObject({
      label: 'Listed as',
      text: 'Raid Listed',
    });
    expect(fact(model, 'matchmaking')).toMatchObject({
      label: 'Fireteam',
      text: '2–6, 12 players in total',
    });
    expect(model.texts).toContainEqual({
      path: 'selectionScreenDisplayProperties.description',
      text: 'Team up',
      tone: 'body',
    });

    const requirements = section(model, 'requirements');
    expect(requirements).toMatchObject({ title: 'Requirements' });
    expect(requirements?.rows.map((row) => [row.title, row.badges, row.path])).toEqual([
      ['Be leader', ['Leader'], 'requirements.leaderRequirementLabels[0]'],
      ['Shared rule', [], 'requirements.leaderRequirementLabels[1]'],
      ['Fireteam only', ['Fireteam'], 'requirements.fireteamRequirementLabels[1]'],
    ]);
  });

  it('renders hash-keyed maps with resolved keys and scalar entries', () => {
    const model = build(
      'DestinyTestDefinition',
      {
        displayProperties: { name: 'Map Test' },
        stats: {
          '1001': { value: 10 },
          '1002': { value: 20 },
          '1003': { value: 0 },
        },
        objectives: {
          '777': 5,
          '778': 'text',
        },
      },
      {
        refs: {
          [`${STATS}:1001`]: summary(STATS, 1001, 'Impact'),
          [`${OBJECTIVES}:777`]: summary(OBJECTIVES, 777, 'Kill'),
        },
      },
    );

    const stats = section(model, 'stats');
    expect(stats?.rows).toHaveLength(2);
    expect(stats?.rows[0]).toMatchObject({
      title: 'Impact',
      subtitle: 'Value 10',
      path: 'stats.1001',
      link: { table: STATS, hash: 1001, label: 'Impact' },
    });
    expect(stats?.rows[1]).toMatchObject({
      title: 'Stat 2',
      subtitle: 'Value 20',
      path: 'stats.1002',
    });
    expect(stats?.rows[1]?.link).toBeUndefined();
    expect(stats?.rows.some((row) => row.path === 'stats.1003')).toBe(false);

    expect(fact(model, 'objectives.777', 'Kill')).toMatchObject({ text: '5' });
    expect(model.technical.find((entry) => entry.path === 'objectives.778')).toMatchObject({
      label: 'Objectives 778',
      text: 'text',
    });
  });

  it('sorts wide media first and drops duplicates, missing icons, icons, and watermarks', () => {
    const model = build('DestinyTestDefinition', {
      displayProperties: {
        name: 'Art',
        icon: '/common/destiny2_content/icons/a.png',
        iconWatermark: '/common/destiny2_content/icons/watermark.png',
      },
      screenshot: '/common/destiny2_content/screenshots/wide.jpg',
      backgroundImage: '/common/destiny2_content/icons/a.png',
      detailIcon: '/common/destiny2_content/icons/missing_icon_d2.png',
      previewImagePath: '/common/destiny2_content/screenshots/preview.jpg',
      icon: '/common/destiny2_content/icons/b.png',
      smallIcon: '/common/destiny2_content/icons/c.png',
      watermark: '/common/destiny2_content/icons/other-watermark.png',
    });

    expect(model.media.map((media) => ({
      path: media.path,
      label: media.label,
      image: media.image,
      isWide: media.isWide,
    }))).toEqual([
      {
        path: 'screenshot',
        label: 'Screenshot',
        image: '/common/destiny2_content/screenshots/wide.jpg',
        isWide: true,
      },
      {
        path: 'previewImagePath',
        label: 'Preview',
        image: '/common/destiny2_content/screenshots/preview.jpg',
        isWide: true,
      },
      {
        path: 'icon',
        label: 'Icon',
        image: '/common/destiny2_content/icons/b.png',
        isWide: false,
      },
      {
        path: 'smallIcon',
        label: 'Small icon',
        image: '/common/destiny2_content/icons/c.png',
        isWide: false,
      },
    ]);
    expect(model.technical).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: 'displayProperties.iconWatermark',
        text: '/common/destiny2_content/icons/watermark.png',
        raw: '/common/destiny2_content/icons/watermark.png',
      }),
      expect.objectContaining({
        path: 'watermark',
        text: '/common/destiny2_content/icons/other-watermark.png',
      }),
    ]));
  });

  it('counts the retired plugs of a plug set, and draws the curves of a stat group', () => {
    const plugSet = build('DestinyPlugSetDefinition', {
      displayProperties: { name: 'Barrels' },
      reusablePlugItems: [
        { plugItemHash: 7001, currentlyCanRoll: true, craftingRequirements: { requiredLevel: 5 } },
        { plugItemHash: 7002, currentlyCanRoll: false },
        { plugItemHash: 7003 },
      ],
    }, {
      refs: {
        [`${ITEMS}:7001`]: summary(ITEMS, 7001, 'Rifled'),
        [`${ITEMS}:7002`]: summary(ITEMS, 7002, 'Smooth'),
      },
    });
    const plugs = section(plugSet, 'reusablePlugItems');
    expect(plugs).toMatchObject({
      title: 'Plugs',
      summary: '3, 1 retired',
    });
    expect(plugs?.rows.map((row) => [row.title, row.badges, row.isRetired, row.path])).toEqual([
      ['Rifled', ['Level 5'], undefined, 'reusablePlugItems[0]'],
      ['Smooth', [], true, 'reusablePlugItems[1]'],
      ['Item 7003', [], undefined, 'reusablePlugItems[2]'],
    ]);

    const statGroup = build('DestinyStatGroupDefinition', {
      displayProperties: { name: 'Weapon Stats' },
      maximumValue: 100,
      scaledStats: [
        {
          statHash: 8001,
          maximumValue: 100,
          displayAsNumeric: true,
          displayInterpolation: [{ value: 0, weight: 0 }, { value: 100, weight: 50 }],
        },
        {
          statHash: 8002,
          maximumValue: 50,
          displayInterpolation: [{ value: 0, weight: 0 }, { value: 50, weight: 25 }],
        },
      ],
    }, {
      refs: {
        [`${STATS}:8001`]: summary(STATS, 8001, 'Impact'),
        [`${STATS}:8002`]: summary(STATS, 8002, 'Range'),
      },
    });
    expect(fact(statGroup, 'maximumValue')).toMatchObject({ label: 'Maximum', text: '100' });
    const scaled = section(statGroup, 'scaledStats');
    expect(scaled).toMatchObject({ title: 'Displayed stats' });
    expect(scaled?.rows.map((row) => ({
      title: row.title,
      badges: row.badges,
      subtitle: row.subtitle,
      curve: row.curve,
      path: row.path,
    }))).toEqual([
      {
        title: 'Impact',
        badges: ['Shown as number'],
        subtitle: '0 → 0, 100 → 50',
        curve: [[0, 0], [100, 50]],
        path: 'scaledStats[0]',
      },
      {
        title: 'Range',
        badges: ['Max 50'],
        subtitle: '0 → 0, 50 → 25',
        curve: [[0, 0], [50, 25]],
        path: 'scaledStats[1]',
      },
    ]);
  });

  it('lists set bonuses with the pieces each needs', () => {
    const PERKS = 'DestinySandboxPerkDefinition';
    const model = build(
      ITEMS,
      {
        displayProperties: { name: 'Greaves' },
        equippingBlock: { equipableItemSetHash: 400 },
      },
      {
        context: {
          notes: {},
          trails: [],
          setBonuses: [
            { perk: summary(PERKS, 401, 'Tension'), pieces: 2, description: 'Faster reloads.' },
            { perk: summary(PERKS, 402, 'Release'), pieces: 4, description: 'More damage.' },
          ],
        },
      },
    );

    expect(section(model, SET_BONUSES)).toMatchObject({
      title: 'Set bonuses',
      path: 'equippingBlock.equipableItemSetHash',
      rows: [
        {
          title: 'Tension',
          badges: ['2 pieces'],
          description: 'Faster reloads.',
          link: { table: PERKS, hash: 401 },
        },
        {
          title: 'Release',
          badges: ['4 pieces'],
          description: 'More damage.',
          link: { table: PERKS, hash: 402 },
        },
      ],
    });
    expect(section(build(ITEMS, { displayProperties: { name: 'Hat' } }), SET_BONUSES)).toBeUndefined();
  });

  it('keeps the requirement of a titled group in its heading', () => {
    const model = build(
      'DestinyArtifactDefinition',
      {
        displayProperties: { name: 'Artifact' },
        tiers: [
          { displayTitle: 'Tier 1', items: [{ itemHash: 1001 }] },
          {
            displayTitle: 'Tier 2',
            minimumUnlockPointsUsedRequirement: 3,
            items: [{ itemHash: 1002 }],
          },
        ],
      },
      {
        refs: {
          [`${ITEMS}:1001`]: summary(ITEMS, 1001, 'Mod A'),
          [`${ITEMS}:1002`]: summary(ITEMS, 1002, 'Mod B'),
        },
      },
    );

    expect(section(model, 'tiers')?.rows.map(({ title, group }) => [title, group])).toEqual([
      ['Mod A', 'Tier 1'],
      ['Mod B', 'Tier 2 (3 unlocks needed)'],
    ]);
  });

  it('flags equal-looking rows only when they lead to different definitions', () => {
    const rowsOf = (rewards: unknown[]) =>
      section(
        build(ACTIVITY, { displayProperties: { name: 'Strike' }, rewards }, {
          refs: {
            [`${ITEMS}:1001`]: summary(ITEMS, 1001, 'Gun'),
            [`${ITEMS}:1002`]: summary(ITEMS, 1002, 'Gun'),
          },
        }),
        'rewards',
      )!.rows;

    expect(
      rowsOf([{ rewardItems: [{ itemHash: 1001 }, { itemHash: 1002 }] }]).map((row) => row.isAmbiguous),
    ).toEqual([true, true]);
    expect(
      rowsOf([{ rewardItems: [{ itemHash: 1001 }] }]).some((row) => row.isAmbiguous),
    ).toBe(false);
  });

  it('ignores the placeholder picture of definitions without an icon', () => {
    expect(realIcon('https://www.bungie.net/img/misc/missing_icon_d2.png')).toBeUndefined();
    expect(realIcon('https://www.bungie.net/common/icon.jpg')).toBe('https://www.bungie.net/common/icon.jpg');
    expect(realIcon(undefined)).toBeUndefined();
  });
});
