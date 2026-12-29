import {
  useEffect,
  useId,
  useRef,
  useState,
  type AnimationEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { ChangelogEntry } from '../data/changelog';
import {
  ChevronDownIcon,
  ClarityWordmark,
  CloseIcon,
  HeartFilledIcon,
  KofiIcon,
  ManifestMark,
} from '../ui/Icons';
import { afterPress } from '../ui/outsidePress';
import { useBackDismiss } from '../utils/browserSteps';
import { CHANGELOG_DOCKED_EVENT } from './changelogDock';
import styles from './ChangelogDialog.module.scss';

export interface ChangelogDialogProps {
  open: boolean;
  onClose: () => void;
  entries: readonly ChangelogEntry[];
  expandedVersions: readonly string[];
  unseenVersions: readonly string[];
}

type DismissRect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

export interface DismissVector {
  dx: number;
  dy: number;
  scale: number;
}

export function computeDismissVector(
  dialogRect: DismissRect,
  targetRect: DismissRect,
): DismissVector {
  return {
    dx:
      targetRect.left +
      targetRect.width / 2 -
      (dialogRect.left + dialogRect.width / 2),
    dy:
      targetRect.top +
      targetRect.height / 2 -
      (dialogRect.top + dialogRect.height / 2),
    scale: Math.max(0.06, Math.min(0.16, targetRect.width / dialogRect.width)),
  };
}

const DISMISS_TARGET_PRIORITY = ['statusbar', 'brand'];
const FOCUSABLE_SELECTOR =
  'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

type ClosingMode = 'target' | 'fallback' | null;

function findDismissTarget(backdrop: HTMLElement | null): {
  element: HTMLElement;
  rect: DOMRect;
} | undefined {
  for (const name of DISMISS_TARGET_PRIORITY) {
    const candidates = document.querySelectorAll<HTMLElement>(`[data-changelog-target="${name}"]`);
    for (const element of candidates) {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        x < 0 ||
        x >= window.innerWidth ||
        y < 0 ||
        y >= window.innerHeight
      ) {
        continue;
      }

      const { display, visibility } = window.getComputedStyle(element);
      if (display === 'none' || visibility === 'hidden' || visibility === 'collapse') continue;

      // Ignore the changelog itself when checking for an occluding surface.
      if (document.elementsFromPoint) {
        const hit = document.elementsFromPoint(x, y).find((node) => !backdrop?.contains(node));
        if (!hit || !element.contains(hit)) continue;
      }

      return { element, rect };
    }
  }
}

export function ChangelogDialog({
  open,
  onClose,
  entries,
  expandedVersions,
  unseenVersions,
}: ChangelogDialogProps): ReactNode {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const keydownCleanupRef = useRef<(() => void) | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);
  const closeStartedRef = useRef(false);
  const closeCompletedRef = useRef(false);
  const dismissTargetRef = useRef<HTMLElement | null>(null);
  const [closingMode, setClosingMode] = useState<ClosingMode>(null);
  const titleId = useId();

  onCloseRef.current = onClose;

  function clearDismissTimers(): void {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = null;
    }
  }

  function dispatchDockedPulse(): void {
    const target = dismissTargetRef.current;
    if (!target) return;
    dismissTargetRef.current = null;
    window.dispatchEvent(new CustomEvent(CHANGELOG_DOCKED_EVENT, { detail: target }));
  }

  function finishClose(): void {
    if (closeCompletedRef.current) return;
    closeCompletedRef.current = true;
    clearDismissTimers();
    dispatchDockedPulse();
    onCloseRef.current();
  }

  function requestClose(): void {
    if (closeStartedRef.current) return;
    closeStartedRef.current = true;
    keydownCleanupRef.current?.();
    keydownCleanupRef.current = null;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finishClose();
      return;
    }

    const dialog = dialogRef.current;
    const dialogRect = dialog?.getBoundingClientRect();
    const target = findDismissTarget(dialog?.parentElement ?? null);

    if (
      dialog &&
      dialogRect &&
      dialogRect.width > 0 &&
      dialogRect.height > 0 &&
      target
    ) {
      const vector = computeDismissVector(dialogRect, target.rect);
      const midProgress = 0.72;
      const midScale = 1 + (vector.scale - 1) * midProgress;
      // Keep the dialog header in view during the first part of upward flights.
      const midTopBeforeTranslation = dialogRect.top + dialogRect.height * (1 - midScale) / 2;
      const midY = Math.max(vector.dy * midProgress, -midTopBeforeTranslation);
      dialog.style.setProperty('--dismiss-x', `${vector.dx}px`);
      dialog.style.setProperty('--dismiss-y', `${vector.dy}px`);
      dialog.style.setProperty('--dismiss-scale', String(vector.scale));
      dialog.style.setProperty('--dismiss-mid-x', `${vector.dx * midProgress}px`);
      dialog.style.setProperty('--dismiss-mid-y', `${midY}px`);
      dialog.style.setProperty('--dismiss-mid-scale', String(midScale));
      dismissTargetRef.current = target.element;
      setClosingMode('target');
      pulseTimerRef.current = window.setTimeout(dispatchDockedPulse, 240);
      closeTimerRef.current = window.setTimeout(finishClose, 360);
      return;
    }

    setClosingMode('fallback');
    closeTimerRef.current = window.setTimeout(finishClose, 220);
  }

  useBackDismiss(open, requestClose);

  function handleDialogAnimationEnd(event: AnimationEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget && closeStartedRef.current) {
      finishClose();
    }
  }

  useEffect(() => {
    if (!open) {
      return;
    }

    closeStartedRef.current = false;
    closeCompletedRef.current = false;
    dismissTargetRef.current = null;
    setClosingMode(null);

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = window.requestAnimationFrame(() => closeRef.current?.focus());

    function handleKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key !== 'Tab') {
        event.stopPropagation();
        return;
      }

      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    const cleanupKeydown = (): void => {
      document.removeEventListener('keydown', handleKeyDown);
    };
    keydownCleanupRef.current = cleanupKeydown;
    return () => {
      window.cancelAnimationFrame(frame);
      cleanupKeydown();
      if (keydownCleanupRef.current === cleanupKeydown) {
        keydownCleanupRef.current = null;
      }
      clearDismissTimers();
      if (!closeStartedRef.current || closeCompletedRef.current) {
        previouslyFocused?.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className={`${styles.backdrop} ${
        closingMode === 'target'
          ? styles.backdropClosing
          : closingMode === 'fallback'
            ? styles.backdropClosingFallback
            : ''
      }`}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          afterPress(event.nativeEvent, requestClose);
        }
      }}
    >
      <div
        ref={dialogRef}
        className={`${styles.dialog} ${
          closingMode === 'target'
            ? styles.closingToTarget
            : closingMode === 'fallback'
              ? styles.closingFallback
              : ''
        }`}
        onAnimationEnd={handleDialogAnimationEnd}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className={styles.header}>
          <div className={styles.heading}>
            <span className={styles.eyebrow}>
              <ManifestMark size={18} />
              <span>Manifest Explorer</span>
              <span className={styles.credit}>
                <span aria-hidden="true">·</span>
                <span>Made with</span>
                <HeartFilledIcon size={11} aria-label="love" />
                <span>by</span>
                <a
                  className={styles.creditLink}
                  href="https://d2clarity.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Clarity"
                  title="Visit Clarity"
                >
                  <ClarityWordmark height={15} aria-label="Clarity" />
                </a>
              </span>
            </span>
            <h2 id={titleId} className={styles.title}>
              What’s new
            </h2>
          </div>
          <div className={styles.headerLinks}>
            <a
              className={`${styles.headerLink} ${styles.kofiLink}`}
              href="https://ko-fi.com/D2Clarity"
              target="_blank"
              rel="noopener noreferrer"
              title="Support Clarity on Ko-Fi"
            >
              <KofiIcon size={14} />
              <span>Support our work on Ko-Fi</span>
            </a>
          </div>
          <button
            ref={closeRef}
            type="button"
            className={styles.closeBtn}
            onClick={requestClose}
            aria-label="Close changelog"
            title="Close"
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div className={styles.content}>
          <div className={styles.releaseList}>
            {entries.map((entry) => {
              const isUnseen = unseenVersions.includes(entry.version);
              return (
                <details
                  key={entry.version}
                  className={styles.release}
                  open={expandedVersions.includes(entry.version)}
                >
                  <summary className={styles.releaseSummary}>
                    <ChevronDownIcon size={14} className={styles.chevron} />
                    <span className={styles.releaseTitle}>{entry.title}</span>
                    <span className={styles.date}>{entry.date}</span>
                    <span className={styles.version}>{entry.version}</span>
                    {isUnseen && <span className={styles.newBadge}>New</span>}
                  </summary>
                  <div className={styles.releaseBody}>
                    <p className={styles.summary}>{entry.summary}</p>
                    {entry.sections.map((section) => (
                      <section key={section.heading} className={styles.section}>
                        <h3 className={styles.sectionTitle}>{section.heading}</h3>
                        <ul className={styles.items}>
                          {section.items.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                      </section>
                    ))}
                  </div>
                </details>
              );
            })}
          </div>
        </div>

        <div className={styles.footer}>
          <p className={styles.footerNote}>
            Reopen from What’s new in{' '}
            <span className={styles.footerDesktopTarget}>the bottom bar.</span>
            <span className={styles.footerMobileTarget}>the Brand Menu.</span>
          </p>
          <button type="button" className={styles.doneButton} onClick={requestClose}>
            Got it
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
