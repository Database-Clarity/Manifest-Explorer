import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export const OVERVIEW_PREFS_STORAGE_KEY = 'clarity-manifest-overview';

/** Section choices for one manifest table; a weapon and a vendor need different views. */
export interface OverviewTablePrefs {
  /** Section IDs from top to bottom. Sections left out keep their default place. */
  order: string[];
  hidden: string[];
  /** Explicit open/closed state, which wins over a section's default. */
  collapsed: Record<string, boolean>;
}

export interface OverviewPrefsValues {
  /** A line on what the table is for, on top of every overview. */
  showTableInfo: boolean;
  showDescriptions: boolean;
  showHashes: boolean;
  tables: Record<string, OverviewTablePrefs>;
}

export interface OverviewPrefsState extends OverviewPrefsValues {
  setShowTableInfo: (show: boolean) => void;
  setShowDescriptions: (show: boolean) => void;
  setShowHashes: (show: boolean) => void;
  setCollapsed: (table: string, sections: Record<string, boolean>) => void;
  toggleHidden: (table: string, section: string) => void;
  setOrder: (table: string, order: string[]) => void;
  resetTable: (table: string) => void;
}

export const EMPTY_TABLE_PREFS: OverviewTablePrefs = { order: [], hidden: [], collapsed: {} };

const DEFAULTS: OverviewPrefsValues = {
  showTableInfo: true,
  showDescriptions: true,
  showHashes: true,
  tables: {},
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

/** Storage is user-editable, so every field is checked before it reaches the UI. */
export function sanitizeOverviewPrefs(raw: unknown): OverviewPrefsValues {
  if (!isRecord(raw)) return { ...DEFAULTS };
  const tables: Record<string, OverviewTablePrefs> = {};
  if (isRecord(raw.tables)) {
    for (const [table, value] of Object.entries(raw.tables)) {
      if (!isRecord(value)) continue;
      const collapsed: Record<string, boolean> = {};
      for (const [id, state] of Object.entries(isRecord(value.collapsed) ? value.collapsed : {})) {
        if (typeof state === 'boolean') collapsed[id] = state;
      }
      tables[table] = { order: strings(value.order), hidden: strings(value.hidden), collapsed };
    }
  }
  return {
    showTableInfo: raw.showTableInfo !== false,
    showDescriptions: raw.showDescriptions !== false,
    showHashes: raw.showHashes !== false,
    tables,
  };
}

/** Saved order first, then sections the saved order has not seen, in default order. */
export function orderSections<T extends { id: string }>(sections: T[], order: readonly string[]): T[] {
  if (order.length === 0) return sections;
  const rank = new Map(order.map((id, index) => [id, index]));
  // An unseen section stays right behind the section it follows by default.
  let last = -1;
  const ranked = sections.map((section, index) => {
    last = rank.get(section.id) ?? last;
    return { section, index, rank: last };
  });
  return ranked.sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ section }) => section);
}

/**
 * Move a section one place among the visible ones. Sections this definition
 * does not have keep their saved place, so tuning one entry never scrambles
 * another entry of the same table.
 */
export function moveSection(
  visible: readonly string[],
  saved: readonly string[],
  id: string,
  direction: -1 | 1,
): string[] {
  const index = visible.indexOf(id);
  const neighbour = visible[index + direction];
  const order = saved.length === 0 ? [...visible] : mergeOrder(visible, saved);
  if (index < 0 || neighbour === undefined) return order;
  const without = order.filter((entry) => entry !== id);
  without.splice(without.indexOf(neighbour) + (direction === 1 ? 1 : 0), 0, id);
  return without;
}

function mergeOrder(visible: readonly string[], saved: readonly string[]): string[] {
  const order = [...saved];
  visible.forEach((id, index) => {
    if (order.includes(id)) return;
    const previous = visible[index - 1];
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  });
  return order;
}

export const useOverviewPrefsStore = create<OverviewPrefsState>()(
  persist(
    (set) => {
      const update = (
        table: string,
        change: (prefs: OverviewTablePrefs) => Partial<OverviewTablePrefs>,
      ): void => {
        set((state) => {
          const prefs = state.tables[table] ?? EMPTY_TABLE_PREFS;
          return { tables: { ...state.tables, [table]: { ...prefs, ...change(prefs) } } };
        });
      };
      return {
        ...DEFAULTS,
        setShowTableInfo: (showTableInfo) => set({ showTableInfo }),
        setShowDescriptions: (showDescriptions) => set({ showDescriptions }),
        setShowHashes: (showHashes) => set({ showHashes }),
        setCollapsed: (table, sections) =>
          update(table, (prefs) => ({ collapsed: { ...prefs.collapsed, ...sections } })),
        toggleHidden: (table, section) =>
          update(table, (prefs) => ({
            hidden: prefs.hidden.includes(section)
              ? prefs.hidden.filter((id) => id !== section)
              : [...prefs.hidden, section],
          })),
        setOrder: (table, order) => update(table, () => ({ order })),
        resetTable: (table) =>
          set((state) => {
            const { [table]: _removed, ...tables } = state.tables;
            return { tables };
          }),
      };
    },
    {
      name: OVERVIEW_PREFS_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: ({
        showTableInfo,
        showDescriptions,
        showHashes,
        tables,
      }): OverviewPrefsValues => ({ showTableInfo, showDescriptions, showHashes, tables }),
      merge: (persisted, current) => ({ ...current, ...sanitizeOverviewPrefs(persisted) }),
    },
  ),
);
