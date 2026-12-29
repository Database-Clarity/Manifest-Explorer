import type {
  DefinitionDetailPayload,
  DefinitionRef,
  OverviewContext,
  OverviewRefNote,
  OverviewStat,
  ResolvedHashSummary,
} from '../types/manifest';
import { annotateEnumField } from './enums';
import {
  bungieAssetUrl,
  getTargetTablesForField,
  isTablelessField,
  getTargetTablesForObjectKey,
  isBungieImagePath,
  toSignedHash,
  toUnsignedHash,
} from './hash';
import {
  formatMinutes,
  formatObjectiveGoal,
  formatOverviewDate,
  formatOverviewNumber,
  formatSeconds,
  humanizeField,
  hasPlayerValues,
  splitWords,
  toPlainText,
} from './overviewFormat';
import {
  COMMON_SKIP,
  FIELD_LABELS,
  FLAG_LABELS,
  OVERVIEW_PROFILES,
  TECHNICAL_FLAGS,
  type OverviewProfile,
} from './overviewProfiles';
import { getFriendlyTableName, getShortTableName } from './tables';

/** A definition the Overview can open, with everything needed to draw it. */
export interface OverviewLink extends DefinitionRef {
  label: string;
  subtitle?: string;
  tierType?: number;
  /** Shown in front of the name, e.g. the price of a vendor item. */
  quantity?: number;
  /** The manifest has no name for it, so `label` is the table and hash. */
  isUnnamed?: boolean;
}

export interface OverviewFact {
  /** JSON path of the source field, or of its closest container. */
  path: string;
  label: string;
  text?: string;
  /** The value as the JSON has it, where `text` is a readable form of it. */
  raw?: string;
  /** What the value is, for facts that are not a field of their own. */
  note?: string;
  links?: OverviewLink[];
  /** CSS color for a swatch. */
  color?: string;
  /** Short labels of true booleans. */
  flags?: { path: string; label: string }[];
}

export interface OverviewText {
  path: string;
  label?: string;
  text: string;
  tone: 'body' | 'flavor' | 'source' | 'note';
}

export interface OverviewMedia {
  path: string;
  label: string;
  /** Asset path as stored in the manifest. */
  image: string;
  /** Wide artwork leads the media strip; icons and masks follow. */
  isWide: boolean;
}

export interface OverviewRow {
  key: string;
  path: string;
  title: string;
  /** Primary definition of the row. */
  link?: OverviewLink;
  subtitle?: string;
  /** Field of another definition that holds the link, when the heading does not name it. */
  field?: string;
  description?: string;
  icon?: string;
  tierType?: number;
  badges: string[];
  /** Secondary definitions, e.g. costs or rewards. */
  links: OverviewLink[];
  /** Heading that groups neighbouring rows, e.g. a vendor category. */
  group?: string;
  /** The definition being inspected, inside its own list. */
  isCurrent?: boolean;
  isRetired?: boolean;
  /** The description is what tells this row from its neighbours, so it always shows. */
  isNamedByDescription?: boolean;
  /** Another row links to a different definition but reads exactly the same. */
  isAmbiguous?: boolean;
  /** Plot of a value curve as [input, output] pairs. */
  curve?: [number, number][];
}

export interface OverviewSection {
  /** Stable across definitions of a table, so layout choices can be saved. */
  id: string;
  path: string;
  title: string;
  summary?: string;
  rows: OverviewRow[];
  /** Background detail that starts collapsed. */
  isSecondary?: boolean;
  /** Milestones of one goal, drawn as a single track instead of rows. */
  track?: OverviewTrackStep[];
}

export interface OverviewTrackStep {
  path: string;
  goal: string;
  /** What reaching the goal gives, such as "10 score". */
  gain?: string;
  link: OverviewLink;
  rewards: OverviewLink[];
}

export interface OverviewModel {
  texts: OverviewText[];
  facts: OverviewFact[];
  /** Fields that say little to most readers, down to the last flag and index. */
  technical: OverviewFact[];
  media: OverviewMedia[];
  sections: OverviewSection[];
  /** Paths of lists and objects that nothing above shows. */
  unlisted: string[];
  /** Some text has a “?” where the game puts a number of the player. */
  hasPlayerValues: boolean;
}

type Json = Record<string, unknown>;

/** FNV-1 offset basis: Bungie's hash of an empty string, meaning "no target". */
const EMPTY_HASH = 2_166_136_261;
const INT_MIN = -2_147_483_648;
const INT_MAX = 2_147_483_647;
/** Bungie's placeholder, and the empty picture of cost stats. */
const EMPTY_ICONS = /missing_icon_d2|435daeef2fc277af6476f2ffb9b18bcb/;
const ITEM_TABLE = 'DestinyInventoryItemDefinition';
const OBJECTIVE_TABLE = 'DestinyObjectiveDefinition';
/** Longer strings read as prose instead of a value in the facts grid. */
const FACT_TEXT_LIMIT = 90;
const PLUG_TECHNICAL_FIELDS = [
  'inventory.bucketTypeHash',
  'inventory.maxStackSize',
  'inventory.tierTypeHash',
  'nonTransferrable',
];
const SQLITE_ID_NOTE =
  'The hash of this entry read as a signed 32-bit number. The manifest that Bungie offers as an SQLite download uses this form for its “id” column.';
const FACT_LINK_LIMIT = 12;
/** Smaller numbers are counts or positions, even if some entry has them as its hash. */
const MIN_GUESSED_HASH = 100_000;
/** Bigger ones without a known meaning are IDs, which take no separators. */
const MAX_COUNT = 100_000_000;
const ROW_TEXT_LIMIT = 120;
const MAX_DEPTH = 12;
/** Section with the perks of an armor set, on each piece of it. */
export const SET_BONUSES = 'setBonuses';
/** Heading for list entries that players never get to see. */
const HIDDEN_GROUP = 'Not shown in game';
const UNSORTED_GROUP = 'Without a category';

/** Link arrays that classify a definition instead of listing its contents. */
const FACT_LINK_FIELDS =
  /^(?:traitHashes|itemCategoryHashes|activityModeHashes|parentNodeHashes|parentHashes|parentCategoryHashes|groupedCategoryHashes|activityFamilyHashes|availableMetricCategoryNodeHashes|requiredSocketTypeHashes|eventCardCurrencyList|rewardProgressionHashList)$/;
const TECHNICAL_FIELDS =
  /(?:^(?:index|order|scope|tier|priority)$|Index|Indexes|Identifier|Identifiers|SortValue|SortOrder|Order|SortMode|Scope|Style|Priority|Behavior|Label|Ids?|IdHash|Enum|enumValue)$/;
/** Which hash of a list entry names it. Earlier wins; unlisted ones follow. */
const PRIMARY_FIELDS = [
  'itemHash',
  'plugItemHash',
  'recordHash',
  'collectibleHash',
  'metricHash',
  'presentationNodeHash',
  'craftableItemHash',
  'questItemHash',
  'activityHash',
  'objectiveHash',
  'challengeObjectiveHash',
  'intervalObjectiveHash',
  'sandboxPerkHash',
  'perkHash',
  'activityModifierHash',
  'vendorHash',
  'statTypeHash',
  'statHash',
  'hash',
];
const SECONDARY_FIELDS =
  /(?:destination|activityGraph|traitHash|requiredTrait|damageType|energyType|bucket|faction|category|loadoutRestriction|exclusionGroup)/i;
const DROPPED_ROW_FIELDS =
  /^(?:inventoryBucketHash|displayCategoryHash|directActivityModeHash|directActivityModeType|activityModeHashes|activityModeTypes|iconHash|iconSequences|hasIcon|skullIdentifierHash|activityModifierDisplayCategory|activityModifierConnotation|perkVisibility|weight|alternateWeight|activationSource|position|tierRank|replyType|itemRewardsSelection|flags)$/;
/** Definitions that are worth a link even when Bungie left them unnamed. */
const USEFUL_UNNAMED =
  /Record|Collection|PlugSet|MaterialRequirement|Progression|Vendor|StatGroup|PresentationNode|Objective|InventoryItem|SandboxPerk/;
const TITLE_FIELDS = [
  'displayTitle',
  'stepName',
  'displayName',
  'displayString',
  'title',
  'name',
  'failureMessage',
  'categoryDescription',
  'reply',
  'categoryIdentifier',
];
const DESCRIPTION_FIELDS = ['description', 'flavorLineOne', 'requirementDisplayString'];
const QUANTITY_FIELDS = new Set(['quantity', 'count', 'itemQuantity']);

/** Bungie points at a placeholder picture where a definition has no icon. */
export function realIcon(icon: string | undefined): string | undefined {
  return icon && EMPTY_ICONS.test(icon) ? undefined : icon;
}

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const asJson = (value: unknown): Json | undefined => (isJson(value) ? value : undefined);
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown): string =>
  typeof value === 'string' ? toPlainText(value).trim() : '';
const asNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/** Values Bungie writes when a field is unused. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return true;
  if (typeof value === 'number') {
    return value === 0 || value === -1 || value === EMPTY_HASH || value === INT_MIN || value === INT_MAX;
  }
  if (typeof value === 'string') return value.trim() === '' || value === '0';
  if (Array.isArray(value)) return value.every(isEmpty);
  if (typeof value === 'object') return Object.values(value).every(isEmpty);
  return false;
}

const isHashField = (field: string): boolean => /hash(?:es)?$/i.test(field);
const isMap = (value: Json): boolean => {
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => /^\d+$/.test(key));
};
const isColor = (value: Json): boolean =>
  typeof value.red === 'number' && typeof value.green === 'number' && typeof value.blue === 'number';
const isDate = (value: string): boolean => /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value);
/** `engram.cryptarch`, `ui_display_style_perk_info`: keys for code, not prose. */
const isIdentifier = (value: string): boolean =>
  !/\s/.test(value) && (/[_/]/.test(value) || /^[a-z0-9]+(?:\.[a-z0-9_]+)+$/.test(value));
const leafOf = (template: string): string =>
  template.slice(template.lastIndexOf('.') + 1).replace(/[[\]{}]+/g, '');
const join = (path: string, field: string): string => (path ? `${path}.${field}` : field);

function toCssColor(color: Json): string {
  return `rgb(${[color.red, color.green, color.blue].map((part) => Number(part) || 0).join(' ')})`;
}

class OverviewBuilder {
  readonly model: OverviewModel = {
    texts: [],
    facts: [],
    technical: [],
    media: [],
    sections: [],
    unlisted: [],
    hasPlayerValues: false,
  };
  readonly data: Json;
  readonly table: string;
  readonly profile: OverviewProfile;
  private readonly flags: { path: string; label: string }[] = [];
  private readonly images = new Set<string>();
  private readonly skip: Set<string>;
  private readonly technicalPaths: ReadonlySet<string>;
  /** Template path of every fact, used to order them. */
  private readonly templates = new Map<OverviewFact, string>();

  constructor(
    readonly detail: DefinitionDetailPayload,
    private readonly notes: Record<string, OverviewRefNote>,
    private readonly hasTrail: boolean,
  ) {
    this.data = detail.data;
    this.table = getShortTableName(detail.table);
    this.model.hasPlayerValues = hasPlayerValues(detail.data);
    this.profile = OVERVIEW_PROFILES[this.table] ?? {};
    this.skip = new Set(this.profile.skip);
    this.technicalPaths = new Set([
      ...(this.profile.technical ?? []),
      // Perks and mods inherit item fields that mean nothing for them.
      ...(this.table === 'InventoryItem' && isJson(this.data.plug) ? PLUG_TECHNICAL_FIELDS : []),
    ]);
  }

  // -- links ----------------------------------------------------------------

  toLink(summary: ResolvedHashSummary): OverviewLink {
    const link: OverviewLink = {
      table: summary.table,
      hash: summary.hash,
      label: toPlainText(summary.name) || `${getFriendlyTableName(summary.table)} ${summary.hash}`,
    };
    if (!summary.name) link.isUnnamed = true;
    const icon = realIcon(summary.icon);
    if (icon) link.icon = icon;
    if (summary.subtitle) link.subtitle = summary.subtitle;
    if (summary.tierType !== undefined) link.tierType = summary.tierType;
    return link;
  }

  resolve(field: string, parent: string | undefined, value: unknown): OverviewLink | undefined {
    const link = this.resolveLink(field, parent, value);
    if (link && field === 'tierTypeHash') {
      const inventory = asJson(this.data.inventory);
      const tierType = asNumber(inventory?.tierType);
      if (tierType !== undefined) link.tierType = tierType;
      // The tier called "Basic" is "Common" everywhere else.
      link.label = asText(inventory?.tierTypeName) || link.label;
    }
    return link;
  }

  private resolveLink(field: string, parent: string | undefined, value: unknown): OverviewLink | undefined {
    const number = asNumber(value);
    if (number === undefined || !Number.isInteger(number) || isEmpty(number)) return undefined;
    const hash = toUnsignedHash(number);
    const tables = getTargetTablesForField(field, parent);
    const refs = this.detail.resolvedRefs;
    for (const table of tables) {
      const summary = refs[`${table}:${hash}`];
      if (summary) return this.toLink(summary);
    }
    // Nothing says where this field points, so go by the number alone. Fields
    // that repeat the hash of their own entry only look like a link.
    const canGuess =
      tables.length === 0 && isHashField(field) && !isTablelessField(field) && hash >= MIN_GUESSED_HASH;
    const summary = canGuess && hash !== this.detail.hash ? refs[String(hash)] : undefined;
    return summary ? this.toLink(summary) : undefined;
  }

  /** Leave a field out of the generic walk because a specialist covered it. */
  ignore(template: string): void {
    this.skip.add(template);
  }

  noteFor(link: DefinitionRef | undefined): OverviewRefNote | undefined {
    return link ? this.notes[`${link.table}:${link.hash}`] : undefined;
  }

  goalOf(link: OverviewLink | undefined): string | undefined {
    const note = link?.table === OBJECTIVE_TABLE ? this.noteFor(link) : undefined;
    return note?.goal === undefined ? undefined : formatObjectiveGoal(note.goal, note.goalStyle);
  }

  // -- labels and values ----------------------------------------------------

  label(template: string, parent?: string): string {
    const field = leafOf(template);
    const known = this.profile.labels?.[template] ?? FIELD_LABELS[field];
    if (known) return known;
    const own = humanizeField(field.replace(/(?:Minutes|Seconds)(?:Override)?$/, '') || field);
    // "name" or "description" alone says nothing about where it came from.
    return parent && /^(?:name|description|value|type|icon|state|hash)$/.test(field)
      ? `${humanizeField(parent.replace(/DisplayProperties$/, '') || parent)} ${own.toLowerCase()}`
      : own;
  }

  title(template: string): string {
    return this.profile.titles?.[template] ?? FIELD_LABELS[leafOf(template)] ?? humanizeField(leafOf(template));
  }

  formatScalar(field: string, value: string | number, parent?: string): string {
    if (typeof value === 'string') {
      const text = asText(value);
      return (isDate(text) && formatOverviewDate(text)) || text;
    }
    const annotation = annotateEnumField(field, value, parent, this.table);
    if (annotation) return splitWords(annotation.label);
    if (/Minutes(?:Override)?$/.test(field)) return formatMinutes(value);
    if (/Seconds$/.test(field)) return formatSeconds(value);
    if (/(?:Date|Time)$/.test(field) && value > 1e9) return formatOverviewDate(value) ?? String(value);
    if (isHashField(field)) return String(toUnsignedHash(value));
    return Number.isInteger(value) && value >= MAX_COUNT ? String(value) : formatOverviewNumber(value);
  }

  // -- output ---------------------------------------------------------------

  addFact(template: string, fact: OverviewFact, isTechnical = false): void {
    this.templates.set(fact, template);
    // A bare number says little next to named facts, unless the field itself matters.
    const isBareLink =
      !this.profile.first?.includes(template) &&
      fact.links !== undefined &&
      fact.links.every(({ isUnnamed }) => isUnnamed);
    if (isTechnical || isBareLink || this.technicalPaths.has(template)) this.model.technical.push(fact);
    else this.model.facts.push(fact);
  }

  addText(text: OverviewText): void {
    if (!text.text || this.model.texts.some((other) => other.text === text.text)) return;
    this.model.texts.push(text);
  }

  addImage(path: string, field: string, image: string, parent?: string, position?: number): void {
    const trimmed = image.trim();
    if (EMPTY_ICONS.test(trimmed) || this.images.has(trimmed)) return;
    this.images.add(trimmed);
    const isWide =
      /screenshot|pgcr|background(?!$)|hero|preview|highResImage|theme|^image$|largeIcon/i.test(field) &&
      !/watermark|rankIcon/i.test(field);
    const number = position === undefined ? '' : ` ${position + 1}`;
    this.model.media.push({
      path,
      label: `${
        FIELD_LABELS[field] ??
        humanizeField(
          (/^(?:icon|image)$/.test(field) && parent && parent !== 'displayProperties'
            ? `${parent} ${field}`
            : field
          ).replace(/(?:Image)?Paths?$|Transparent(?=Icon$)/, ''),
        )
      }${number}`,
      image: trimmed,
      isWide,
    });
  }

  /**
   * Bungie lists the same requirement once per audience or stage. Show each
   * text once and badge it only when it does not apply to all of them.
   */
  addRequirements(
    template: string,
    lists: readonly (readonly [path: string, badge: string, textField: string, values: unknown])[],
  ): void {
    const known = new Map<string, OverviewRow>();
    const present = lists.filter(([, , , values]) => asList(values).length > 0);
    for (const [path, badge, textField, values] of present) {
      asList(values).forEach((raw, index) => {
        const text = asText(asJson(raw)?.[textField]);
        if (!text) return;
        const row = known.get(text) ?? textRow(`${path}[${index}]`, text);
        if (!row.badges.includes(badge)) row.badges.push(badge);
        known.set(text, row);
      });
    }
    const rows = [...known.values()];
    for (const row of rows) if (row.badges.length === lists.length) row.badges = [];
    this.addSection(template, template, rows, undefined, 'Requirements');
  }

  addSection(template: string, path: string, rows: OverviewRow[], summary?: string, title?: string): void {
    if (rows.length === 0) return;
    const section: OverviewSection = {
      id: template,
      path,
      title: title ?? this.title(template),
      rows: stableSort(rows, ({ group }) => Number(group === HIDDEN_GROUP || group === UNSORTED_GROUP)),
    };
    markAmbiguousRows(section.rows);
    if (summary) section.summary = summary;
    if (this.profile.secondary?.includes(template)) section.isSecondary = true;
    this.model.sections.push(section);
  }

  // -- generic walk ---------------------------------------------------------

  walk(value: Json, path: string, template: string, parent: string | undefined, depth = 0): void {
    if (depth > MAX_DEPTH) return;
    for (const [field, child] of Object.entries(value)) {
      const childTemplate = join(template, field);
      if (this.skip.has(childTemplate) || COMMON_SKIP.has(childTemplate)) continue;
      const isMeaningfulZero = child === 0 && this.profile.zeros?.includes(childTemplate);
      if (isEmpty(child) && !isMeaningfulZero) continue;
      if (/ByGenderHash$/.test(field)) continue;
      const childPath = join(path, field);
      const isTechnical = this.technicalPaths.has(childTemplate);
      if (Array.isArray(child)) {
        this.walkArray(child, childPath, childTemplate, field, parent, isTechnical);
      } else if (isJson(child)) {
        this.walkObject(child, childPath, childTemplate, field, depth);
      } else {
        this.addScalar(child, childPath, childTemplate, field, parent, isTechnical);
      }
    }
  }

  private walkObject(child: Json, path: string, template: string, field: string, depth: number): void {
    if (isColor(child)) {
      this.addFact(template, {
        path,
        label: this.label(template),
        text: `${Number(child.red)}, ${Number(child.green)}, ${Number(child.blue)}`,
        color: toCssColor(child),
      });
      return;
    }
    if (!isMap(child)) {
      this.walk(child, path, template, field, depth + 1);
      return;
    }
    const entries = Object.entries(child).filter(([, entry]) => !isEmpty(entry));
    if (entries.every(([, entry]) => isJson(entry))) {
      this.addSection(
        template,
        path,
        mergeRows(
          entries.flatMap(([key, entry], position) =>
            this.buildRows(entry as Json, join(path, key), `${template}{}`, field, position, key),
          ),
        ),
      );
      return;
    }
    for (const [key, entry] of entries) {
      const link = this.resolveKey(field, key);
      if (typeof entry === 'string' || typeof entry === 'number') {
        this.addFact(
          template,
          { path: join(path, key), label: link?.label ?? `${this.label(template)} ${key}`, text: this.formatScalar(field, entry) },
          !link,
        );
      }
    }
  }

  resolveKey(field: string, key: string): OverviewLink | undefined {
    for (const table of getTargetTablesForObjectKey(field)) {
      const summary = this.detail.resolvedRefs[`${table}:${key}`];
      if (summary) return this.toLink(summary);
    }
    return undefined;
  }

  private addScalar(
    value: unknown,
    path: string,
    template: string,
    field: string,
    parent: string | undefined,
    isTechnical: boolean,
  ): void {
    if (value === true) {
      const label = FLAG_LABELS[field] ?? humanizeField(field.replace(/^(?:is|has)(?=[A-Z])/, ''));
      if (isTechnical || TECHNICAL_FLAGS.has(field)) {
        this.addFact(template, { path, label: humanizeField(field), text: 'true' }, true);
      } else {
        this.flags.push({ path, label });
      }
      return;
    }
    if (typeof value === 'string') {
      if (isBungieImagePath(value) && !isTechnical) {
        this.addImage(path, field, value, parent);
        return;
      }
      const text = this.formatScalar(field, value, parent);
      if (isTechnical || isIdentifier(text) || TECHNICAL_FIELDS.test(field)) {
        this.addFact(template, { path, label: this.label(template, parent), text, raw: value }, true);
      } else if (text.length > FACT_TEXT_LIMIT || text.includes('\n')) {
        this.addText({ path, label: this.label(template, parent), text, tone: 'note' });
      } else {
        this.addFact(template, { path, label: this.label(template, parent), text });
      }
      return;
    }
    if (typeof value !== 'number') return;
    const link = this.resolve(field, parent ?? this.table, value);
    const label = this.label(template, parent);
    // "Any class" and "does not stack" are the norm, not information.
    if (!isTechnical && ((field === 'classType' && value === 3) || (field === 'maxStackSize' && value === 1))) return;
    if (link) {
      this.addFact(
        template,
        { path, label, links: [link] },
        isTechnical || (link.isUnnamed && (!USEFUL_UNNAMED.test(link.table) || field === 'bucketTypeHash')),
      );
      return;
    }
    // An enum the app has no names for is just a number to the reader.
    const isUnknownEnum = /type$/i.test(field) && !annotateEnumField(field, value, parent, this.table);
    this.addFact(
      template,
      { path, label, text: this.formatScalar(field, value, parent), raw: String(value) },
      isTechnical ||
        isHashField(field) ||
        isUnknownEnum ||
        (TECHNICAL_FIELDS.test(field) && !this.profile.first?.includes(template)),
    );
  }

  private walkArray(
    values: unknown[],
    path: string,
    template: string,
    field: string,
    parent: string | undefined,
    isTechnical: boolean,
  ): void {
    const present = values
      .map((value, index) => ({ value, path: `${path}[${index}]`, index }))
      .filter(({ value }) => !isEmpty(value));
    const first = present[0]?.value;

    if (isJson(first)) {
      const rows = present.map(({ value, path: rowPath, index }) =>
        isJson(value) ? this.buildRows(value, rowPath, `${template}[]`, field, index) : [],
      );
      const merged = mergeRows(rows.flat());
      if (isTechnical) {
        const links = uniqueLinks(merged.flatMap(({ link }) => (link ? [link] : [])));
        const shown =
          links.length > 0 && links.length <= FACT_LINK_LIMIT ? { links } : { text: countOf(values.length) };
        this.addFact(template, { path, label: this.title(template), ...shown }, true);
        return;
      }
      // Entries that hold a list of their own make more rows than the JSON has entries.
      const summary = !rows.some(({ length }) => length > 1)
        ? shareOf(merged.length, present.length)
        : values.length > 1
          ? `${merged.length.toLocaleString()} in ${countOf(values.length)}`
          : undefined;
      this.addSection(template, path, merged, summary);
      return;
    }

    if (typeof first === 'string') {
      const strings = present.map((entry) => ({ ...entry, text: asText(entry.value) }));
      if (strings.every(({ text }) => isBungieImagePath(text))) {
        for (const { text, path: imagePath, index } of strings) {
          this.addImage(imagePath, field, text, parent, strings.length > 1 ? index : undefined);
        }
      } else if (isTechnical || strings.every(({ text }) => isIdentifier(text))) {
        const text = [...new Set(strings.map((entry) => entry.text))].join(', ');
        this.addFact(template, { path, label: this.title(template), text }, true);
      } else {
        const rows = mergeRows(strings.map(({ text, path: rowPath }) => textRow(rowPath, text)));
        this.addSection(template, path, rows, shareOf(rows.length, present.length));
      }
      return;
    }

    if (typeof first !== 'number') return;
    const links = present.map((entry) => ({
      ...entry,
      link: this.resolve(field, parent ?? this.table, entry.value),
    }));
    if (links.some(({ link }) => link)) {
      if (field === 'parentNodeHashes' && this.hasTrail) return;
      if (FACT_LINK_FIELDS.test(field) || isTechnical) {
        const label = this.label(template);
        const resolved = links.flatMap(({ link }) => (link ? [link] : []));
        const named = resolved.filter((link) => !link.isUnnamed);
        const unnamed = resolved.filter((link) => link.isUnnamed);
        if (named.length > 0) this.addFact(template, { path, label, links: named });
        if (unnamed.length > 0) this.addFact(template, { path, label, links: unnamed }, true);
        return;
      }
      const rows = mergeRows(
        links.map(({ link, path: rowPath, value }) =>
          link ? this.linkRow(link, rowPath) : textRow(rowPath, String(toUnsignedHash(Number(value)))),
        ),
      );
      this.addSection(template, path, rows, shareOf(rows.length, present.length));
      return;
    }
    const isHash = isHashField(field);
    const texts = present.map(({ value }) => this.formatScalar(field, value as number, parent));
    this.addFact(
      template,
      {
        path,
        label: this.label(template),
        text: texts.length > FACT_LINK_LIMIT ? countOf(texts.length) : texts.join(', '),
      },
      isHash || TECHNICAL_FIELDS.test(field),
    );
  }

  // -- rows -----------------------------------------------------------------

  linkRow(link: OverviewLink, path: string, extra: Partial<OverviewRow> = {}): OverviewRow {
    const row: OverviewRow = {
      key: path,
      path,
      title: link.label,
      link,
      badges: [],
      links: [],
      ...extra,
    };
    const note = this.noteFor(link);
    const goal = this.goalOf(link);
    if (goal) row.badges = [`Goal ${goal}`, ...row.badges];
    if (!row.description && note?.description) {
      row.description = toPlainText(note.description);
      this.model.hasPlayerValues ||= hasPlayerValues(note.description);
    }
    if (note?.isHidden && !row.group) row.group = HIDDEN_GROUP;
    if (!row.icon && link.icon) row.icon = link.icon;
    if (row.tierType === undefined && link.tierType !== undefined) row.tierType = link.tierType;
    if (!row.subtitle && link.subtitle && link.subtitle !== getFriendlyTableName(link.table)) {
      row.subtitle = link.subtitle;
    }
    if (link.table === this.detail.table && link.hash === this.detail.hash) row.isCurrent = true;
    return row;
  }

  /**
   * Turn one list entry into rows. Entries usually name one definition and
   * qualify it; wrappers that only hold another list hand its rows up.
   */
  buildRows(
    entry: Json,
    path: string,
    template: string,
    listField: string,
    position: number,
    mapKey?: string,
  ): OverviewRow[] {
    const candidates: { link?: OverviewLink; field: string; hash: number }[] = [];
    const chips: OverviewLink[] = [];
    const nested: OverviewRow[][] = [];
    const details: string[] = [];
    const badges: string[] = [];
    let title = '';
    let description = '';
    let icon: string | undefined;

    const visit = (value: Json, valuePath: string, valueTemplate: string, parent: string): void => {
      for (const [field, child] of Object.entries(value)) {
        const childPath = join(valuePath, field);
        const childTemplate = join(valueTemplate, field);
        const isMeaningfulZero = child === 0 && this.profile.zeros?.includes(childTemplate);
        if ((isEmpty(child) && !isMeaningfulZero) || DROPPED_ROW_FIELDS.test(field)) continue;
        if (this.skip.has(childTemplate)) continue;
        if (Array.isArray(child)) {
          this.collectNested(child, childPath, childTemplate, field, parent, chips, nested);
          continue;
        }
        if (isJson(child)) {
          if (isMap(child)) {
            this.collectNested(
              Object.values(child),
              childPath,
              childTemplate,
              field,
              parent,
              chips,
              nested,
              Object.keys(child),
            );
          } else {
            visit(child, childPath, childTemplate, /displayproperties|overrideDisplay/i.test(field) ? parent : field);
          }
          continue;
        }
        if (typeof child === 'string') {
          const text = asText(child);
          if (isBungieImagePath(text)) {
            if (/icon$/i.test(field) && !EMPTY_ICONS.test(text)) icon ??= bungieAssetUrl(text);
          } else if (TITLE_FIELDS.includes(field)) {
            title ||= text;
          } else if (DESCRIPTION_FIELDS.includes(field)) {
            description ||= text;
          } else if (!isIdentifier(text) && !TECHNICAL_FIELDS.test(field)) {
            const shown = this.formatScalar(field, text, parent);
            if (shown.length > ROW_TEXT_LIMIT) description ||= shown;
            else details.push(isDate(text) ? `${this.label(childTemplate)} ${shown}` : shown);
          }
          continue;
        }
        if (child === true) {
          if (!TECHNICAL_FLAGS.has(field) && !this.technicalPaths.has(childTemplate)) {
            badges.push(FLAG_LABELS[field] ?? humanizeField(field.replace(/^(?:is|has)(?=[A-Z])/, '')));
          }
          continue;
        }
        const number = asNumber(child);
        if (number === undefined) continue;
        const link = this.resolve(field, parent, number);
        const tables = link || isHashField(field) ? getTargetTablesForField(field, parent) : [];
        if (link || (isHashField(field) && tables.length > 0)) {
          candidates.push({ link, field, hash: toUnsignedHash(number) });
        } else if (QUANTITY_FIELDS.has(field)) {
          if (number > 1 || this.profile.zeros?.includes(childTemplate)) {
            badges.unshift(`×${number.toLocaleString()}`);
          }
        } else if (
          !isHashField(field) &&
          !TECHNICAL_FIELDS.test(field) &&
          !this.technicalPaths.has(childTemplate)
        ) {
          if (/type$/i.test(field) && !annotateEnumField(field, number, parent, this.table)) continue;
          if (/Multiplier$/.test(field) && number === 1) continue;
          if (field === 'requiredSetCount') badges.push(`${number} pieces`);
          else if (field === 'minimumUnlockPointsUsedRequirement') details.push(`${number} unlocks needed`);
          else details.push(`${this.label(childTemplate)} ${this.formatScalar(field, number, parent)}`);
        }
      }
    };
    visit(entry, path, template, listField);

    const rank = (field: string): number => {
      const index = PRIMARY_FIELDS.indexOf(field);
      if (index >= 0) return index;
      return SECONDARY_FIELDS.test(field) ? 200 : 100;
    };
    if (mapKey) {
      const link = this.resolveKey(listField, mapKey);
      if (link) candidates.push({ link, field: listField, hash: link.hash });
    }
    candidates.sort((a, b) => Number(!a.link) - Number(!b.link) || rank(a.field) - rank(b.field));
    const primary = candidates[0];
    const isWrapper = !title && !primary && details.length === 0 && !description;
    if (isWrapper) return nested.flat();

    // A titled entry with its own list ("Rewards" holding items) groups it.
    const isHeading = title !== '' && !primary && !description && nested.length === 1;
    if (isHeading && nested[0]!.some((row) => row.link)) {
      const heading = details.length > 0 ? `${title} (${details.join(', ')})` : title;
      return nested[0]!.map((row) => ({ ...row, group: row.group ?? heading }));
    }

    const links = [...chips];
    for (const { link } of candidates.slice(1)) {
      if (!link || link.hash === primary?.link?.hash) continue;
      if (!link.isUnnamed || USEFUL_UNNAMED.test(link.table)) links.push(link);
    }
    for (const row of nested.flat()) {
      if (!row.link || (row.link.isUnnamed && !USEFUL_UNNAMED.test(row.link.table))) continue;
      const quantity = row.badges.map((badge) => /^×([\d,.\s]+)$/.exec(badge)?.[1]).find(Boolean);
      const chip = { ...row.link };
      if (quantity) chip.quantity = Number(quantity.replace(/\D/g, ''));
      links.push(chip);
    }

    const extra: Partial<OverviewRow> = { badges, links: uniqueLinks(links) };
    if (details.length > 0) extra.subtitle = details.join(' · ');
    if (description) extra.description = description;
    if (icon) extra.icon = icon;
    if (primary?.link) {
      const row = this.linkRow(primary.link, path, extra);
      if (title && title !== primary.link.label && !isIdentifier(title)) {
        row.title = title;
        const parts = primary.link.isUnnamed ? details : [primary.link.label, ...details];
        if (parts.length > 0) row.subtitle = parts.join(' · ');
        else delete row.subtitle;
      }
      return [row];
    }
    const fallback = primary
      ? `${getFriendlyTableName(getTargetTablesForField(primary.field, listField)[0] ?? '')} ${primary.hash}`.trim()
      : `${singular(humanizeField(listField))} ${position + 1}`;
    return [{ ...textRow(path, title || fallback), ...extra }];
  }

  private collectNested(
    values: unknown[],
    path: string,
    template: string,
    field: string,
    parent: string,
    chips: OverviewLink[],
    nested: OverviewRow[][],
    keys?: string[],
  ): void {
    const rows: OverviewRow[] = [];
    values.forEach((value, index) => {
      if (isEmpty(value)) return;
      if (isJson(value)) {
        const key = keys?.[index];
        const childPath = key ? join(path, key) : `${path}[${index}]`;
        rows.push(...this.buildRows(value, childPath, `${template}${key ? '{}' : '[]'}`, field, index, key));
      } else {
        const link = this.resolve(field, parent, value);
        if (link) chips.push(link);
      }
    });
    if (rows.length > 0) nested.push(rows);
  }

  finish(): OverviewModel {
    const { model, profile } = this;
    if (this.flags.length > 0) {
      model.facts.push({ path: this.flags[0]!.path, label: 'Flags', flags: this.flags });
    }
    const factOrder = new Map((profile.first ?? []).map((template, index) => [template, index]));
    const orderOf = (fact: OverviewFact): number => {
      if (fact.flags) return 1000;
      if (fact.color) return 900;
      return factOrder.get(this.templates.get(fact) ?? '') ?? 100;
    };
    model.facts = stableSort(model.facts, orderOf);
    const sectionOrder = new Map((profile.sections ?? []).map((id, index) => [id, index]));
    model.sections = stableSort(model.sections, (section) => sectionOrder.get(section.id) ?? 100);
    // Bungie often files one name under two related fields; the first is enough.
    const valueOf = (label: string): string | undefined => {
      const fact = model.facts.find((candidate) => candidate.label === label);
      return fact?.links?.[0]?.label ?? fact?.text;
    };
    for (const [kept, repeated] of [
      ['Slot', 'Bucket'],
      ['Type', 'Item subtype'],
      ['Destination', 'Place'],
      ['Mode', 'Modes'],
    ] as const) {
      const value = valueOf(kept);
      model.facts = model.facts.filter(
        (fact) =>
          fact.label !== repeated ||
          value === undefined ||
          (fact.links?.length ?? 1) > 1 ||
          (fact.links?.[0]?.label ?? fact.text) !== value,
      );
    }
    // A perk often repeats the description of the item that grants it.
    const stated = new Set(model.texts.map(({ text }) => text));
    for (const row of model.sections.flatMap(({ rows }) => rows)) {
      if (!row.isNamedByDescription && row.description && stated.has(row.description)) {
        delete row.description;
      }
    }
    // The inspector header shows the icon already, and watermarks only make
    // sense on top of it. The JSON still lists both.
    model.media = stableSort(
      model.media.filter(({ path }) => path !== 'displayProperties.icon' && !/watermark/i.test(path)),
      (media) => Number(!media.isWide),
    );

    // A tracker often repeats its description as the name of its objective.
    const plain = (text: string): string => text.replace(/\s+/g, ' ');
    const said = new Set(model.texts.map(({ text }) => plain(text)));
    for (const link of model.facts.flatMap(({ links = [] }) => links)) {
      if (said.has(plain(link.label))) link.label = `${getFriendlyTableName(link.table)} ${link.hash}`;
    }

    this.addRest(this.data, '', '', undefined);
    const { hash } = this.detail;
    const index = asNumber(this.data.index);
    model.technical.unshift(
      { path: 'hash', label: 'Hash', text: String(hash) },
      ...(toSignedHash(hash) === hash
        ? []
        : [{ path: 'hash', label: 'SQLite ID', text: String(toSignedHash(hash)), note: SQLITE_ID_NOTE }]),
      ...(index === undefined ? [] : [{ path: 'index', label: 'Index', text: String(index) }]),
    );
    return model;
  }

  /** Account for every field that has no place yet, so none goes missing silently. */
  private addRest(value: Json, path: string, template: string, parent: string | undefined): void {
    const { facts, technical, texts, media, sections, unlisted } = this.model;
    const used = new Set(
      [
        ...[...facts, ...technical].flatMap((fact) => [fact, ...(fact.flags ?? [])]),
        ...[...texts, ...media, ...sections],
        ...sections.flatMap(({ rows }) => rows),
      ].map((entry) => entry.path),
    );
    for (const [field, child] of Object.entries(value)) {
      const childPath = join(path, field);
      const childTemplate = join(template, field);
      if (isEmpty(child) || COMMON_SKIP.has(childTemplate) || childPath === 'displayProperties.icon') continue;
      // The breadcrumbs lead there.
      if (field === 'parentNodeHashes' && this.hasTrail) continue;
      const isPartlyUsed = [...used].some(
        (known) => known.startsWith(`${childPath}.`) || known.startsWith(`${childPath}[`),
      );
      if (childPath === 'displayProperties' || (isPartlyUsed && isJson(child) && !isMap(child))) {
        this.addRest(child as Json, childPath, childTemplate, field);
      } else if (isPartlyUsed || used.has(childPath)) {
        continue;
      } else if (Array.isArray(child) && child.length <= FACT_LINK_LIMIT && !child.some(isJson)) {
        const links = child.map((entry) => this.resolve(field, parent ?? this.table, entry));
        const known = links.filter((link) => link !== undefined);
        const fact: OverviewFact = { path: childPath, label: this.label(childTemplate, parent) };
        if (known.length === child.length) fact.links = known;
        else fact.text = child.map(String).join(', ');
        this.addFact(childTemplate, fact, true);
      } else if (typeof child === 'object') {
        unlisted.push(childPath);
      } else {
        this.addScalar(child, childPath, childTemplate, field, parent, true);
      }
    }
  }
}

function stableSort<T>(values: T[], order: (value: T) => number): T[] {
  return values
    .map((value, index) => ({ value, index, order: order(value) }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map(({ value }) => value);
}

/** How much of a list is shown, unless that is all of it. Blank entries do not count. */
function shareOf(shown: number, total: number): string | undefined {
  return shown < total ? `${shown.toLocaleString()} of ${total.toLocaleString()}` : undefined;
}

function countOf(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'entry' : 'entries'}`;
}

function singular(text: string): string {
  if (/ies$/.test(text)) return text.replace(/ies$/, 'y');
  return text.replace(/([^s])s$/, '$1');
}

function textRow(path: string, title: string): OverviewRow {
  return { key: path, path, title, badges: [], links: [] };
}

function uniqueLinks(links: OverviewLink[]): OverviewLink[] {
  const seen = new Set<string>();
  return links.filter((link) => {
    const key = `${link.table}:${link.hash}:${link.quantity ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Flag rows a reader could only tell apart by hash. */
export function markAmbiguousRows(rows: OverviewRow[]): void {
  const looks = rows.map((row) => [row.title, row.subtitle ?? '', ...row.badges].join('\u0000'));
  const targets = new Map<string, Set<number>>();
  rows.forEach(({ link }, index) => {
    if (!link) return;
    const look = looks[index]!;
    targets.set(look, (targets.get(look) ?? new Set()).add(link.hash));
  });
  rows.forEach((row, index) => {
    if (row.link && !row.link.isUnnamed && targets.get(looks[index]!)!.size > 1) row.isAmbiguous = true;
  });
}

/** Fold repeated entries into one row; Bungie lists many of them dozens of times. */
function mergeRows(rows: OverviewRow[]): OverviewRow[] {
  const merged = new Map<string, { row: OverviewRow; count: number }>();
  for (const row of rows) {
    const identity = [
      row.link ? `${row.link.table}:${row.link.hash}` : '',
      row.title,
      row.subtitle ?? '',
      row.description ?? '',
      row.group ?? '',
      row.badges.join('|'),
      row.links.map((link) => `${link.hash}:${link.quantity ?? ''}`).join(','),
    ].join('\u0000');
    const known = merged.get(identity);
    if (known) known.count += 1;
    else merged.set(identity, { row, count: 1 });
  }
  return [...merged.values()].map(({ row, count }) =>
    count > 1 ? { ...row, badges: [...row.badges, `Listed ${count.toLocaleString()} times`] } : row,
  );
}

// ---------------------------------------------------------------------------
// Tables whose data only makes sense when fields are combined
// ---------------------------------------------------------------------------

type Specialist = (builder: OverviewBuilder) => void;

/** Stats worth a line: everything but the unused ones that the game hides as well. */
export function listedStats(stats: readonly OverviewStat[] = []): OverviewStat[] {
  return stats.filter(({ value, isHidden }) => value !== 0 || !isHidden);
}

const describeItem: Specialist = (builder) => {
  const { data, detail } = builder;
  builder.addText({ path: 'flavorText', text: asText(data.flavorText), tone: 'flavor' });
  const source = asText(detail.overview?.collectible?.sourceString);
  builder.addText({ path: 'collectibleHash', text: source, tone: 'source' });
  builder.addText({
    path: 'displaySource',
    text: asText(data.displaySource),
    tone: source ? 'note' : 'source',
  });

  const artifact = detail.overview?.parentArtifact;
  if (artifact) {
    const link: OverviewLink = { table: ITEM_TABLE, hash: artifact.hash, label: artifact.name };
    if (artifact.icon) link.icon = artifact.icon;
    builder.addFact('artifact', { path: 'hash', label: 'Artifact', links: [link] });
  }

  // Unnamed traits still have a readable ID in the parallel `traitIds` list.
  const traitIds = asList(data.traitIds);
  if (asList(data.traitHashes).length === 0 && traitIds.length > 0) {
    builder.addFact('traitIds', { path: 'traitIds', label: 'Trait IDs', text: traitIds.join(', ') }, true);
  }

  const plug = asJson(data.plug);
  for (const [field, label, amount] of [
    ['energyCost', 'Energy cost', 'energyCost'],
    ['energyCapacity', 'Energy capacity', 'capacityValue'],
  ] as const) {
    const energy = asJson(plug?.[field]);
    const value = asNumber(energy?.[amount]);
    if (value === undefined || value <= 0) continue;
    builder.addFact(`plug.${field}`, { path: `plug.${field}`, label, text: value.toLocaleString() });
  }

  builder.addRequirements('plug', [
    ['plug.insertionRules', 'To insert', 'failureMessage', plug?.insertionRules],
    ['plug.enabledRules', 'To activate', 'failureMessage', plug?.enabledRules],
  ]);

  // The name and text of a perk already come from the plug that grants it.
  const { name } = asJson(data.displayProperties) ?? {};
  const sandboxPerks = asList(data.perks).map((raw) =>
    builder.resolve('perkHash', undefined, asJson(raw)?.perkHash),
  );
  const isRedundant = (link: OverviewLink | undefined): boolean => {
    if (!link || link.isUnnamed) return true;
    const text = builder.noteFor(link)?.description;
    return link.label === name && (!text || builder.model.texts.some((known) => known.text === text));
  };
  if (sandboxPerks.length > 0 && sandboxPerks.every(isRedundant)) {
    const links = sandboxPerks.filter((link) => link !== undefined);
    builder.addFact('perks', {
      path: 'perks',
      label: links.length === 1 ? 'Sandbox perk' : 'Sandbox perks',
      links,
    });
    builder.ignore('perks');
  }

  const effects = asList(data.investmentStats).flatMap((raw, index) => {
    const stat = asJson(raw);
    const value = asNumber(stat?.value);
    const link = builder.resolve('statTypeHash', undefined, stat?.statTypeHash);
    if (!stat || !value || !link) return [];
    const signed = plug && value > 0 ? `+${value.toLocaleString()}` : value.toLocaleString();
    const badges = stat.isConditionallyActive === true ? [signed, 'Conditional'] : [signed];
    return [builder.linkRow(link, `investmentStats[${index}]`, { badges })];
  });
  // The stats section shows these next to the numbers that they turn into.
  if (listedStats(detail.overview?.stats).length === 0) {
    const title = plug ? 'Stat effects' : 'Investment stats';
    builder.addSection('investmentStats', 'investmentStats', effects, undefined, title);
  }

  const steps = asList(asJson(data.setData)?.itemList);
  if (steps.length > 0) {
    const position = steps.findIndex((step) => {
      const hash = asNumber(asJson(step)?.itemHash);
      return hash !== undefined && toUnsignedHash(hash) === detail.hash;
    });
    if (position >= 0) {
      builder.addFact('objectives.questlineItemHash', {
        path: `setData.itemList[${position}]`,
        label: 'Quest step',
        text: `${position + 1} of ${steps.length}`,
      });
    }
    // Every step repeats the quest name; its number and task tell them apart.
    const rows = steps.flatMap((raw, index) => {
      const step = asJson(raw);
      const link = builder.resolve('itemHash', undefined, step?.itemHash);
      if (!link) return [];
      const row = builder.linkRow(link, `setData.itemList[${index}]`, { title: `Step ${index + 1}` });
      if (row.description) {
        delete row.subtitle;
        row.isNamedByDescription = true;
      } else {
        row.subtitle = link.label;
      }
      return [row];
    });
    builder.addSection('setData.itemList', 'setData.itemList', rows);
  }
};

const describePlugSet: Specialist = (builder) => {
  const plugs = asList(builder.data.reusablePlugItems);
  let retired = 0;
  const rows = plugs.flatMap((raw, index) => {
    const plug = asJson(raw);
    const hash = asNumber(plug?.plugItemHash);
    if (!plug || !hash) return [];
    const path = `reusablePlugItems[${index}]`;
    const link = builder.resolve('plugItemHash', undefined, hash) ?? {
      table: ITEM_TABLE,
      hash: toUnsignedHash(hash),
      label: `Item ${toUnsignedHash(hash)}`,
    };
    const crafting = asJson(plug.craftingRequirements);
    const level = asNumber(crafting?.requiredLevel);
    const extra: Partial<OverviewRow> = { badges: level ? [`Level ${level}`] : [] };
    if (plug.currentlyCanRoll === false) {
      retired += 1;
      extra.isRetired = true;
    }
    return [builder.linkRow(link, path, extra)];
  });
  const summary =
    retired > 0 ? `${rows.length.toLocaleString()}, ${retired.toLocaleString()} retired` : undefined;
  // Bungie lists enhanced perks after all basic ones; keep each pair together.
  const names = [...new Set(rows.map(({ title }) => title))];
  const paired = stableSort(rows, ({ title }) => names.indexOf(title));
  builder.addSection('reusablePlugItems', 'reusablePlugItems', paired, summary);
};

const describeRecord: Specialist = (builder) => {
  const titles = asJson(asJson(builder.data.titleInfo)?.titlesByGender);
  const names = [...new Set(Object.values(titles ?? {}).map(asText).filter(Boolean))];
  if (names.length > 0) {
    builder.addFact('titleInfo.titlesByGender', {
      path: 'titleInfo.titlesByGender',
      label: 'Title',
      text: names.join(' / '),
    });
  }

  const intervals = asJson(builder.data.intervalInfo);
  const rewards = asList(intervals?.intervalRewards);
  const rows = asList(intervals?.intervalObjectives).flatMap((raw, index) => {
    const step = asJson(raw);
    const link = builder.resolve('intervalObjectiveHash', undefined, step?.intervalObjectiveHash);
    const score = asNumber(step?.intervalScoreValue);
    if (!step || (!link && !score)) return [];
    const path = `intervalInfo.intervalObjectives[${index}]`;
    const links = asList(asJson(rewards[index])?.intervalRewardItems).flatMap((reward) => {
      const item = asJson(reward);
      const itemLink = builder.resolve('itemHash', undefined, item?.itemHash);
      const quantity = asNumber(item?.quantity) ?? 0;
      return itemLink ? [quantity > 1 ? { ...itemLink, quantity } : itemLink] : [];
    });
    const extra: Partial<OverviewRow> = {
      badges: score ? [`${score.toLocaleString()} score`] : [],
      links,
    };
    const step1 = `Step ${index + 1}`;
    if (!link) return [{ ...textRow(path, step1), ...extra }];
    const row = builder.linkRow(link, path, extra);
    row.subtitle = step1;
    return [row];
  });
  builder.addSection('intervalInfo', 'intervalInfo', rows);
  const section = builder.model.sections.find(({ id }) => id === 'intervalInfo');
  const steps = rows.flatMap((row): OverviewTrackStep[] => {
    const goal = builder.goalOf(row.link);
    if (!row.link || !goal) return [];
    const gain = row.badges.find((badge) => badge.endsWith(' score'));
    return [{ path: row.path, goal, link: row.link, rewards: row.links, ...(gain ? { gain } : {}) }];
  });
  // Steps that share one task differ only in how far they go.
  if (section && steps.length === rows.length && steps.length > 1) {
    if (new Set(rows.map(({ title }) => title)).size === 1) {
      const total = asList(intervals?.intervalObjectives).reduce(
        (sum: number, raw) => sum + (asNumber(asJson(raw)?.intervalScoreValue) ?? 0),
        0,
      );
      section.track = steps;
      section.summary = [
        `${steps.length} steps`,
        ...(total > 0 ? [`${total.toLocaleString()} score in total`] : []),
      ].join(' · ');
    }
  }
};

const describeVendor: Specialist = (builder) => {
  const { data } = builder;
  const categories = asList(data.displayCategories).map((raw) =>
    asText(asJson(asJson(raw)?.displayProperties)?.name),
  );
  const failures = asList(data.failureStrings).map(asText);
  const rows = asList(data.itemList).flatMap((raw, index) => {
    const sale = asJson(raw);
    const link = builder.resolve('itemHash', undefined, sale?.itemHash);
    if (!sale || !link) return [];
    const quantity = asNumber(sale.quantity) ?? 0;
    const badges = quantity > 1 ? [`×${quantity.toLocaleString()}`] : [];
    if (sale.unpurchasable === true) badges.push('Preview only');
    const links = asList(sale.currencies).flatMap((currency) => {
      const cost = asJson(currency);
      const costLink = builder.resolve('itemHash', undefined, cost?.itemHash);
      const amount = asNumber(cost?.quantity) ?? 0;
      return costLink && amount > 0 ? [{ ...costLink, quantity: amount }] : [];
    });
    const reasons = asList(sale.failureIndexes)
      .map((position) => failures[Number(position)] ?? '')
      .filter(Boolean);
    const extra: Partial<OverviewRow> = { badges, links };
    if (reasons.length > 0) extra.description = [...new Set(reasons)].join(' · ');
    const position = asNumber(sale.displayCategoryIndex) ?? -1;
    extra.group = asText(sale.displayCategory) || categories[position] || UNSORTED_GROUP;
    return [builder.linkRow(link, `itemList[${index}]`, extra)];
  });
  const merged = mergeRows(rows);
  const groups = [...new Set(merged.map((row) => row.group ?? ''))];
  const sorted = stableSort(merged, (row) => groups.indexOf(row.group ?? ''));
  builder.addSection('itemList', 'itemList', sorted, shareOf(sorted.length, asList(data.itemList).length));
};

const describeProgression: Specialist = (builder) => {
  const { data } = builder;
  const steps = asList(data.steps).flatMap((raw, index) => {
    const step = asJson(raw);
    return step ? [{ step, index, total: asNumber(step.progressTotal) ?? 0 }] : [];
  });
  if (steps.length > 0) {
    const sum = steps.reduce((total, { total: value }) => total + value, 0);
    builder.addFact('steps', { path: 'steps', label: 'Ranks', text: steps.length.toLocaleString() });
    if (sum > 0) builder.addFact('steps', { path: 'steps', label: 'Total progress', text: sum.toLocaleString() });
  }

  // Most tracks repeat one cost for a hundred ranks; show those as a range.
  const rows: OverviewRow[] = [];
  for (let start = 0; start < steps.length; ) {
    const { step, index, total } = steps[start]!;
    const name = asText(step.stepName);
    let end = start + 1;
    while (
      end < steps.length &&
      steps[end]!.total === total &&
      asText(steps[end]!.step.stepName) === name
    ) {
      end += 1;
    }
    const range = end - start > 1 ? `Ranks ${start + 1}–${end}` : `Rank ${start + 1}`;
    const row = textRow(`steps[${index}]`, name || range);
    if (name) row.subtitle = range;
    if (total > 0) row.badges = [`${total.toLocaleString()} ${end - start > 1 ? 'each' : 'progress'}`];
    const icon = asText(step.icon);
    if (icon && !EMPTY_ICONS.test(icon)) row.icon = bungieAssetUrl(icon);
    rows.push(row);
    start = end;
  }
  builder.addSection('steps', 'steps', rows, steps.length.toLocaleString());

  const rewards = asList(data.rewardItems).flatMap((raw, index) => {
    const reward = asJson(raw);
    const link = builder.resolve('itemHash', undefined, reward?.itemHash);
    if (!reward || !link) return [];
    const quantity = asNumber(reward.quantity) ?? 0;
    const track = asText(reward.uiDisplayStyle);
    const badges = quantity > 1 ? [`×${quantity.toLocaleString()}`] : [];
    if (track && !isIdentifier(track)) badges.push(splitWords(track).replace(/^./, (c) => c.toUpperCase()));
    const level = asNumber(reward.rewardedAtProgressionLevel) ?? 0;
    return [builder.linkRow(link, `rewardItems[${index}]`, { badges, group: `Rank ${level}` })];
  });
  const byRank = stableSort(rewards, (row) => Number(row.group?.slice(5)) || 0);
  builder.addSection('rewardItems', 'rewardItems', byRank);
};

const describeStatGroup: Specialist = (builder) => {
  const rows = asList(builder.data.scaledStats).flatMap((raw, index) => {
    const stat = asJson(raw);
    const link = builder.resolve('statHash', undefined, stat?.statHash);
    if (!stat || !link) return [];
    const curve = asList(stat.displayInterpolation).flatMap((point): [number, number][] => {
      const value = asNumber(asJson(point)?.value);
      const weight = asNumber(asJson(point)?.weight);
      return value === undefined || weight === undefined ? [] : [[value, weight]];
    });
    const maximum = asNumber(stat.maximumValue);
    // Most stats end at the maximum of the group, which is a fact of its own.
    const isUsual = maximum === asNumber(builder.data.maximumValue);
    const badges = maximum && !isUsual ? [`Max ${maximum.toLocaleString()}`] : [];
    if (stat.displayAsNumeric === true) badges.push('Shown as number');
    const extra: Partial<OverviewRow> = { badges };
    if (curve.length > 1) {
      const [low, high] = [curve[0]!, curve[curve.length - 1]!];
      extra.curve = curve;
      extra.subtitle = `${low[0]} → ${low[1]}, ${high[0]} → ${high[1]}`;
    }
    return [builder.linkRow(link, `scaledStats[${index}]`, extra)];
  });
  builder.addSection('scaledStats', 'scaledStats', rows);
};

/** Each look comes as an object of its own that names itself and lists its options. */
const describeCustomization: Specialist = (builder) => {
  const rows = Object.entries(builder.data).flatMap(([field, value]): OverviewRow[] => {
    const group = asJson(value);
    const options = asList(group?.options);
    if (!group || options.length === 0) return [];
    builder.ignore(field);
    const row = textRow(field, asText(group.displayName) || humanizeField(field));
    row.subtitle = `${options.length.toLocaleString()} ${options.length === 1 ? 'option' : 'options'}`;
    const category = builder.resolve('customizationCategoryHash', field, group.customizationCategoryHash);
    if (category && !category.isUnnamed && category.label !== row.title) row.links = [category];
    return [row];
  });
  builder.addSection('options', '', rows, undefined, 'Options');
};

const describeLevelRequirement: Specialist = (builder) => {
  const rows = asList(builder.data.requirementCurve).flatMap((raw, index) => {
    const point = asJson(raw);
    const level = asNumber(point?.value);
    const required = asNumber(point?.weight);
    if (level === undefined || required === undefined) return [];
    return [textRow(`requirementCurve[${index}]`, `${formatOverviewNumber(level)} → ${formatOverviewNumber(required)}`)];
  });
  builder.ignore('requirementCurve');
  builder.addSection('requirementCurve', 'requirementCurve', rows, undefined, 'Progression level → level required');
};

const describeActivity: Specialist = (builder) => {
  const { data } = builder;
  const name = asText(asJson(data.displayProperties)?.name);
  const original = asText(asJson(data.originalDisplayProperties)?.name);
  if (original && original !== name) {
    builder.addFact('originalName', {
      path: 'originalDisplayProperties.name',
      label: 'Original name',
      text: original,
    });
  }
  const selection = asJson(data.selectionScreenDisplayProperties);
  const listed = asText(selection?.name);
  if (listed && listed !== name && listed !== original) {
    builder.addFact('selectionName', {
      path: 'selectionScreenDisplayProperties.name',
      label: 'Listed as',
      text: listed,
    });
  }
  builder.addText({
    path: 'selectionScreenDisplayProperties.description',
    text: asText(selection?.description),
    tone: 'body',
  });

  const requirements = asJson(data.requirements);
  builder.addRequirements('requirements', [
    ['requirements.leaderRequirementLabels', 'Leader', 'displayString', requirements?.leaderRequirementLabels],
    ['requirements.fireteamRequirementLabels', 'Fireteam', 'displayString', requirements?.fireteamRequirementLabels],
  ]);

  const matchmaking = asJson(data.matchmaking);
  const minimum = asNumber(matchmaking?.minParty) ?? 0;
  const maximum = asNumber(matchmaking?.maxParty) ?? 0;
  const players = asNumber(matchmaking?.maxPlayers) ?? 0;
  if (maximum > 0) {
    const party = minimum > 0 && minimum < maximum ? `${minimum}–${maximum}` : String(maximum);
    builder.addFact('matchmaking.players', {
      path: 'matchmaking',
      label: 'Fireteam',
      text: players > maximum ? `${party}, ${players} players in total` : party,
    });
  }
};

const describeObjective: Specialist = (builder) => {
  const goal = asNumber(builder.data.completionValue);
  if (!goal) return;
  const style = asNumber(builder.data.inProgressValueStyle) || asNumber(builder.data.valueStyle);
  builder.addFact('completionValue', {
    path: 'completionValue',
    label: 'Goal',
    text: formatObjectiveGoal(goal, style) ?? goal.toLocaleString(),
  });
};

const describeCollectible: Specialist = (builder) => {
  builder.addText({ path: 'sourceString', text: asText(builder.data.sourceString), tone: 'source' });
};

const describeLore: Specialist = (builder) => {
  builder.addText({ path: 'subtitle', text: asText(builder.data.subtitle), tone: 'flavor' });
};

const SPECIALISTS: Readonly<Record<string, Specialist>> = {
  InventoryItem: describeItem,
  PlugSet: describePlugSet,
  Record: describeRecord,
  Vendor: describeVendor,
  Progression: describeProgression,
  StatGroup: describeStatGroup,
  Activity: describeActivity,
  Objective: describeObjective,
  Collectible: describeCollectible,
  Lore: describeLore,
  CharacterCustomizationOption: describeCustomization,
  ProgressionLevelRequirement: describeLevelRequirement,
};

const EMPTY_NOTES: Record<string, OverviewRefNote> = {};

/** Describe any manifest definition as text, facts, artwork, and lists. */
export function buildOverviewModel(
  detail: DefinitionDetailPayload,
  context?: OverviewContext,
): OverviewModel {
  const builder = new OverviewBuilder(
    detail,
    context?.notes ?? EMPTY_NOTES,
    (context?.trails.length ?? 0) > 0,
  );
  const { data } = builder;
  if (builder.table !== 'Lore') {
    builder.addText({
      path: 'displayProperties.description',
      text: asText(asJson(data.displayProperties)?.description),
      tone: 'body',
    });
  }
  const specialist = SPECIALISTS[builder.table];
  specialist?.(builder);
  const setPath = 'equippingBlock.equipableItemSetHash';
  builder.addSection(
    SET_BONUSES,
    setPath,
    (context?.setBonuses ?? []).map(({ perk, pieces, description }) =>
      builder.linkRow(builder.toLink(perk), setPath, {
        key: `${setPath}:${perk.hash}`,
        badges: [`${pieces} pieces`],
        description,
      }),
    ),
    undefined,
    'Set bonuses',
  );
  if (builder.table === 'Lore') {
    builder.addText({
      path: 'displayProperties.description',
      text: asText(asJson(data.displayProperties)?.description),
      tone: 'body',
    });
  }
  // Specialists own these lists; the generic walk covers everything else.
  builder.walk(data, '', '', undefined);
  return builder.finish();
}
