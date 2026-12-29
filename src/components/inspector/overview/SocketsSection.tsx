import { memo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  plugTitle,
  type GearSockets,
  type PerkOption,
  type SocketCategoryView,
  type SocketGroup,
} from '../../../manifest/gearSockets';
import type { DefinitionRef, OverviewSocketPlug } from '../../../types/manifest';
import { ArrowUpIcon, ChevronDownIcon, ChevronRightIcon } from '../../../ui/Icons';
import { BungieIcon } from '../../BungieIcon';
import { ClarityNotes } from './ClarityNotes';
import { FieldButton } from './FieldCard';
import styles from './Gear.module.scss';
import { RefLink, tierStyle } from './links';
import { PLUG_CARD_ID, StatEffects, usePlugCard, usePlugNotes } from './PlugCard';

/** Perk and mod pools up to this size open by themselves. */
const OPEN_POOL_SIZE = 12;
const PAGE_SIZE = 60;

function plugRef(plug: OverviewSocketPlug): DefinitionRef {
  return {
    table: 'DestinyInventoryItemDefinition',
    hash: plug.hash,
    label: plugTitle(plug),
    ...(plug.icon ? { icon: plug.icon } : {}),
  };
}

/** The entries of `socketEntries` behind a group, and what they are made of. */
function SocketSources({ group }: { group: SocketGroup }): ReactNode {
  return (
    <span className={styles.sources}>
      {group.indexes.map((index) => (
        <FieldButton key={index} path={`sockets.socketEntries[${index}]`} className={styles.sourceIndex}>
          [{index}]
        </FieldButton>
      ))}
      {group.plugSetHashes.map((hash) => (
        <RefLink
          key={hash}
          target={{ table: 'DestinyPlugSetDefinition', hash }}
          className={styles.sourceLink}
          title={`Open Plug Set ${hash}, the list of plugs for this socket`}
        >
          Plug set
        </RefLink>
      ))}
      {group.socketTypeHashes.map((hash) => (
        <RefLink
          key={hash}
          target={{ table: 'DestinySocketTypeDefinition', hash }}
          className={styles.sourceLink}
          title={`Open Socket Type ${hash}, the rules for this socket`}
        >
          Socket type
        </RefLink>
      ))}
    </span>
  );
}

function opensByItself({ role, options }: SocketGroup): boolean {
  return role !== 'cosmetic' && role !== 'upgrade' && options.length <= OPEN_POOL_SIZE;
}

function PerkRow({
  plug,
  group,
  showDescriptions,
}: {
  plug: OverviewSocketPlug;
  group: SocketGroup;
  showDescriptions: boolean;
}): ReactNode {
  const entry = usePlugNotes()[plug.hash];
  const description = showDescriptions ? plug.description.trim() : '';
  return (
    <article className={styles.perkRow}>
      <BungieIcon icon={plug.icon} isEnhanced={plug.isEnhanced} size={36} />
      <div className={styles.perkBody}>
        <div className={styles.perkHead}>
          <RefLink target={plugRef(plug)} className={styles.perkName} title={`Open ${plugTitle(plug)}`}>
            {plugTitle(plug)}
          </RefLink>
          <span className={styles.perkType} style={tierStyle(plug.tierType)}>
            {plug.itemTypeDisplayName || group.label}
          </span>
          <SocketSources group={group} />
        </div>
        {description ? <p className={styles.perkText}>{description}</p> : null}
        <StatEffects plug={plug} />
        {entry && showDescriptions ? <ClarityNotes entry={entry} isCompact /> : null}
      </div>
    </article>
  );
}

function PerkCell({ option, isRandomized }: { option: PerkOption; isRandomized: boolean }): ReactNode {
  const { plug, enhanced, twins, isDefault, isRetired } = option;
  const isInitial = isDefault && isRandomized;
  const remarks = [
    ...(isInitial ? ['Initial plug'] : []),
    ...(isRetired ? ['No longer drops'] : []),
    ...twins.map((hash) => `Also ${hash}`),
  ];
  const card = usePlugCard(plug, remarks);
  const enhancedCard = usePlugCard(enhanced[0] ?? plug);
  return (
    <div className={styles.perkCell} data-retired={isRetired || undefined}>
      <div className={styles.perkMain} {...card}>
        <RefLink target={plugRef(plug)} className={styles.perkButton} describedBy={PLUG_CARD_ID}>
          <span className={styles.perkArt}>
            <BungieIcon icon={plug.icon} isEnhanced={plug.isEnhanced} size={24} className={styles.perkIcon} />
            {isInitial ? <span className={styles.initialMark} aria-hidden="true" /> : null}
          </span>
          <span className={styles.perkCellName}>
            {plugTitle(plug)}
            {isInitial || isRetired ? <span className={styles.srOnly}>, {remarks[0]}</span> : null}
          </span>
        </RefLink>
      </div>
      {enhanced[0] ? (
        <div className={styles.enhanced} {...enhancedCard}>
          <RefLink
            target={plugRef(enhanced[0])}
            className={styles.enhancedButton}
            describedBy={PLUG_CARD_ID}
            ariaLabel={`Open the enhanced ${plugTitle(plug)}`}
          >
            <ArrowUpIcon size={12} />
          </RefLink>
        </div>
      ) : null}
    </div>
  );
}

function PerkColumns({ groups }: { groups: readonly SocketGroup[] }): ReactNode {
  const options = groups.flatMap((group) => group.options.map((option) => ({ group, option })));
  const hasInitial = options.some(({ group, option }) => group.isRandomized && option.isDefault);
  const hasEnhanced = options.some(({ option }) => option.enhanced.length > 0);
  const hasRetired = options.some(({ option }) => option.isRetired);
  const columns = {
    '--perk-columns': groups.length,
    // Where one row is too tight, three and two look better than four and one.
    '--perk-columns-tight': groups.length > 4 ? 3 : groups.length,
  } as CSSProperties;
  return (
    <>
      <div className={styles.perkColumns} style={columns}>
        {groups.map((group) => (
          <div key={group.key} className={styles.perkColumn} role="group" aria-label={group.label}>
            <div className={styles.columnHead}>
              <h5>
                {group.label} <span>{group.options.length}</span>
              </h5>
              <SocketSources group={group} />
            </div>
            {group.options.map((option) => (
              <PerkCell key={option.plug.hash} option={option} isRandomized={group.isRandomized} />
            ))}
          </div>
        ))}
      </div>
      {hasInitial || hasEnhanced || hasRetired ? (
        <p className={styles.legend}>
          {hasInitial ? (
            <span>
              <span className={styles.initialMark} aria-hidden="true" /> Initial plug
            </span>
          ) : null}
          {hasEnhanced ? (
            <span>
              <ArrowUpIcon size={12} /> Enhanced version
            </span>
          ) : null}
          {hasRetired ? <span>Dimmed: no longer drops</span> : null}
        </p>
      ) : null}
    </>
  );
}

function PlugTile({ option, isRepeated }: { option: PerkOption; isRepeated: boolean }): ReactNode {
  const { plug } = option;
  const card = usePlugCard(plug);
  const kind = [plug.itemTypeDisplayName, isRepeated ? String(plug.hash) : ''].filter(Boolean).join(' · ');
  return (
    <div className={styles.plugTile} {...card}>
      <RefLink target={plugRef(plug)} className={styles.plugButton} describedBy={PLUG_CARD_ID}>
        <BungieIcon icon={plug.icon} isEnhanced={plug.isEnhanced} size={28} />
        <span className={styles.plugText}>
          <span>{plugTitle(plug)}</span>
          {kind ? <small style={tierStyle(plug.tierType)}>{kind}</small> : null}
        </span>
      </RefLink>
    </div>
  );
}

function Pool({
  group,
  isOpen,
  limit,
  onToggle,
  onShowMore,
}: {
  group: SocketGroup;
  isOpen: boolean;
  limit: number;
  onToggle: () => void;
  onShowMore: () => void;
}): ReactNode {
  const { options, label, range } = group;
  const visible = options.slice(0, limit);
  const looks = options.map(({ plug }) => `${plugTitle(plug)}|${plug.itemTypeDisplayName}`);
  const isRepeated = (index: number): boolean => looks.filter((look) => look === looks[index]).length > 1;
  return (
    <section className={styles.pool}>
      <div className={styles.poolHead}>
        <button type="button" className={styles.poolToggle} aria-expanded={isOpen} onClick={onToggle}>
          {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          <span className={styles.poolLabel}>{label}</span>
          <span className={styles.poolCount}>{options.length.toLocaleString()}</span>
          {range ? <span className={styles.poolCount}>+{range[0]} to +{range[1]}</span> : null}
        </button>
        <SocketSources group={group} />
      </div>
      {isOpen ? (
        <>
          <div className={styles.plugTiles}>
            {visible.map((option, index) => (
              <PlugTile key={option.plug.hash} option={option} isRepeated={isRepeated(index)} />
            ))}
          </div>
          {options.length > visible.length ? (
            <button type="button" className={styles.poolMore} onClick={onShowMore}>
              Show all {options.length.toLocaleString()}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function CategoryHead({ category }: { category: SocketCategoryView }): ReactNode {
  const { categoryHash } = category;
  // Without a heading, these sockets would seem to belong to the category above.
  const name = category.name || (categoryHash > 0 ? `Socket Category ${categoryHash}` : '');
  if (!name) return null;
  return (
    <h4 className={styles.groupHead}>
      {categoryHash > 0 ? (
        <RefLink
          target={{ table: 'DestinySocketCategoryDefinition', hash: categoryHash, label: name }}
          className={styles.categoryLink}
          title={`Open the ${name} socket category`}
        >
          {name}
        </RefLink>
      ) : (
        name
      )}
    </h4>
  );
}

export interface SocketsSectionProps {
  categories: readonly SocketCategoryView[];
  emptyIndexes: GearSockets['emptyIndexes'];
  /** A filter already narrowed the pools, so show what is left of them. */
  isFiltered: boolean;
  showDescriptions: boolean;
  /** Opens or closes every pool at first; without it the size of a pool decides. */
  startOpen?: boolean | undefined;
}

/** Every socket of an item and the plugs that fit, under the socket categories of the manifest. */
export const SocketsSection = memo(function SocketsSection({
  categories,
  emptyIndexes,
  isFiltered,
  showDescriptions,
  startOpen,
}: SocketsSectionProps): ReactNode {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return (
    <div className={styles.sockets}>
      {categories.map((category) => (
        <div key={category.categoryHash} className={styles.category}>
          <CategoryHead category={category} />
          {category.fixed.length > 0 ? (
            <div className={styles.perkRows}>
              {category.fixed.flatMap((group) =>
                group.options.map(({ plug }) => (
                  <PerkRow
                    key={`${group.key}-${plug.hash}`}
                    plug={plug}
                    group={group}
                    showDescriptions={showDescriptions}
                  />
                )),
              )}
            </div>
          ) : null}
          {category.columns.length > 0 ? <PerkColumns groups={category.columns} /> : null}
          {category.pools.length > 0 ? (
            <div>
              {category.pools.map((group) => {
                const isOpen =
                  isFiltered || (toggled[group.key] ?? startOpen ?? opensByItself(group));
                return (
                  <Pool
                    key={group.key}
                    group={group}
                    isOpen={isOpen}
                    limit={expanded[group.key] ? Infinity : PAGE_SIZE}
                    onToggle={() => setToggled((state) => ({ ...state, [group.key]: !isOpen }))}
                    onShowMore={() => setExpanded((state) => ({ ...state, [group.key]: true }))}
                  />
                );
              })}
            </div>
          ) : null}
        </div>
      ))}
      {emptyIndexes.length > 0 && !isFiltered ? (
        <p className={styles.legend}>
          <span>
            {emptyIndexes.length === 1 ? 'Empty socket:' : 'Empty sockets:'}{' '}
            {emptyIndexes.map((index) => (
              <FieldButton key={index} path={`sockets.socketEntries[${index}]`} className={styles.sourceIndex}>
                [{index}]
              </FieldButton>
            ))}
          </span>
        </p>
      ) : null}
    </div>
  );
});
