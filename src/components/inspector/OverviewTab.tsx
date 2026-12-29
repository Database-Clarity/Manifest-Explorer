import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ItemHistoryResult } from '../../manifest/history';
import { describeTable } from '../../manifest/docs';
import { buildGearSockets, filterCategories } from '../../manifest/gearSockets';
import { bungieAssetUrl } from '../../manifest/hash';
import {
  buildOverviewModel,
  listedStats,
  SET_BONUSES,
  type OverviewLink,
  type OverviewSection,
} from '../../manifest/overviewModel';
import { getFriendlyTableName, getShortTableName } from '../../manifest/tables';
import { useCollectorStore } from '../../stores/collector';
import { buildDefinitionUrl, useExplorerStore } from '../../stores/explorer';
import { EMPTY_TABLE_PREFS, orderSections, useOverviewPrefsStore } from '../../stores/overviewPrefs';
import type {
  ClarityDescriptionEntry,
  DefinitionDetailPayload,
  DefinitionRef,
  DefinitionUsage,
  ImageScalingMode,
  OverviewContext,
} from '../../types/manifest';
import { createLruCache } from '../../utils/inspectorCache';
import { ChevronDownIcon, ChevronRightIcon, ClarityLogoMark, CopyIcon, PlusIcon } from '../../ui/Icons';
import { Skeleton } from '../../ui/Skeleton';
import { ClarityNotes } from './overview/ClarityNotes';
import { FieldButton, FieldCardProvider } from './overview/FieldCard';
import { OverviewActionsProvider, RefLink, toRef, type NavigateRef, type OverviewActions } from './overview/links';
import styles from './overview/Overview.module.scss';
import { OverviewToolbar } from './overview/OverviewToolbar';
import { RowList } from './overview/RowList';
import { PlugCardProvider, type ClarityNotesByHash } from './overview/PlugCard';
import { SocketsSection } from './overview/SocketsSection';
import { StatsSection } from './overview/StatsSection';
import { StepTrack } from './overview/StepTrack';
import { FactGrid, MediaStrip, RawFields, splitMedia, Texts, Trails } from './overview/Summary';
import {
  factMatches,
  filterSection,
  linksOf,
  rowMatches,
  toGearRows,
  toHistoryFacts,
  toUsageGroups,
} from './overview/viewModel';

const LazyImageLightbox = lazy(() =>
  import('./ImageLightbox').then((module) => ({ default: module.ImageLightbox })),
);

export type { NavigateRef } from './overview/links';

export interface OverviewTabProps {
  detail: DefinitionDetailPayload;
  loadingFull: boolean;
  /** Text and breadcrumbs of linked definitions; arrives after `detail`. */
  context?: OverviewContext;
  usage?: DefinitionUsage;
  usageLoading?: boolean;
  history?: ItemHistoryResult;
  /** Clarity notes for this item's perks, by plug hash. */
  perkNotes?: ClarityNotesByHash;
  clarityEntry: ClarityDescriptionEntry | null;
  clarityLoading: boolean;
  showClarity: boolean;
  imageScaling: ImageScalingMode;
  onNavigateRef: NavigateRef;
  onCopy: (text: string, label: string) => void;
  onLoadFullItem: () => void;
  /** Reveal a field of this definition in the Formatted tab. */
  onShowPath?: (path: string) => void;
  /** Open another definition with one of its fields revealed. */
  onShowReferencePath?: (ref: DefinitionRef, path: string, inNewTab?: boolean) => void;
  onOpenTab?: (tab: 'references' | 'history') => void;
}

/** Fills the last line of a grid with two, three, or four columns. */
const GRID_PAGE = 12;
const OTHER_FIELDS = 'technical';
/** A longer list of other fields starts collapsed. */
const OPEN_FIELD_COUNT = 12;
/** “Used by” lists this short stay open even if they add nothing new. */
const SHORT_USAGE = 4;
const WEAPON_ITEM_TYPE = 3;
const NO_NOTES: ClarityNotesByHash = {};

/** Filter text and opened pages, so going back returns to the same view. */
interface ViewState {
  query: string;
  limits: Record<string, number>;
}
const NEW_VIEW: ViewState = { query: '', limits: {} };
const viewStates = createLruCache<ViewState>(60);

interface SectionView {
  id: string;
  title: string;
  count?: number;
  summary?: string;
  /** Definitions listed in the section, for copying and collecting. */
  links: OverviewLink[];
  /** Field that the section shows. */
  path?: string;
  startsCollapsed?: boolean;
  body: ReactNode;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function OverviewContent({
  detail,
  loadingFull,
  context,
  usage,
  usageLoading = false,
  history,
  perkNotes = NO_NOTES,
  clarityEntry,
  clarityLoading,
  showClarity,
  imageScaling,
  onNavigateRef,
  onCopy,
  onLoadFullItem,
  onShowPath,
  onShowReferencePath,
  onOpenTab,
}: OverviewTabProps): ReactNode {
  const viewKey = `${detail.table}:${detail.hash}`;
  const table = getShortTableName(detail.table);
  const [view, setView] = useState<ViewState>(() => viewStates.get(viewKey) ?? NEW_VIEW);
  // Remounting resets every pool, so one click always reaches all of them.
  const [sockets, setSockets] = useState<{ round: number; startOpen?: boolean }>({ round: 0 });
  const [lightbox, setLightbox] = useState<string | null>(null);
  useEffect(() => viewStates.set(viewKey, view), [viewKey, view]);

  const showTableInfo = useOverviewPrefsStore((state) => state.showTableInfo);
  const showDescriptions = useOverviewPrefsStore((state) => state.showDescriptions);
  const showHashes = useOverviewPrefsStore((state) => state.showHashes);
  const prefs = useOverviewPrefsStore((state) => state.tables[table]) ?? EMPTY_TABLE_PREFS;
  const setCollapsed = useOverviewPrefsStore((state) => state.setCollapsed);
  const versionIndex = useExplorerStore((state) => state.selectedVersionIndex);
  const addToCollector = useCollectorStore((state) => state.addItems);
  const pushNotice = useExplorerStore((state) => state.pushNotice);

  // Handlers change with every inspector render; rows should not.
  const handlers = useRef({ onNavigateRef, onCopy, onShowPath, onShowReferencePath });
  useEffect(() => {
    handlers.current = { onNavigateRef, onCopy, onShowPath, onShowReferencePath };
  });
  const canShowPath = onShowPath !== undefined;
  const canShowReferencePath = onShowReferencePath !== undefined;
  const actions = useMemo<OverviewActions>(
    () => ({
      navigate: (ref, inNewTab) => handlers.current.onNavigateRef(ref, inNewTab),
      hrefOf: (ref) => buildDefinitionUrl(ref, versionIndex),
      copy: (text, label) => handlers.current.onCopy(text, label),
      ...(canShowPath ? { showPath: (path: string) => handlers.current.onShowPath?.(path) } : {}),
      ...(canShowReferencePath
        ? {
            showReferencePath: (ref: DefinitionRef, path: string, inNewTab?: boolean) =>
              handlers.current.onShowReferencePath?.(ref, path, inNewTab),
          }
        : {}),
    }),
    [canShowPath, canShowReferencePath, versionIndex],
  );

  const model = useMemo(() => buildOverviewModel(detail, context), [detail, context]);
  const gearRows = useMemo(() => toGearRows(usage?.foundOn ?? []), [usage]);
  const usageGroups = useMemo(() => toUsageGroups(usage?.direct ?? []), [usage]);
  const socketEntries = useMemo(() => {
    const entries = isRecord(detail.data.sockets) ? detail.data.sockets.socketEntries : undefined;
    return Array.isArray(entries) ? entries : [];
  }, [detail.data.sockets]);

  const needle = view.query.trim().toLowerCase();
  const { overview } = detail;
  const tableSummary = describeTable(detail.table);
  const isWeapon = detail.data.itemType === WEAPON_ITEM_TYPE;
  const gear = useMemo(
    () => buildGearSockets(overview?.socketCategories ?? [], socketEntries, { isWeapon }),
    [overview, socketEntries, isWeapon],
  );
  const notes = useMemo(() => {
    // The database files catalysts under their own perk and names the weapon.
    const catalystNote = Object.values(perkNotes).find(
      ({ itemHash, type }) => itemHash === detail.hash && /catalyst/i.test(type ?? ''),
    );
    const plugs = gear.categories
      .flatMap(({ fixed }) => fixed)
      .filter(({ role }) => role === 'catalyst')
      .flatMap(({ options }) => options.map(({ plug }) => plug));
    if (!catalystNote || plugs.length !== 1 || perkNotes[plugs[0]!.hash]) return perkNotes;
    return { ...perkNotes, [plugs[0]!.hash]: catalystNote };
  }, [perkNotes, gear, detail.hash]);
  const setLimit = (id: string) => (limit: number) =>
    setView((state) => ({ ...state, limits: { ...state.limits, [id]: limit } }));
  const listProps = { showDescriptions, showHashes };

  const { side: sideMedia, gallery } = needle
    ? { side: [], gallery: [] }
    : splitMedia(model.media, model.texts.length + (context?.trails.length ?? 0) > 0);

  const sections: SectionView[] = [];
  if (gallery.length > 0) {
    sections.push({
      id: 'images',
      title: 'Images',
      count: gallery.length,
      links: [],
      body: <MediaStrip media={gallery} onOpen={setLightbox} isGallery />,
    });
  }
  const plugNotes = getShortTableName(detail.table) === 'SandboxPerk' ? Object.values(perkNotes) : [];
  const clarityNote =
    clarityEntry ?? plugNotes.find(({ type }) => !/enhanced/i.test(type ?? '')) ?? plugNotes[0];
  const clarityLines = clarityNote?.lines ?? [];
  if (
    showClarity &&
    (clarityLoading || clarityLines.length > 0) &&
    (!needle || clarityLines.some((line) => line.toLowerCase().includes(needle)))
  ) {
    sections.push({
      id: 'clarity',
      title: 'Clarity notes',
      links: [],
      body: clarityLoading ? (
        <div className={styles.loading}>
          <Skeleton height="0.875rem" width="85%" />
          <Skeleton height="0.875rem" width="65%" />
        </div>
      ) : (
        clarityNote && <ClarityNotes entry={clarityNote} />
      ),
    });
  }

  const stats = listedStats(overview?.stats).filter(
    ({ name }) => !needle || 'stats'.includes(needle) || name.toLowerCase().includes(needle),
  );
  if (stats.length > 0) {
    const block = detail.data.stats;
    const statGroupHash = isRecord(block) ? Number(block.statGroupHash) || undefined : undefined;
    sections.push({
      id: 'stats',
      title: 'Stats',
      count: stats.length,
      links: stats.map(({ statHash, name }) => ({
        table: 'DestinyStatDefinition',
        hash: statHash,
        label: name,
      })),
      path: 'stats.stats',
      body: <StatsSection stats={stats} statGroupHash={statGroupHash} />,
    });
  }

  const addModelSection = (source: OverviewSection): void => {
    const section = filterSection(source, needle);
    if (!section) return;
    sections.push({
      id: section.id,
      title: section.title,
      count: section.rows.length,
      ...(section.summary && !needle ? { summary: section.summary } : {}),
      links: linksOf(section.rows),
      path: section.path,
      startsCollapsed: section.isSecondary,
      body: section.track && !needle ? (
        <StepTrack steps={section.track} />
      ) : (
        <RowList
          rows={section.rows}
          limit={view.limits[section.id]}
          onLimitChange={setLimit(section.id)}
          {...listProps}
        />
      ),
    });
  };
  model.sections.filter(({ id }) => id === SET_BONUSES).forEach(addModelSection);

  const categories = filterCategories(gear.categories, 'sockets'.includes(needle) ? '' : needle);
  if (categories.length > 0) {
    sections.push({
      id: 'sockets',
      title: 'Sockets',
      count: categories
        .flatMap(({ fixed, columns, pools }) => [...fixed, ...columns, ...pools])
        .reduce((sum, { indexes }) => sum + indexes.length, needle ? 0 : gear.emptyIndexes.length),
      links: [],
      path: 'sockets.socketEntries',
      body: (
        <SocketsSection
          key={sockets.round}
          startOpen={sockets.startOpen}
          categories={categories}
          emptyIndexes={gear.emptyIndexes}
          isFiltered={needle !== ''}
          showDescriptions={showDescriptions}
        />
      ),
    });
  }

  model.sections.filter(({ id }) => id !== SET_BONUSES).forEach(addModelSection);

  const carriers = needle ? gearRows.filter((row) => rowMatches(row, needle)) : gearRows;
  const carrierTotal = (usage?.foundOn ?? []).reduce((sum, group) => sum + group.total, 0);
  const hasMoreCarriers = carrierTotal > gearRows.length;
  if (carriers.length > 0 || (needle && hasMoreCarriers)) {
    sections.push({
      id: 'foundOn',
      title: 'Found on',
      count: needle ? carriers.length : carrierTotal,
      links: linksOf(carriers),
      body: (
        <>
          <RowList
            rows={carriers}
            pageSize={GRID_PAGE}
            limit={view.limits.foundOn}
            onLimitChange={setLimit('foundOn')}
            {...listProps}
          />
          {hasMoreCarriers ? (
            <p className={styles.quietNote}>
              {needle ? 'Searched' : 'Listing'} the first {gearRows.length.toLocaleString()} of{' '}
              {carrierTotal.toLocaleString()}.
            </p>
          ) : null}
        </>
      ),
    });
  }

  // A long list that only repeats links from above can wait for a click.
  const isUsageKnown = useMemo(() => {
    const known = new Set(
      [
        ...model.sections.flatMap(({ rows }) => rows).flatMap(({ link, links }) => (link ? [link, ...links] : links)),
        ...model.facts.flatMap(({ links = [] }) => links),
        ...(context?.trails ?? []).flat(),
      ].map(({ table: linkTable, hash }) => `${linkTable}:${hash}`),
    );
    const count = usageGroups.reduce((sum, { total }) => sum + total, 0);
    return count > SHORT_USAGE && usageGroups.every(({ rows, total }) =>
      total === rows.length && rows.every(({ link }) => link && known.has(`${link.table}:${link.hash}`)),
    );
  }, [model, context, usageGroups]);
  const usageViews = usageGroups.flatMap((group) => {
    const isPartial = group.total > group.rows.length;
    const headings = [group.title, ...group.fields.map(({ path }) => path)];
    if (headings.some((heading) => heading.toLowerCase().includes(needle))) {
      return [{ ...group, isPartial, count: group.total, visible: group.rows }];
    }
    const rows = group.rows.filter((row) => rowMatches(row, needle));
    // A long list could still match further down than what is here to search.
    return rows.length > 0 || isPartial
      ? [{ ...group, isPartial, count: rows.length, visible: rows }]
      : [];
  });
  const isUnused = usage !== undefined && usageGroups.length + gearRows.length === 0;
  if (usageViews.length > 0 || ((usageLoading || isUnused) && !needle)) {
    sections.push({
      id: 'usedBy',
      title: 'Used by',
      startsCollapsed: !usageLoading && isUsageKnown,
      ...(usageLoading ? {} : { count: usageViews.reduce((sum, { count }) => sum + count, 0) }),
      links: linksOf(usageViews.flatMap(({ visible: rows }) => rows)),
      body: usageLoading ? (
        <div className={styles.loading} aria-label="Finding what uses this entry">
          <Skeleton height="1.75rem" width="100%" />
          <Skeleton height="1.75rem" width="100%" />
        </div>
      ) : isUnused ? (
        <p className={styles.quietNote}>
          {usage.itemsIncluded
            ? 'Nothing in the loaded tables links to this entry.'
            : 'Nothing found yet. Items join this list once the full item table has loaded.'}
        </p>
      ) : (
        <div className={styles.usage}>
          {usageViews.map((group) => (
            <section key={group.table} className={styles.usageGroup}>
              {group.title ? (
                <h4 className={styles.groupTitle}>
                  {group.title}
                  <span className={styles.groupCount}>{group.count.toLocaleString()}</span>
                  {group.fields.map(({ path, total }) => (
                    <span key={path} className={styles.usageField}>
                      <FieldButton table={group.table} path={path} />
                      {group.fields.length > 1 && !needle ? (
                        <span className={styles.groupCount}>{total.toLocaleString()}</span>
                      ) : null}
                    </span>
                  ))}
                </h4>
              ) : null}
              <RowList
                rows={group.visible}
                pageSize={GRID_PAGE}
                limit={view.limits[`usedBy:${group.table}`]}
                onLimitChange={setLimit(`usedBy:${group.table}`)}
                {...(canShowReferencePath
                  ? {
                      onShowRowPath: (row) => {
                        if (row.link) actions.showReferencePath?.(toRef(row.link), row.path);
                      },
                    }
                  : {})}
                {...listProps}
              />
              {group.isPartial && onOpenTab ? (
                <p className={styles.quietNote}>
                  {needle
                    ? `Searched the first ${group.rows.length.toLocaleString()} of ${group.total.toLocaleString()}. `
                    : null}
                  <button
                    type="button"
                    className={styles.inlineLink}
                    onClick={() => onOpenTab('references')}
                  >
                    {needle ? 'Search' : 'See'} all in References
                  </button>
                </p>
              ) : null}
            </section>
          ))}
          {usage && !usage.itemsIncluded ? (
            <p className={styles.quietNote}>Items join this list once the full item table has loaded.</p>
          ) : null}
        </div>
      ),
    });
  }

  const loreHash = typeof detail.data.loreHash === 'number' ? detail.data.loreHash >>> 0 : 0;
  const loreRef = detail.resolvedRefs[`DestinyLoreDefinition:${loreHash}`];
  const loreText =
    overview?.lore?.description || context?.notes[`DestinyLoreDefinition:${loreHash}`]?.description;
  const loreName = overview?.lore?.name || loreRef?.name;
  if (loreText && (!needle || `lore ${loreName ?? ''} ${loreText}`.toLowerCase().includes(needle))) {
    sections.push({
      id: 'lore',
      title: 'Lore',
      links: [],
      path: 'loreHash',
      body: (
        <div className={styles.lore}>
          <RefLink
            target={{
              table: 'DestinyLoreDefinition',
              hash: loreHash,
              ...(loreName ? { label: loreName } : {}),
            }}
            className={styles.inlineLink}
          >
            {loreName || `Lore ${loreHash}`}
          </RefLink>
          {overview?.lore?.subtitle ? <p className={styles.flavor}>{overview.lore.subtitle}</p> : null}
          <p className={styles.loreText}>{loreText}</p>
        </div>
      ),
    });
  }

  const shown = new Set(sections.map(({ path }) => path?.split('.')[0]));
  const otherFacts = model.technical.filter((fact) => factMatches(fact, needle));
  const unlisted = model.unlisted.filter(
    (path) => !shown.has(path) && (!needle || path.toLowerCase().includes(needle)),
  );
  if (otherFacts.length + unlisted.length > 0) {
    sections.push({
      id: OTHER_FIELDS,
      title: 'Other fields',
      count: otherFacts.length + unlisted.length,
      links: [],
      startsCollapsed: otherFacts.length + unlisted.length > OPEN_FIELD_COUNT,
      body: <RawFields facts={otherFacts} unlisted={unlisted} />,
    });
  }

  const ordered = orderSections(sections, prefs.order);
  const visible = ordered.filter(({ id }) => !prefs.hidden.includes(id));
  const isOpen = (section: SectionView): boolean =>
    needle !== '' || !(prefs.collapsed[section.id] ?? section.startsCollapsed === true);
  const setAllOpen = (open: boolean): void => {
    setCollapsed(table, Object.fromEntries(visible.map(({ id }) => [id, !open])));
    setSockets(({ round }) => ({ round: round + 1, startOpen: open }));
  };

  const facts = model.facts.filter((fact) => factMatches(fact, needle));
  const historyFacts = toHistoryFacts(history).filter(
    ({ label, text }) => !needle || `${label} ${text}`.toLowerCase().includes(needle),
  );
  const texts = model.texts.filter(
    ({ label, text }) => !needle || `${label ?? ''} ${text}`.toLowerCase().includes(needle),
  );
  const trails = needle ? [] : (context?.trails ?? []);
  const hasProse = texts.length + trails.length > 0;
  // A picture with icons below it is taller than most texts, which leaves room for the facts.
  const hasFactsBeside = hasProse && sideMedia.length > 1 && facts.length > 0;
  const hasSummary = hasProse || facts.length + historyFacts.length > 0;

  const collect = (links: OverviewLink[]): void => {
    const added = addToCollector(
      links.map((link) => ({
        table: link.table,
        hash: link.hash,
        name: link.label,
        subtitle: link.subtitle ?? getFriendlyTableName(link.table),
        ...(link.icon ? { icon: link.icon } : {}),
      })),
    );
    pushNotice({
      tone: 'info',
      message:
        added > 0
          ? `Added ${added.toLocaleString()} ${added === 1 ? 'entry' : 'entries'} to the Collector`
          : 'Everything here is already in the Collector',
    });
  };

  return (
    <OverviewActionsProvider value={actions}>
      <FieldCardProvider table={detail.table} data={detail.data}>
        <PlugCardProvider notes={notes}>
          <div className={styles.overview}>
            <OverviewToolbar
              table={table}
              tableLabel={getFriendlyTableName(detail.table)}
              query={view.query}
              onQueryChange={(query) => setView((state) => ({ ...state, query }))}
              sections={ordered.map(({ id, title }) => ({ id, title }))}
              onSetAllOpen={setAllOpen}
            />

            {showTableInfo && tableSummary && !needle ? (
              <p className={styles.tableInfo}>
                <FieldButton className={styles.tableName}>{getFriendlyTableName(detail.table)}</FieldButton>
                {tableSummary}
              </p>
            ) : null}

            {detail.isLite ? (
              <div className={styles.notice}>
                <span>
                  {loadingFull
                    ? 'Loading full item definition (sockets, stats, lore)…'
                    : 'Showing Lite definition. Load full item data for sockets and stats.'}
                </span>
                {loadingFull ? null : (
                  <button type="button" className={styles.smallBtn} onClick={onLoadFullItem}>
                    Load full item
                  </button>
                )}
              </div>
            ) : null}

            {hasProse ? (
              <div
                className={styles.lead}
                data-media={sideMedia.length > 0 ? 'true' : undefined}
                data-facts={hasFactsBeside ? 'true' : undefined}
              >
                <div className={styles.leadText}>
                  {trails.length > 0 ? <Trails trails={trails} /> : null}
                  {texts.length > 0 ? <Texts texts={texts} /> : null}
                </div>
                {sideMedia.length > 0 ? <MediaStrip media={sideMedia} onOpen={setLightbox} /> : null}
                {hasFactsBeside ? <FactGrid facts={facts} /> : null}
              </div>
            ) : null}
            {facts.length > 0 && !hasFactsBeside ? <FactGrid facts={facts} /> : null}
            {model.hasPlayerValues && !needle ? (
              <p className={styles.quietNote}>“?” stands for a number that differs per player.</p>
            ) : null}
            {historyFacts.length > 0 ? (
              <p className={styles.historyLine}>
                {historyFacts.map(({ label, text }) => (
                  <span key={label} className={styles.historyFact}>
                    <span>{label} </span>
                    {onOpenTab ? (
                      <button
                        type="button"
                        className={styles.inlineLink}
                        title="Open the History tab"
                        onClick={() => onOpenTab('history')}
                      >
                        {text}
                      </button>
                    ) : (
                      text
                    )}
                  </span>
                ))}
              </p>
            ) : null}

            {visible.map((section) => {
              const open = isOpen(section);
              return (
                <section key={section.id} className={styles.section}>
                  <div className={styles.sectionHead}>
                    <div className={styles.sectionLead}>
                      <h3 className={styles.sectionTitle}>
                        <button
                          type="button"
                          className={styles.sectionToggle}
                          aria-expanded={open}
                          disabled={needle !== ''}
                          onClick={() => setCollapsed(table, { [section.id]: open })}
                        >
                          {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                          {section.id === 'clarity' ? <ClarityLogoMark size={14} /> : null}
                          <span>{section.title}</span>
                          {section.summary ? (
                            <span className={styles.sectionCount}>{section.summary}</span>
                          ) : section.count !== undefined ? (
                            <span className={styles.sectionCount}>{section.count.toLocaleString()}</span>
                          ) : null}
                        </button>
                      </h3>
                      {section.path ? <FieldButton path={section.path} /> : null}
                    </div>
                    {open && section.links.length > 1 ? (
                      <span className={styles.sectionActions}>
                        <button
                          type="button"
                          className={styles.sectionAction}
                          title={`Copy ${section.links.length.toLocaleString()} hashes`}
                          aria-label={`Copy hashes from ${section.title}`}
                          onClick={() =>
                            onCopy(
                              section.links.map(({ hash }) => hash).join('\n'),
                              `Copied ${section.links.length.toLocaleString()} hashes`,
                            )
                          }
                        >
                          <CopyIcon size={13} />
                        </button>
                        <button
                          type="button"
                          className={styles.sectionAction}
                          title={`Add ${section.links.length.toLocaleString()} entries to the Collector`}
                          aria-label={`Add ${section.title} to the Collector`}
                          onClick={() => collect(section.links)}
                        >
                          <PlusIcon size={14} />
                        </button>
                      </span>
                    ) : null}
                  </div>
                  {open ? <div className={styles.sectionBody}>{section.body}</div> : null}
                </section>
              );
            })}

            {needle && !hasSummary && visible.length === 0 ? (
              <p className={styles.empty}>Nothing in this overview matches “{view.query.trim()}”.</p>
            ) : null}
            {!needle && visible.length === 0 && ordered.length > 0 && !hasSummary ? (
              <p className={styles.empty}>Every section is hidden. Turn some on in Overview options.</p>
            ) : null}
          </div>

          {lightbox ? (
            <Suspense fallback={null}>
              <LazyImageLightbox
                url={bungieAssetUrl(lightbox)}
                path={lightbox}
                defaultScaling={imageScaling}
                onClose={() => setLightbox(null)}
                onCopy={onCopy}
              />
            </Suspense>
          ) : null}
        </PlugCardProvider>
      </FieldCardProvider>
    </OverviewActionsProvider>
  );
}

export const OverviewTab = memo(function OverviewTab(props: OverviewTabProps): ReactNode {
  return (
    <div className={styles.scroller} data-inspector-scroll="true">
      {/* A new definition starts with its own filter, pages, and lightbox. */}
      <OverviewContent key={`${props.detail.table}:${props.detail.hash}`} {...props} />
    </div>
  );
});
