import type {
  OverviewFact,
  OverviewLink,
  OverviewRow,
  OverviewSection,
} from '../../../manifest/overviewModel';
import { markAmbiguousRows, realIcon } from '../../../manifest/overviewModel';
import { formatOverviewDate } from '../../../manifest/overviewFormat';
import type { ItemHistoryResult } from '../../../manifest/history';
import { getFriendlyTableName } from '../../../manifest/tables';
import { resolveManifestReleaseName } from '../../../data/manifestReleases';
import type { DefinitionUsageEntry, DefinitionUsageGroup } from '../../../types/manifest';

const GEAR_TITLES: Readonly<Record<string, string>> = {
  weapons: 'Weapons',
  armor: 'Armor',
  gear: 'Other gear',
};

interface UsageRowOptions {
  group?: string;
  /** Field that the heading names for every row without one of its own. */
  sharedField?: string;
}

function toUsageRow(
  entry: DefinitionUsageEntry,
  { group, sharedField }: UsageRowOptions,
): OverviewRow {
  const friendlyName = getFriendlyTableName(entry.table);
  const icon = realIcon(entry.icon);
  const link: OverviewLink = {
    table: entry.table,
    hash: entry.hash,
    label: entry.name || `${friendlyName} ${entry.hash}`,
    ...(entry.name ? {} : { isUnnamed: true }),
    ...(icon ? { icon } : {}),
  };
  const kind = entry.subtitle === friendlyName ? '' : entry.subtitle;
  return {
    key: `${entry.table}:${entry.hash}`,
    path: entry.field ?? '',
    title: link.label,
    link,
    badges: [],
    links: [],
    ...(kind ? { subtitle: kind } : {}),
    ...(entry.field && entry.field !== sharedField ? { field: entry.field } : {}),
    ...(icon ? { icon } : {}),
    ...(entry.tierType !== undefined ? { tierType: entry.tierType } : {}),
    ...(group ? { group } : {}),
  };
}

function toUsageRows(entries: DefinitionUsageEntry[], options: UsageRowOptions = {}): OverviewRow[] {
  const rows = entries.map((entry) => toUsageRow(entry, options));
  markAmbiguousRows(rows);
  return rows;
}

/** Weapons and armor that can hold a perk, by kind, with the largest kinds first. */
export function toGearRows(groups: DefinitionUsageGroup[]): OverviewRow[] {
  return groups.flatMap((group) => {
    const byKind = new Map<string, DefinitionUsageEntry[]>();
    for (const entry of group.entries) {
      const kind = entry.kind || GEAR_TITLES[group.key] || '';
      byKind.set(kind, [...(byKind.get(kind) ?? []), entry]);
    }
    return [...byKind]
      .sort(([, a], [, b]) => b.length - a.length)
      .flatMap(([kind, entries]) => toUsageRows(entries, { group: kind }));
  });
}

export interface UsageGroupView {
  table: string;
  title: string;
  total: number;
  rows: OverviewRow[];
  /** Fields that hold the link, most used first. Short lists leave them to the rows. */
  fields: DefinitionUsageGroup['fields'];
}

/** Tables with this few users share one block instead of a heading each. */
const SMALL_GROUP_SIZE = 3;

/** One block per table, tables with readable names first. */
export function toUsageGroups(groups: DefinitionUsageGroup[]): UsageGroupView[] {
  const views = groups
    .map((group) => {
      const fields = group.total > SMALL_GROUP_SIZE ? group.fields : [];
      return {
        table: group.key,
        title: getFriendlyTableName(group.key),
        total: group.total,
        rows: toUsageRows(group.entries, fields[0] ? { sharedField: fields[0].path } : {}),
        fields,
        isNamed: group.entries.some((entry) => entry.name),
      };
    })
    .sort((a, b) => Number(b.isNamed) - Number(a.isNamed) || b.total - a.total);
  const small = views.filter(({ total }) => total <= SMALL_GROUP_SIZE);
  if (small.length < 2) return views;
  const shared: UsageGroupView = {
    table: 'shared',
    title: views.length > small.length ? 'Other' : '',
    total: small.reduce((sum, { total }) => sum + total, 0),
    fields: [],
    rows: small.flatMap(({ title, rows }) =>
      rows.map((row) => {
        const kind = row.subtitle?.split(' · ')[0] ?? '';
        const parts = [kind.includes(title) || row.title.startsWith(title) ? '' : title, row.subtitle];
        const subtitle = parts.filter(Boolean).join(' · ');
        return subtitle ? { ...row, subtitle } : row;
      }),
    ),
  };
  return [...views.filter((view) => !small.includes(view)), shared];
}

export function rowMatches(row: OverviewRow, needle: string): boolean {
  const parts = [
    row.title,
    row.subtitle,
    row.field,
    row.description,
    row.group,
    row.link ? String(row.link.hash) : undefined,
    ...row.badges,
    ...row.links.map((link) => link.label),
  ];
  return parts.some((part) => part?.toLowerCase().includes(needle));
}

/** A matching title keeps the whole section, so "rewards" lists every reward. */
export function filterSection(section: OverviewSection, needle: string): OverviewSection | null {
  if (!needle || `${section.title}\n${section.path}`.toLowerCase().includes(needle)) return section;
  const rows = section.rows.filter((row) => rowMatches(row, needle));
  return rows.length > 0 ? { ...section, rows } : null;
}

export function factMatches(fact: OverviewFact, needle: string): boolean {
  if (!needle) return true;
  return [
    fact.label,
    fact.path,
    fact.text,
    fact.raw,
    ...(fact.links ?? []).map((link) => link.label),
    ...(fact.flags ?? []).map((flag) => flag.label),
  ].some((part) => part?.toLowerCase().includes(needle));
}

export interface HistoryFact {
  label: string;
  text: string;
}

function describeRelease(date: string): string {
  const day = formatOverviewDate(date) ?? date;
  const release = resolveManifestReleaseName(date);
  return release ? `${release} (${day})` : day;
}

/** "Added" and "Last changed", as far back as the archive goes. */
export function toHistoryFacts(history: ItemHistoryResult | undefined): HistoryFact[] {
  if (!history?.available || history.versions.length === 0) return [];
  const oldest = history.versions[0]!;
  const { firstSeen, lastChanged } = history;
  const facts: HistoryFact[] = [];
  if (firstSeen && firstSeen.i !== oldest.i) {
    facts.push({ label: 'Added', text: describeRelease(firstSeen.date) });
  } else {
    facts.push({ label: 'Added', text: `before ${formatOverviewDate(oldest.date) ?? oldest.date}` });
  }
  if (lastChanged && lastChanged.i !== firstSeen?.i && lastChanged.i !== oldest.i) {
    facts.push({ label: 'Last changed', text: describeRelease(lastChanged.date) });
  }
  return facts;
}

/** Definitions a section lists, once each, for copying and collecting. */
export function linksOf(rows: OverviewRow[]): OverviewLink[] {
  const links = new Map<string, OverviewLink>();
  for (const { link, subtitle } of rows) {
    if (!link) continue;
    const key = `${link.table}:${link.hash}`;
    if (!links.has(key)) links.set(key, subtitle && !link.subtitle ? { ...link, subtitle } : link);
  }
  return [...links.values()];
}
