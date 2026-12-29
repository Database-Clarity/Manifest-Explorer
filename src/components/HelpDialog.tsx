/// <reference types="vite/client" />
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '../ui/Icons';
import { afterPress, consumeOutsidePress } from '../ui/outsidePress';
import { useBackDismiss } from '../utils/browserSteps';
import styles from './HelpDialog.module.scss';

export interface HelpDialogProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: ReadonlyArray<readonly [string, string]> = [
  ['/', 'Jump to search bar (when not typing)'],
  ['Ctrl+K', 'Jump to search bar from anywhere'],
  ['↑ / ↓', 'Move the result selection'],
  ['Enter', 'Open the selected result in a new tab'],
  ['Ctrl+Click', 'Open an in-definition link in a new tab'],
  ['Middle-click', 'Open a link in a new tab, or close a tab'],
  ['Alt+← / Alt+→', 'Step back or forward, first within the active tab'],
  ['Alt+W', 'Close the active tab'],
  ['Esc', 'Close a dialog, search focus, or the inspector'],
  ['1–6', 'Switch inspector tab'],
  ['c', 'Copy the current definition hash'],
  ['Shift+C', 'Copy the current definition JSON'],
  ['a', 'Add or remove the current definition from the collector'],
  ['?', 'Open this reference'],
];

const VIEW_SHORTCUTS = [
  ['Formatted', [
    ['Enter / Shift+Enter', 'Next or previous match in Find'],
  ]],
  ['Diff', [
    ['Ctrl/Cmd+F', 'Open Find while focused in the diff'],
    ['Enter / Shift+Enter', 'Next or previous match in Find'],
    ['Alt+↑ / Alt+↓', 'Jump to the previous or next change'],
  ]],
  ['Image viewer', [
    ['+ / −', 'Zoom in or out'],
    ['0 / R', 'Reset the image to fit'],
    ['Space + drag', 'Pan the image'],
  ]],
] as const;

const OPERATORS: ReadonlyArray<readonly [string, string]> = [
  ['tier:exotic element:solar', 'Filters AND together by default'],
  ['element:solar or element:arc', 'OR two alternatives — parenthesize to group them'],
  [
    '(element:solar or element:arc) tier:exotic',
    'Parentheses group an OR; other filters still AND',
  ],
  ['not is:ornament', 'Negate the next filter or group'],
  ['-source:eververse', 'Negate any term with a leading dash'],
  ['-(tier:common or tier:uncommon)', 'Negate a whole parenthesized group'],
  ['not:ornament', 'Shorthand for -is:ornament — negate any is: flag'],
  ['table:perk', 'Restrict results to one table'],
  ['table:artifactperks', 'Restrict results to the Artifact Perks view'],
  ['tier:exotic', 'Filter by item tier'],
  ['tier:>=legendary', 'Range comparison — legendary or higher'],
  ['element:solar', 'Filter by element'],
  ['damage:solar', 'Alias of element:solar'],
  ['class:hunter', 'Filter by guardian class'],
  ['type:weapon', 'Filter by item type'],
  ['subtype:handcannon', 'Filter by weapon subtype'],
  ['ammo:special', 'Filter by ammo type'],
  ['slot:energy', 'Filter by equip slot'],
  ['cat:shader', 'Match an item category'],
  ['season:latest', 'Newest season — or a number like season:26, or an episode name like season:heresy'],
  ['season:>=24', 'Range comparison — season 24 or newer (also <=, <, >)'],
  ['source:raid', 'Filter by item source'],
  ['is:enhanced', 'Only enhanced perks and traits'],
  ['is:craftable', 'Only craftable items'],
  ['is:artifact', 'Only active artifact unlocks'],
  ['is:adept', 'Only adept items'],
  ['is:redacted', 'Only redacted definitions'],
  ['has:lore', 'Only items with lore'],
  ['deep:wolfpack', 'Deep Search — scan raw JSON keys and values for this query'],
  ['-engram', 'Exclude a term'],
  ['1363886209', 'Jump straight to a hash'],
  ['0x514c2131, -1368098261', 'Signed, unsigned, hex, or a pasted list'],
];

const FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join(' ');
}

export function HelpDialog({ open, onClose }: HelpDialogProps): ReactNode {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  const shortcutsId = useId();
  const operatorsId = useId();

  onCloseRef.current = onClose;
  useBackDismiss(open, onClose);

  useEffect(() => {
    if (!open) {
      return;
    }

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => closeRef.current?.focus());

    function handleKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') {
        // Keep global app shortcuts from firing behind the modal.
        event.stopPropagation();
        return;
      }

      const dialog = dialogRef.current;
      if (!dialog) {
        return;
      }

      const focusable = dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        return;
      }

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) {
    return null;
  }

  return createPortal(
    <div
      className={styles.backdrop}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          consumeOutsidePress(event.nativeEvent);
          afterPress(event.nativeEvent, () => onCloseRef.current());
        }
      }}
    >
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className={styles.header}>
          <h2 id={titleId} className={styles.title}>
            Keyboard &amp; search reference
          </h2>
          <button
            ref={closeRef}
            type="button"
            className={styles.closeBtn}
            onClick={() => onCloseRef.current()}
            aria-label="Close reference"
            title="Close"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className={styles.content}>
          <section className={styles.column} aria-labelledby={shortcutsId}>
            <h3 id={shortcutsId} className={styles.sectionTitle}>
              Keyboard shortcuts
            </h3>
            <div className={styles.rows}>
              {SHORTCUTS.map(([keys, description]) => (
                <div key={keys} className={styles.row}>
                  <kbd className={styles.kbd}>{keys}</kbd>
                  <span className={styles.rowText}>{description}</span>
                </div>
              ))}
            </div>
            {VIEW_SHORTCUTS.map(([heading, shortcuts]) => (
              <section key={heading}>
                <h4 className={styles.shortcutGroupTitle}>{heading}</h4>
                <div className={styles.rows}>
                  {shortcuts.map(([keys, description]) => (
                    <div key={keys} className={styles.row}>
                      <kbd className={styles.kbd}>{keys}</kbd>
                      <span className={styles.rowText}>{description}</span>
                    </div>
                  ))}
                </div>
              </section>
            ))}
          </section>

          <section className={styles.column} aria-labelledby={operatorsId}>
            <h3 id={operatorsId} className={styles.sectionTitle}>
              Search operators
            </h3>
            <div className={styles.rows}>
              {OPERATORS.map(([operator, description]) => (
                <div key={operator} className={cx(styles.row, styles.opRow)}>
                  <code className={styles.op}>{operator}</code>
                  <span className={styles.rowText}>{description}</span>
                </div>
              ))}
            </div>
          </section>
        </div>

        <p className={styles.footer}>
          Press <kbd className={styles.kbd}>Esc</kbd> to close this reference.
        </p>
      </div>
    </div>,
    document.body,
  );
}
