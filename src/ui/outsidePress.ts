const FOLLOWED_EVENTS = ['pointermove', 'pointerup', 'pointercancel'] as const;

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

/**
 * Close something after a press outside it: at once for a mouse, but for a
 * touch only when it is lifted or starts to scroll. Android's Back swipe first
 * reaches the page as a touch at its edge and is then taken away. Closing on
 * contact would let that one swipe close something and go back as well.
 * Returns a way to stop waiting, for when it closed on its own.
 */
export function afterPress(press: PointerEvent, close: (isScroll: boolean) => void): () => void {
  if (press.pointerType !== 'touch' && press.pointerType !== 'pen') {
    close(false);
    return () => {};
  }
  let isVertical = false;
  const follow = (event: PointerEvent): void => {
    if (event.pointerId !== press.pointerId) return;
    if (event.type === 'pointermove') {
      isVertical =
        Math.abs(event.clientY - press.clientY) > Math.abs(event.clientX - press.clientX);
      return;
    }
    stop();
    // A scroll is cancelled too, but only a vertical move can be one here.
    if (event.type === 'pointerup' || isVertical) close(event.type === 'pointercancel');
  };
  const stop = (): void => {
    for (const type of FOLLOWED_EVENTS) window.removeEventListener(type, follow, true);
  };
  for (const type of FOLLOWED_EVENTS) window.addEventListener(type, follow, true);
  return stop;
}
