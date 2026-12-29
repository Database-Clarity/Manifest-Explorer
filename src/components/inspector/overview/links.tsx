import {
  createContext,
  useContext,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type { OverviewLink } from '../../../manifest/overviewModel';
import type { DefinitionRef } from '../../../types/manifest';
import { ExternalLinkIcon } from '../../../ui/Icons';
import { getTierColorVar } from '../../../ui/rarity';
import { BungieIcon } from '../../BungieIcon';
import { activateOnMiddleClick, preventMiddleClickAutoScroll } from '../../middleClick';
import styles from './Overview.module.scss';

export type NavigateRef = (ref: DefinitionRef, inNewTab?: boolean) => void;

export interface OverviewActions {
  navigate: NavigateRef;
  /** Address of a definition, for the browser's own link menu. */
  hrefOf: (ref: DefinitionRef) => string;
  copy: (text: string, label: string) => void;
  /** Reveal a field of the inspected definition in the Formatted tab. */
  showPath?: (path: string) => void;
  /** Open another definition with one of its fields revealed. */
  showReferencePath?: (ref: DefinitionRef, path: string, inNewTab?: boolean) => void;
}

const OverviewActionsContext = createContext<OverviewActions | null>(null);
export const OverviewActionsProvider = OverviewActionsContext.Provider;

export function useOverviewActions(): OverviewActions {
  const actions = useContext(OverviewActionsContext);
  if (!actions) throw new Error('Overview components need an OverviewActionsProvider.');
  return actions;
}

/** Only the fields navigation needs, so history entries stay small. */
export function toRef(link: OverviewLink): DefinitionRef {
  return {
    table: link.table,
    hash: link.hash,
    ...(link.isUnnamed ? {} : { label: link.label }),
    ...(link.icon ? { icon: link.icon } : {}),
  };
}

export function tierStyle(tierType?: number): { color: string } | undefined {
  const color = getTierColorVar(tierType);
  return color ? { color } : undefined;
}

interface RefLinkProps {
  target: DefinitionRef;
  className: string | undefined;
  title?: string;
  ariaLabel?: string;
  ariaCurrent?: boolean;
  describedBy?: string;
  children: ReactNode;
}

/**
 * Every definition link opens in place on a plain click and in a new inspector
 * tab on Ctrl/Cmd+Click or middle-click. Everything else is up to the browser.
 */
export function RefLink({
  target,
  className,
  title,
  ariaLabel,
  ariaCurrent,
  describedBy,
  children,
}: RefLinkProps): ReactNode {
  const { navigate, hrefOf } = useOverviewActions();
  return (
    <a
      href={hrefOf(target)}
      className={`${styles.ref} ${className ?? ''}`}
      title={title}
      aria-label={ariaLabel}
      aria-current={ariaCurrent ? 'true' : undefined}
      aria-describedby={describedBy}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(target, event.ctrlKey || event.metaKey);
      }}
      onMouseDown={preventMiddleClickAutoScroll}
      onAuxClick={(event: MouseEvent<HTMLAnchorElement>) =>
        activateOnMiddleClick(event, () => navigate(target, true))
      }
    >
      {children}
    </a>
  );
}

/** Explicit new-tab action, the only route to it on touch screens. */
export function NewTabButton({ target, name }: { target: DefinitionRef; name: string }): ReactNode {
  const { navigate } = useOverviewActions();
  return (
    <button
      type="button"
      className={styles.rowAction}
      aria-label={`Open ${name} in new tab`}
      title={`Open ${name} in new tab`}
      onClick={() => navigate(target, true)}
      onMouseDown={preventMiddleClickAutoScroll}
      onAuxClick={(event) => activateOnMiddleClick(event, () => navigate(target, true))}
    >
      <ExternalLinkIcon size={14} />
    </button>
  );
}

export function LinkChip({ link, isLabelled }: { link: OverviewLink; isLabelled?: boolean }): ReactNode {
  return (
    <RefLink
      target={toRef(link)}
      className={styles.linkChip}
      title={link.subtitle ? `${link.label} — ${link.subtitle}` : link.label}
    >
      {link.icon ? <BungieIcon icon={link.icon} size={16} /> : null}
      {link.quantity ? <span className={styles.chipQuantity}>{link.quantity.toLocaleString()}</span> : null}
      <span className={styles.chipLabel} style={tierStyle(link.tierType)}>
        {/* Next to a label, the kind of an unnamed definition is already clear. */}
        {isLabelled && link.isUnnamed ? link.hash : link.label}
      </span>
    </RefLink>
  );
}

/** Wrapping chips that fold a long tail behind a count. */
export function LinkChips({
  links,
  limit = 6,
  isLabelled,
}: {
  links: OverviewLink[];
  limit?: number;
  isLabelled?: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  // Names say more than numbers, so they get the places before the fold.
  const ordered = [...links.filter((link) => !link.isUnnamed), ...links.filter((link) => link.isUnnamed)];
  const shown = open ? ordered : ordered.slice(0, limit);
  const rest = links.length - shown.length;
  return (
    <span className={styles.chips}>
      {shown.map((link, index) => (
        <LinkChip key={`${link.table}:${link.hash}:${index}`} link={link} isLabelled={isLabelled} />
      ))}
      {rest > 0 ? (
        <button type="button" className={styles.moreChip} onClick={() => setOpen(true)}>
          +{rest.toLocaleString()} more
        </button>
      ) : null}
    </span>
  );
}
