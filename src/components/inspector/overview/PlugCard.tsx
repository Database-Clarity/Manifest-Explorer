import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { plugEffects, plugTitle } from '../../../manifest/gearSockets';
import type { ClarityDescriptionEntry, OverviewSocketPlug } from '../../../types/manifest';
import { placeAnchored, visibleArea } from '../../../ui/anchorPlacement';
import { BungieIcon } from '../../BungieIcon';
import { ClarityNotes } from './ClarityNotes';
import styles from './Gear.module.scss';
import { tierStyle } from './links';

export type ClarityNotesByHash = Record<number, ClarityDescriptionEntry>;

interface CardTarget {
  plug: OverviewSocketPlug;
  remarks: readonly string[];
  anchor: Element;
}

const NO_REMARKS: readonly string[] = [];
const OPEN_DELAY_MS = 120;
const CARD_WIDTH_PX = 336;
const CARD_GAP_PX = 8;
/** Only one card is open at a time, so every trigger can point at it. */
export const PLUG_CARD_ID = 'overview-plug-card';

const CardContext = createContext<((target: CardTarget | null) => void) | null>(null);
const NotesContext = createContext<ClarityNotesByHash>({});

export function usePlugNotes(): ClarityNotesByHash {
  return useContext(NotesContext);
}

export function StatEffects({ plug }: { plug: OverviewSocketPlug }): ReactNode {
  const effects = plugEffects(plug);
  if (effects.length === 0) return null;
  return (
    <ul className={styles.effects}>
      {effects.map(({ statHash, name, value, isConditional, isCost }) => (
        <li
          key={`${statHash}-${isConditional}`}
          data-tone={isCost ? undefined : value > 0 ? 'better' : 'worse'}
        >
          <b>{value > 0 && !isCost ? `+${value}` : String(value).replace('-', '−')}</b> {name}
          {isConditional ? <span> (when active)</span> : null}
        </li>
      ))}
    </ul>
  );
}

/** Place the card beside its anchor, so it never covers the rest of a column. */
function placeCard(card: HTMLElement, anchor: Element): void {
  const rect = anchor.getBoundingClientRect();
  const area = visibleArea();
  const areaRight = (area.left ?? 0) + area.width - area.edge;
  const height = card.offsetHeight;
  const right = rect.right + CARD_GAP_PX;
  const left = rect.left - CARD_GAP_PX - CARD_WIDTH_PX;
  if (right + CARD_WIDTH_PX <= areaRight || left >= (area.left ?? 0) + area.edge) {
    card.style.left = `${right + CARD_WIDTH_PX <= areaRight ? right : left}px`;
    card.style.top = `${Math.max(area.top, Math.min(rect.top, area.bottom - height))}px`;
    return;
  }
  const placed = placeAnchored({ trigger: rect, area, width: CARD_WIDTH_PX, height, gap: CARD_GAP_PX });
  card.style.left = `${placed.left}px`;
  card.style.top = `${placed.side === 'below' ? Number(placed.top) : rect.top - CARD_GAP_PX - height}px`;
}

function PlugCard({ target }: { target: CardTarget }): ReactNode {
  const card = useRef<HTMLDivElement>(null);
  const { plug, remarks, anchor } = target;
  const entry = usePlugNotes()[plug.hash];
  useLayoutEffect(() => {
    if (card.current) placeCard(card.current, anchor);
  }, [anchor, target, entry]);
  const description = plug.description.trim();

  return createPortal(
    <div ref={card} id={PLUG_CARD_ID} className={styles.card} style={{ width: CARD_WIDTH_PX }} role="tooltip" data-popover="">
      <header className={styles.cardHead}>
        <BungieIcon icon={plug.icon} isEnhanced={plug.isEnhanced} size={40} />
        <span className={styles.cardTitle}>
          <b>{plugTitle(plug)}</b>
          {plug.itemTypeDisplayName ? (
            <span style={tierStyle(plug.tierType)}>{plug.itemTypeDisplayName}</span>
          ) : null}
        </span>
      </header>
      {description ? <p className={styles.cardText}>{description}</p> : null}
      <StatEffects plug={plug} />
      {entry ? <ClarityNotes entry={entry} isCompact /> : null}
      <footer className={styles.cardFoot}>
        <span>{plug.hash}</span>
        {remarks.map((remark) => <span key={remark}>{remark}</span>)}
      </footer>
    </div>,
    document.body,
  );
}

export interface PlugCardProviderProps {
  notes: ClarityNotesByHash;
  children: ReactNode;
}

/** One shared detail card for every plug below it. */
export function PlugCardProvider({ notes, children }: PlugCardProviderProps): ReactNode {
  const [target, setTarget] = useState<CardTarget | null>(null);
  const isOpen = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  const show = useCallback((next: CardTarget | null): void => {
    window.clearTimeout(timer.current);
    const apply = (): void => {
      isOpen.current = next !== null;
      setTarget(next);
    };
    // Moving between neighbours swaps the card at once; only the first one waits.
    if (next && isOpen.current) apply();
    else timer.current = window.setTimeout(apply, next ? OPEN_DELAY_MS : 40);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!target) return;
    const close = (): void => {
      isOpen.current = false;
      setTarget(null);
    };
    const { top, left } = target.anchor.getBoundingClientRect();
    const onScroll = (): void => {
      const now = target.anchor.getBoundingClientRect();
      if (now.top === top && now.left === left) return;
      // Keyboard focus scrolls its own target into view, so the card follows it.
      if (target.anchor.querySelector(':focus-visible')) setTarget({ ...target });
      else close();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // Closing the card must not also close the inspector.
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [target]);

  return (
    <NotesContext.Provider value={notes}>
      <CardContext.Provider value={show}>{children}</CardContext.Provider>
      {target ? <PlugCard target={target} /> : null}
    </NotesContext.Provider>
  );
}

/** Handlers for the element around a plug's link, to show the detail card on hover and focus. */
export function usePlugCard(
  plug: OverviewSocketPlug,
  remarks: readonly string[] = NO_REMARKS,
): {
  onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onFocus: (event: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
} {
  const show = useContext(CardContext);
  return {
    onPointerEnter: (event) => {
      if (event.pointerType !== 'touch') show?.({ plug, remarks, anchor: event.currentTarget });
    },
    onPointerLeave: () => show?.(null),
    onFocus: (event) => {
      if (event.target.matches(':focus-visible')) {
        show?.({ plug, remarks, anchor: event.currentTarget });
      }
    },
    onBlur: () => show?.(null),
  };
}
