// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { afterPress } from '../outsidePress';

function pointer(type: string, x: number, y: number, pointerType = 'touch'): PointerEvent {
  const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
  return Object.assign(event, { pointerId: 1, pointerType }) as unknown as PointerEvent;
}

function press(pointerType: string, ...then: PointerEvent[]) {
  const close = vi.fn();
  afterPress(pointer('pointerdown', 1, 300, pointerType), close);
  for (const event of then) window.dispatchEvent(event);
  return close;
}

describe('afterPress', () => {
  it('closes at once for a mouse', () => {
    expect(press('mouse')).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('waits until a touch is lifted', () => {
    expect(press('touch')).not.toHaveBeenCalled();
    expect(press('touch', pointer('pointerup', 1, 300), pointer('pointerup', 1, 300)))
      .toHaveBeenCalledExactlyOnceWith(false);
  });

  it('closes when a touch starts to scroll', () => {
    expect(press('touch', pointer('pointermove', 4, 280), pointer('pointercancel', 0, 0)))
      .toHaveBeenCalledExactlyOnceWith(true);
  });

  it('leaves Back to a swipe from the edge of the screen', () => {
    expect(press('touch', pointer('pointermove', 34, 305), pointer('pointercancel', 0, 0), pointer('pointerup', 1, 300)))
      .not.toHaveBeenCalled();
  });

  it('stops waiting once it is no longer needed', () => {
    const close = vi.fn();
    afterPress(pointer('pointerdown', 1, 300), close)();
    window.dispatchEvent(pointer('pointerup', 1, 300));
    expect(close).not.toHaveBeenCalled();
  });
});
