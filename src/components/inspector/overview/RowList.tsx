import { useMemo, useState, type ReactNode } from 'react';
import type { OverviewRow } from '../../../manifest/overviewModel';
import { BungieIcon } from '../../BungieIcon';
import { ChipStrip } from './ChipStrip';
import { PathText } from './FieldCard';
import { LinkChips, NewTabButton, RefLink, tierStyle, toRef, useOverviewActions } from './links';
import styles from './Overview.module.scss';

/** Short plain labels read better as tags than as one row each. */
const TAG_LENGTH = 40;
const FIRST_PAGE = 24;
const NEXT_PAGE = 200;
/** A remainder this small is quicker to read than to ask for. */
const SHORT_REST = 6;
/** A plain title longer than this is a sentence. */
const PROSE_LENGTH = 48;
/** Lists with more groups than this drop the headings of tiny ones. */
const FLAT_GROUP_COUNT = 8;

export interface RowListProps {
  rows: readonly OverviewRow[];
  showDescriptions: boolean;
  showHashes: boolean;
  /** Number of rows shown so far; `undefined` means the first page. */
  limit?: number;
  onLimitChange: (limit: number) => void;
  pageSize?: number;
  /** Handles the field action of rows whose path is in another definition. */
  onShowRowPath?: (row: OverviewRow) => void;
}

function isTag(row: OverviewRow): boolean {
  return (
    !row.link &&
    row.title.length <= TAG_LENGTH &&
    !row.subtitle &&
    !row.description &&
    !row.icon &&
    row.badges.every((badge) => badge.startsWith('Listed ')) &&
    row.links.length === 0
  );
}

function Curve({ points }: { points: [number, number][] }): ReactNode {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
  const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];
  const line = points
    .map(([x, y]) => {
      const left = ((x - minX) / (maxX - minX || 1)) * 76 + 2;
      const top = 18 - ((y - minY) / (maxY - minY || 1)) * 16;
      return `${left.toFixed(1)},${top.toFixed(1)}`;
    })
    .join(' ');
  const label = points.map(([x, y]) => `${x} → ${y}`).join(', ');
  return (
    <svg className={styles.curve} viewBox="0 0 80 20" role="img" aria-label={`Value curve: ${label}`}>
      <title>{label}</title>
      <polyline points={line} />
    </svg>
  );
}

function Row({
  row,
  badges,
  hasIcons,
  isMultiline,
  showDescriptions,
  showHashes,
  onShowRowPath,
}: {
  row: OverviewRow;
  /** Badges of the row that its heading does not show already. */
  badges: readonly string[];
  hasIcons: boolean;
  /** Rows of this list have more than a name, so their hash goes below it. */
  isMultiline: boolean;
  showDescriptions: boolean;
  showHashes: boolean;
  onShowRowPath?: (row: OverviewRow) => void;
}): ReactNode {
  const { showPath } = useOverviewActions();
  const revealPath = onShowRowPath
    ? () => onShowRowPath(row)
    : showPath && (() => showPath(row.path));
  const description = showDescriptions ? row.description : undefined;
  // The name of an unnamed definition is its hash.
  const hash =
    row.link && !row.link.isUnnamed && (showHashes || row.isAmbiguous) ? row.link.hash : undefined;
  const hashText = hash === undefined ? null : <span className={styles.rowHash}>{hash}</span>;
  const content = (
    <>
      {hasIcons ? <BungieIcon icon={row.icon} size={28} /> : null}
      <span className={styles.rowText}>
        <span className={styles.rowTitle}>
          <span className={row.link ? styles.rowName : styles.rowPlain}>{row.title}</span>
          {row.isCurrent ? <span className={styles.badgeCurrent}>This entry</span> : null}
          {row.isRetired ? <span className={styles.badge}>Retired</span> : null}
          {badges.map((badge) => (
            <span key={badge} className={styles.badge}>{badge}</span>
          ))}
        </span>
        {row.subtitle || row.field || (isMultiline && hashText) ? (
          <span className={styles.rowMeta}>
            {row.subtitle ? (
              <span className={styles.rowSub} style={tierStyle(row.tierType)}>{row.subtitle}</span>
            ) : null}
            {hashText}
            {row.field ? (
              <span className={styles.rowField}>
                via <code><PathText path={row.field} /></code>
              </span>
            ) : null}
          </span>
        ) : null}
        {description ? <span className={styles.rowDescription}>{description}</span> : null}
      </span>
      {row.curve ? <Curve points={row.curve} /> : null}
      {isMultiline ? null : hashText}
    </>
  );
  return (
    <div className={styles.row} data-current={row.isCurrent ? 'true' : undefined}>
      <div className={styles.rowLine}>
        {row.link ? (
          <RefLink
            target={toRef(row.link)}
            className={styles.rowButton}
            title={`Open ${row.link.label}`}
            ariaCurrent={row.isCurrent}
          >
            {content}
          </RefLink>
        ) : (
          <div className={styles.rowStatic}>{content}</div>
        )}
        <span className={styles.rowActions}>
          {revealPath && row.path ? (
            <button
              type="button"
              // Elsewhere the names of the fields lead to the JSON, which leaves the width to the row.
              className={onShowRowPath ? styles.rowAction : styles.fieldAction}
              title={`Show ${row.path} in the JSON`}
              aria-label={`Show ${row.path} in the JSON`}
              onClick={revealPath}
            >
              JSON
            </button>
          ) : null}
          {row.link ? <NewTabButton target={toRef(row.link)} name={row.title} /> : null}
        </span>
      </div>
      {row.links.length > 0 ? (
        <div className={hasIcons ? styles.rowLinksIndented : styles.rowLinks}>
          <LinkChips links={row.links} />
        </div>
      ) : null}
    </div>
  );
}

/** Badges that every row of a group carries say it once, next to the heading. */
function sharedBadges(rows: readonly OverviewRow[]): string[] {
  if (rows.length < 3) return [];
  return rows[0]!.badges.filter((badge) => rows.every((row) => row.badges.includes(badge)));
}

/** Text that many rows repeat, which tells none of them apart. */
function repeatedDescriptions(rows: readonly OverviewRow[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const { description } of rows) {
    if (description) counts.set(description, (counts.get(description) ?? 0) + 1);
  }
  return new Set([...counts].flatMap(([text, count]) => (count > 2 ? [text] : [])));
}

function countGroups(rows: readonly OverviewRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { group = '' } of rows) counts.set(group, (counts.get(group) ?? 0) + 1);
  return counts;
}

/** A heading above every row or two takes more room than the rows themselves. */
function flattenSmallGroups(rows: readonly OverviewRow[]): readonly OverviewRow[] {
  const groups = countGroups(rows);
  if (groups.size <= FLAT_GROUP_COUNT || rows.length / groups.size >= 3) return rows;
  return rows.map(({ group, ...row }) => (group ? { ...row, badges: [group, ...row.badges] } : row));
}

export function RowList({
  rows: source,
  showDescriptions,
  showHashes,
  pageSize = FIRST_PAGE,
  limit = pageSize,
  onLimitChange,
  onShowRowPath,
}: RowListProps): ReactNode {
  const [chosenGroup, setChosenGroup] = useState('');
  const { rows, groups, repeated } = useMemo(() => {
    const flat = flattenSmallGroups(source);
    return { rows: flat, groups: countGroups(flat), repeated: repeatedDescriptions(flat) };
  }, [source]);
  const hasIcons = rows.some((row) => row.icon);
  // Sentences need the width that cards would split into columns.
  const isProse =
    rows.every((row) => !row.link && !row.icon && row.links.length === 0) &&
    rows.some((row) => row.title.length > PROSE_LENGTH || row.description);

  if (rows.every(isTag)) {
    return (
      <ul className={styles.tags}>
        {rows.map((row) => (
          <li key={row.key} className={styles.tag} title={row.badges[0]}>
            {row.title}
          </li>
        ))}
      </ul>
    );
  }

  // Many headings in a long list are quicker to pick from than to scroll past.
  const canPick = groups.size > 2 && rows.length > FIRST_PAGE;
  const group = canPick && groups.has(chosenGroup) ? chosenGroup : undefined;
  const matching = group ? rows.filter((row) => row.group === group) : rows;
  const visible = matching.length - limit <= SHORT_REST ? matching : matching.slice(0, limit);
  const rest = matching.length - visible.length;
  const showText = (row: OverviewRow): boolean =>
    row.description !== undefined &&
    (row.isNamedByDescription === true || (showDescriptions && !repeated.has(row.description)));
  const isMultiline = rows.some((row) => row.subtitle || row.field || showText(row));
  // Names alone need half the width that text or a list of links does.
  const isCompact = !rows.some((row) => row.links.length > 0 || row.curve || showText(row));
  const isSameText = repeated.size === 1 && rows.every((row) => row.description === rows[0]!.description);

  // Neighbours that share a heading form one grid under it.
  const blocks: { group: string; rows: OverviewRow[] }[] = [];
  for (const row of visible) {
    const name = row.group ?? '';
    const last = blocks[blocks.length - 1];
    if (last?.group === name) last.rows.push(row);
    else blocks.push({ group: name, rows: [row] });
  }

  const renderBlock = (block: { group: string; rows: OverviewRow[] }): ReactNode => {
    const hasHeading = block.group !== '' && !group;
    const shared = hasHeading
      ? sharedBadges(rows.filter((row) => (row.group ?? '') === block.group))
      : [];
    return (
      <div key={`${block.group}:${block.rows[0]!.key}`} className={styles.rowBlock}>
        {hasHeading ? (
          <h4 className={styles.groupTitle}>
            {block.group}
            <span className={styles.groupCount}>{groups.get(block.group)?.toLocaleString()}</span>
            {shared.map((badge) => <span key={badge} className={styles.badge}>{badge}</span>)}
          </h4>
        ) : null}
        <div className={isProse ? styles.textRows : isCompact ? styles.compactRows : styles.rows}>
          {block.rows.map((row) => (
            <Row
              key={row.key}
              row={row}
              badges={row.badges.filter((badge) => !shared.includes(badge))}
              hasIcons={hasIcons}
              isMultiline={isMultiline}
              showDescriptions={showText(row)}
              showHashes={showHashes}
              onShowRowPath={onShowRowPath}
            />
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className={styles.rowList}>
      {isSameText && showDescriptions ? (
        <p className={styles.quietNote}>{rows[0]!.description}</p>
      ) : null}
      {canPick ? (
        <ChipStrip role="group" label="Show one group">
          {[['', rows.length] as const, ...groups].map(([name, count]) => (
            <button
              key={name}
              type="button"
              className={styles.groupChip}
              aria-pressed={name === (group ?? '')}
              onClick={() => setChosenGroup(name)}
            >
              {name || 'All'}
              <span>{count.toLocaleString()}</span>
            </button>
          ))}
        </ChipStrip>
      ) : null}
      {blocks.map(renderBlock)}
      {rest > 0 ? (
        <div className={styles.pager}>
          <button type="button" className={styles.smallBtn} onClick={() => onLimitChange(limit + NEXT_PAGE)}>
            Show {Math.min(rest, NEXT_PAGE).toLocaleString()} more
          </button>
        </div>
      ) : null}
    </div>
  );
}
