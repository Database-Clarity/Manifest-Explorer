import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ClearSearchInput } from './ClearSearchInput';
import { ChevronDownIcon, CloseIcon } from './Icons';
import styles from './OpenTabs.module.scss';
import { Popover } from './Popover';

export interface OpenTab {
  id: string;
  label: string;
  /** What tells tabs with the same name apart, such as the table and hash. */
  detail: string;
  icon: ReactNode;
  isCurrent: boolean;
}

export interface OpenTabsProps {
  tabs: readonly OpenTab[];
  /** `counter` is a framed number, as in phone browsers, with a label where there is room. `strip` ends a row of tabs. */
  variant: 'counter' | 'strip';
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onCloseOthers: () => void;
  onCloseAll: () => void;
}

const FILTER_FROM = 11;

function listWidth(count: number, isCounter: boolean): string {
  if (isCounter) return '30rem';
  if (count <= 8) return '20rem';
  return count <= 18 ? '36rem' : '52rem';
}

/** A button with the number of open tabs, and the list it opens. */
export function OpenTabs({
  tabs,
  variant,
  onSelect,
  onClose,
  onCloseOthers,
  onCloseAll,
}: OpenTabsProps): ReactNode {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const firstFocus = useRef<HTMLButtonElement>(null);
  const closedRow = useRef<number | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const isCounter = variant === 'counter';
  const needle = filter.trim().toLowerCase();
  const visible = needle
    ? tabs.filter(({ label, detail }) => `${label} ${detail}`.toLowerCase().includes(needle))
    : tabs;

  useEffect(() => {
    if (!isOpen) return;
    list.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' });
  }, [isOpen]);

  // The focused button leaves with its row, so the row that takes its place gets the focus.
  useLayoutEffect(() => {
    if (closedRow.current === null) return;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>(`.${styles.close}`);
    buttons?.[Math.min(closedRow.current, buttons.length - 1)]?.focus();
    closedRow.current = null;
  }, [tabs]);

  const focusId = (visible.find(({ isCurrent }) => isCurrent) ?? visible[0])?.id;

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={isCounter ? styles.counter : styles.strip}
        aria-label={`Open tabs, ${tabs.length}`}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title={`Open tabs (${tabs.length})`}
        onClick={() => {
          setFilter('');
          setIsOpen((open) => !open);
        }}
      >
        {isCounter ? <b>Open tabs</b> : <ChevronDownIcon size={12} />}
        <span>{tabs.length > 99 ? '99+' : tabs.length}</span>
      </button>
      <Popover
        open={isOpen}
        onClose={() => setIsOpen(false)}
        anchorRef={trigger}
        align="end"
        label="Open tabs"
        initialFocusRef={firstFocus}
        width={listWidth(tabs.length, isCounter)}
        panelClassName={styles.panel}
      >
        <header className={styles.head}>
          <h2>Open tabs ({tabs.length})</h2>
          {tabs.length > 1 ? (
            <button
              type="button"
              className={styles.headAction}
              onClick={() => {
                onCloseOthers();
                setIsOpen(false);
              }}
            >
              Close others
            </button>
          ) : null}
          <button
            type="button"
            className={styles.headAction}
            onClick={() => {
              setIsOpen(false);
              onCloseAll();
            }}
          >
            Close all
          </button>
        </header>
        {tabs.length >= FILTER_FROM || filter ? (
          <ClearSearchInput
            className={styles.filter}
            value={filter}
            onValueChange={setFilter}
            placeholder="Find by name, table, or hash…"
            aria-label="Filter open tabs"
            clearLabel="Clear tab filter"
          />
        ) : null}
        <ul ref={list} className={styles.list} data-wide={!isCounter && tabs.length > 8 ? '' : undefined}>
          {visible.map(({ id, label, detail, icon, isCurrent }, index) => (
            <li
              key={id}
              className={styles.tab}
              aria-current={isCurrent || undefined}
              onMouseDown={(event) => {
                if (event.button === 1) event.preventDefault();
              }}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                onClose(id);
              }}
            >
              <button
                ref={id === focusId ? firstFocus : undefined}
                type="button"
                className={styles.open}
                title={`${label} (${detail})`}
                onClick={() => {
                  setIsOpen(false);
                  onSelect(id);
                }}
              >
                <span className={styles.icon}>{icon}</span>
                <span className={styles.text}>
                  <b>{label}</b>
                  <small>{detail}</small>
                </span>
              </button>
              <button
                type="button"
                className={styles.close}
                aria-label={`Close ${label}`}
                title="Close tab"
                onClick={() => {
                  closedRow.current = index;
                  if (visible.length === 1) setFilter('');
                  onClose(id);
                }}
              >
                <CloseIcon size={14} />
              </button>
            </li>
          ))}
        </ul>
        {visible.length === 0 ? <p className={styles.empty}>No open tabs match that filter.</p> : null}
      </Popover>
    </>
  );
}
