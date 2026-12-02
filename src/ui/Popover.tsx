/// <reference types="vite/client" />
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from './Icons';
import styles from './Popover.module.scss';

export interface PopoverProps {
  open: boolean;
  onClose: () => void;
  /** Element the panel is anchored to. Focus returns here when the panel closes. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Align the panel's start or end edge with the anchor. */
  align?: 'start' | 'end';
  /** Accessible name for the dialog surface. */
  label: string;
  /** Show a sticky heading with a close button. */
  heading?: string;
  /** Optional fixed width, for example `18rem`. Clamped to the viewport. */
  width?: string;
  /** Keep the anchor usable by limiting the panel to the space beneath it. */
  stayBelowAnchor?: boolean;
  /** Focus this element when the panel opens, instead of leaving focus on the anchor. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Return focus to the anchor on close. Defaults to true; set false for mobile flows. */
  restoreFocus?: boolean;
  /** Override the return target when the anchor is a layout container. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Extra class merged onto the panel, for panel-owned layout (padding, scroll regions). */
  panelClassName?: string;
  children: ReactNode;
}

interface Position {
  top: number;
  left: number;
  maxHeight: number;
  maxWidth: number;
}

const VIEWPORT_INSET = 8;
const ANCHOR_GAP = 6;

/** Consume the dismissal gesture even if the overlay unmounts before its click. */
export function consumeOutsidePress(event: PointerEvent): void {
  event.preventDefault();
  event.stopImmediatePropagation();

  const cleanup = (): void => {
    window.removeEventListener('click', consumeClick, true);
    window.removeEventListener('auxclick', consumeClick, true);
    window.removeEventListener('pointerdown', cleanup, true);
  };
  const consumeClick = (click: MouseEvent): void => {
    if (click.type === 'click' && click.isTrusted && click.detail === 0) return;
    click.preventDefault();
    click.stopImmediatePropagation();
    cleanup();
  };
  window.addEventListener('click', consumeClick, true);
  window.addEventListener('auxclick', consumeClick, true);
  window.addEventListener('pointerdown', cleanup, true);
}

export function Popover({
  open,
  onClose,
  anchorRef,
  align = 'start',
  label,
  heading,
  width,
  stayBelowAnchor = false,
  initialFocusRef,
  restoreFocus = true,
  returnFocusRef,
  panelClassName,
  children,
}: PopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const restoreOnCloseRef = useRef(true);
  const [position, setPosition] = useState<Position | null>(null);
  const placed = position !== null;

  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }

    const updatePosition = (): void => {
      const anchor = anchorRef.current;
      if (!anchor) {
        return;
      }

      const rect = anchor.getBoundingClientRect();
      const panel = panelRef.current;
      // visualViewport tracks the actually visible area above the mobile
      // keyboard (and any pinch-zoom pan), where innerHeight does not.
      const visualViewport = window.visualViewport;
      const viewportLeft = visualViewport?.offsetLeft ?? 0;
      const viewportTop = visualViewport?.offsetTop ?? 0;
      const viewportWidth = visualViewport?.width ?? window.innerWidth;
      const viewportHeight = visualViewport?.height ?? window.innerHeight;
      const maxWidth = Math.max(0, viewportWidth - VIEWPORT_INSET * 2);
      const viewportBottom = viewportTop + viewportHeight - VIEWPORT_INSET;
      const belowAnchor = Math.max(viewportTop + VIEWPORT_INSET, rect.bottom + ANCHOR_GAP);
      const maxHeight = Math.max(
        0,
        stayBelowAnchor ? viewportBottom - belowAnchor : viewportHeight - VIEWPORT_INSET * 2,
      );
      const panelWidth = Math.min(panel?.offsetWidth ?? rect.width, maxWidth);
      const panelHeight = Math.min(panel?.offsetHeight ?? 0, maxHeight);

      const minLeft = viewportLeft + VIEWPORT_INSET;
      const maxLeft = Math.max(
        minLeft,
        viewportLeft + viewportWidth - panelWidth - VIEWPORT_INSET,
      );
      const preferredLeft = align === 'end' ? rect.right - panelWidth : rect.left;
      const left = Math.min(Math.max(preferredLeft, minLeft), maxLeft);

      const minTop = viewportTop + VIEWPORT_INSET;
      const maxTop = Math.max(
        minTop,
        viewportTop + viewportHeight - panelHeight - VIEWPORT_INSET,
      );
      let top = belowAnchor;
      if (!stayBelowAnchor && top + panelHeight > viewportBottom) {
        const above = rect.top - panelHeight - ANCHOR_GAP;
        top = above >= minTop && above <= maxTop ? above : maxTop;
      }
      top = Math.min(Math.max(top, minTop), maxTop);

      setPosition({ top, left, maxHeight, maxWidth });
    };

    updatePosition();

    const visualViewport = window.visualViewport;
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    visualViewport?.addEventListener('resize', updatePosition);
    visualViewport?.addEventListener('scroll', updatePosition);

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updatePosition) : null;
    if (observer && panelRef.current) {
      observer.observe(panelRef.current);
    }

    const frame = window.requestAnimationFrame(updatePosition);

    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      visualViewport?.removeEventListener('resize', updatePosition);
      visualViewport?.removeEventListener('scroll', updatePosition);
      observer?.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [open, align, anchorRef, stayBelowAnchor]);

  useLayoutEffect(() => {
    if (!open || !placed) return;
    const control = initialFocusRef?.current ?? closeButtonRef.current;
    control?.focus({ preventScroll: true });
  }, [open, placed, initialFocusRef]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      const targetElement = target instanceof Element ? target : target.parentElement;
      if (targetElement?.closest('[data-select-popup]')) return;
      if (panelRef.current?.contains(target)) {
        return;
      }
      if (anchorRef.current?.contains(target)) {
        return;
      }
      const desktopToolbarSwitch =
        event.pointerType === 'mouse' &&
        window.matchMedia('(min-width: 701px)').matches &&
        targetElement?.closest('[data-popover-switch]');
      if (desktopToolbarSwitch) {
        restoreOnCloseRef.current = false;
      } else {
        consumeOutsidePress(event);
      }
      onCloseRef.current();
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return;
      }
      if (document.querySelector('[data-select-open]')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open || !restoreFocus) {
      return;
    }

    restoreOnCloseRef.current = true;
    const origin = returnFocusRef?.current ?? anchorRef.current;
    return () => {
      const active = document.activeElement;
      if (restoreOnCloseRef.current && origin?.isConnected &&
          (active === document.body || panelRef.current?.contains(active))) {
        origin.focus({ preventScroll: true });
      }
    };
  }, [open, anchorRef, restoreFocus, returnFocusRef]);

  if (!open) {
    return null;
  }

  const panelStyle: CSSProperties = {
    top: position?.top ?? 0,
    left: position?.left ?? 0,
    width,
    maxHeight: position?.maxHeight,
    maxWidth: position?.maxWidth,
    visibility: position ? 'visible' : 'hidden',
  };

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={label}
      className={panelClassName ? `${styles.panel} ${panelClassName}` : styles.panel}
      style={panelStyle}
      data-popover="true"
      tabIndex={-1}
    >
      {heading && (
        <div className={styles.heading} data-popover-heading>
          <h2>{heading}</h2>
          <button
            ref={closeButtonRef}
            type="button"
            className={styles.close}
            aria-label={`Close ${label}`}
            data-popover-close
            onClick={onClose}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      )}
      {children}
    </div>,
    document.body,
  );
}
