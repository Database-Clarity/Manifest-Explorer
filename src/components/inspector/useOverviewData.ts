import { useEffect, useMemo, useState } from 'react';
import * as manifestClient from '../../manifest/client';
import { fetchItemHistory, type ItemHistoryResult } from '../../manifest/history';
import { roleOf } from '../../manifest/gearSockets';
import type {
  ClarityDescriptionEntry,
  DefinitionDetailPayload,
  DefinitionRef,
  DefinitionUsage,
  OverviewContext,
} from '../../types/manifest';
import { cacheKey, overviewCache } from '../../utils/inspectorCache';

/** Tables arrive in bursts at startup; wait for a pause before asking again. */
const REFRESH_DELAY_MS = 700;

export interface OverviewData {
  context?: OverviewContext;
  usage?: DefinitionUsage;
  usageLoading: boolean;
  history?: ItemHistoryResult;
  /** Clarity notes for the perks that fit in this item, or that grant this perk, by plug hash. */
  perkNotes?: Record<number, ClarityDescriptionEntry>;
}

interface LoadedOverview {
  key: string;
  context?: OverviewContext;
  usage?: DefinitionUsage;
  loadedTableCount: number;
  isPartial: boolean;
  hasAllItems: boolean;
  isLoading: boolean;
}

export interface OverviewDataOptions {
  target: DefinitionRef | null;
  /** False while the Overview tab is not on screen. */
  enabled: boolean;
  ready: boolean;
  loadedTableCount: number;
  /** True until the full definition is in, which can link to more than Lite does. */
  isPartial: boolean;
  /** True once "what uses this?" can look through every item. */
  hasAllItems: boolean;
  detail: DefinitionDetailPayload | null;
  showClarity: boolean;
  /** Changes with the locale or manifest version, which invalidate everything. */
  scope: string;
}

/** Load what the definition itself cannot say: linked text, usage, and history. */
export function useOverviewData({
  target,
  enabled,
  ready,
  loadedTableCount,
  isPartial,
  hasAllItems,
  detail,
  showClarity,
  scope,
}: OverviewDataOptions): OverviewData {
  const table = target?.table ?? '';
  const hash = target ? target.hash >>> 0 : 0;
  const key = target ? `${scope}|${cacheKey(table, hash)}` : '';
  const [loaded, setLoaded] = useState<LoadedOverview | null>(null);
  const [history, setHistory] = useState<{ key: string; result: ItemHistoryResult } | null>(null);

  const current = loaded?.key === key ? loaded : null;
  const gotFullItem = current?.isPartial === true && !isPartial;
  // The table count can miss this: a resumed download was counted at startup.
  const gotAllItems =
    hasAllItems && current?.hasAllItems === false && current.usage?.itemsIncluded === false;
  const isStale =
    current !== null &&
    !current.isLoading &&
    (gotFullItem || gotAllItems || current.loadedTableCount !== loadedTableCount);

  useEffect(() => {
    if (!key || !enabled || !ready) return;
    let isActive = true;
    const cached = overviewCache.get(key);
    if (cached) {
      setLoaded({ key, ...cached, isLoading: false });
      return;
    }
    const count = loadedTableCount;
    setLoaded({ key, loadedTableCount: count, isPartial, hasAllItems, isLoading: true });
    void loadOverview(table, hash, (part) => {
      if (isActive) setLoaded((state) => (state?.key === key ? { ...state, ...part } : state));
    }).then((data) => {
      const entry = { ...data, loadedTableCount: count, isPartial, hasAllItems };
      // Worth keeping even if the reader has moved on, unless a part failed.
      if (data.context && data.usage) overviewCache.set(key, entry);
      if (isActive) setLoaded({ key, ...entry, isLoading: false });
    });
    return () => {
      isActive = false;
    };
    // The table count and both item flags are handled by the refresh below:
    // restarting here on every table would drop each answer before it arrives.
  }, [key, enabled, ready, table, hash]);

  useEffect(() => {
    if (!isStale || !enabled || !ready) return;
    let isActive = true;
    const timer = window.setTimeout(() => {
      void loadOverview(table, hash).then((data) => {
        if (!isActive) return;
        const entry = { ...data, loadedTableCount, isPartial, hasAllItems };
        overviewCache.set(key, entry);
        setLoaded({ key, ...entry, isLoading: false });
      });
    }, gotFullItem ? 0 : REFRESH_DELAY_MS);
    return () => {
      isActive = false;
      window.clearTimeout(timer);
    };
  }, [isStale, gotFullItem, isPartial, hasAllItems, key, enabled, ready, table, hash, loadedTableCount]);

  useEffect(() => {
    if (!key || !enabled) return;
    let isActive = true;
    void fetchItemHistory(table, hash).then((result) => {
      if (isActive) setHistory({ key, result });
    });
    return () => {
      isActive = false;
    };
  }, [key, enabled, table, hash]);

  const isPerk = table === 'DestinySandboxPerkDefinition';
  const perkUsers = isPerk ? current?.usage : undefined;
  // As text, so that a refresh with the same perks keeps their notes on screen.
  const perkHashes = useMemo(() => {
    // The database files the note of a perk under the plugs that grant it.
    const items = perkUsers?.direct.find((group) => group.key === 'DestinyInventoryItemDefinition');
    const hashes = new Set<number>(items?.entries.map((entry) => entry.hash));
    for (const { sockets } of detail?.overview?.socketCategories ?? []) {
      for (const plug of sockets.flatMap(({ plugs, singleInitialPlug }) =>
        singleInitialPlug ? [...plugs, singleInitialPlug] : plugs,
      )) {
        if (plug.name && roleOf(plug.category) !== 'cosmetic') hashes.add(plug.hash);
      }
    }
    return [...hashes].join();
  }, [detail, perkUsers]);
  const [notes, setNotes] = useState<{
    source: string;
    byHash: Record<number, ClarityDescriptionEntry>;
  } | null>(null);
  const notesKey = `${hash}:${perkHashes}`;
  useEffect(() => {
    if (!enabled || !showClarity || !perkHashes) return;
    let isActive = true;
    manifestClient.getClarityDescriptions(perkHashes.split(',').map(Number), isPerk ? undefined : hash).then(
      (byHash) => {
        if (isActive) setNotes({ source: notesKey, byHash });
      },
      () => undefined,
    );
    return () => {
      isActive = false;
    };
  }, [enabled, showClarity, perkHashes, notesKey, isPerk, hash]);

  return {
    perkNotes: showClarity && notes?.source === notesKey ? notes.byHash : undefined,
    context: current?.context,
    usage: current?.usage,
    usageLoading: current?.isLoading === true && !current.usage,
    history: history?.key === key ? history.result : undefined,
  };
}

/** Both parts are optional extras, so a failure leaves its part out. */
async function loadOverview(
  table: string,
  hash: number,
  onPart?: (part: Pick<LoadedOverview, 'context' | 'usage'>) => void,
): Promise<Pick<LoadedOverview, 'context' | 'usage'>> {
  const [context, usage] = await Promise.all([
    manifestClient.getOverviewContext(table, hash).then(
      (value) => {
        onPart?.({ context: value });
        return value;
      },
      () => undefined,
    ),
    manifestClient.getDefinitionUsage(table, hash).catch(() => undefined),
  ]);
  return { ...(context ? { context } : {}), ...(usage ? { usage } : {}) };
}
