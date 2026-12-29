import type { ReactNode } from 'react';
import { getShortTableName } from '../manifest/tables';
import { useDiffBucketStore } from '../stores/diffBucket';
import { fallbackEntryLabel, useExplorerStore } from '../stores/explorer';
import { DiffIcon } from '../ui/Icons';
import { OpenTabs, type OpenTab } from '../ui/OpenTabs';
import { BungieIcon } from './BungieIcon';

const DIFF_ID = 'diff';

export interface ExplorerOpenTabsProps {
  variant: 'counter' | 'strip';
  /** Runs before another tab replaces the one on screen. */
  onBeforeSelect?: () => void;
}

/** The explorer's open entries, plus Diff where it has no tab of its own on screen. */
export function ExplorerOpenTabs({ variant, onBeforeSelect }: ExplorerOpenTabsProps): ReactNode {
  const sessions = useExplorerStore((state) => state.sessions);
  const activeSessionIndex = useExplorerStore((state) => state.activeSessionIndex);
  const isDiffActive = useDiffBucketStore((state) => state.diffTabActive);
  const hasDiff = useDiffBucketStore((state) => state.diffTabOpen) && variant === 'counter';
  const diffCount = useDiffBucketStore((state) => state.items.length);

  const tabs: OpenTab[] = sessions.map(({ id, history, historyIndex }, index) => {
    const entry = history[historyIndex];
    return {
      id,
      label: entry ? entry.label || fallbackEntryLabel(entry) : 'Tab',
      detail: entry ? `${getShortTableName(entry.table)} · ${entry.hash}` : '',
      icon: <BungieIcon icon={entry?.icon} size={28} />,
      isCurrent: index === activeSessionIndex && !isDiffActive,
    };
  });
  if (hasDiff) {
    tabs.unshift({
      id: DIFF_ID,
      label: 'Diff',
      detail: `${diffCount} ${diffCount === 1 ? 'definition' : 'definitions'} to compare`,
      icon: <DiffIcon size={18} />,
      isCurrent: isDiffActive,
    });
  }
  if (tabs.length === 0) return null;

  const indexOf = (id: string): number => sessions.findIndex((session) => session.id === id);
  const closeDiff = (): void => {
    useDiffBucketStore.getState().closeDiffTab();
    if (sessions.length === 0) useExplorerStore.getState().setInspectorOpen(false);
  };

  return (
    <OpenTabs
      tabs={tabs}
      variant={variant}
      onSelect={(id) => {
        onBeforeSelect?.();
        const explorer = useExplorerStore.getState();
        if (id !== DIFF_ID) {
          explorer.switchSession(indexOf(id));
          return;
        }
        useDiffBucketStore.getState().focusDiffTab();
        explorer.setInspectorOpen(true);
      }}
      onClose={(id) => {
        if (id === DIFF_ID) closeDiff();
        else useExplorerStore.getState().closeSession(indexOf(id));
      }}
      onCloseOthers={() => {
        if (hasDiff && isDiffActive) {
          for (let count = sessions.length; count > 0; count -= 1) {
            useExplorerStore.getState().closeSession(0);
          }
          return;
        }
        if (hasDiff) closeDiff();
        useExplorerStore.getState().closeOtherSessions(activeSessionIndex);
      }}
      onCloseAll={() => useExplorerStore.getState().closeInspector()}
    />
  );
}
