import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from '../../../ui/Icons';
import styles from './Overview.module.scss';

interface HiddenSides {
  before: boolean;
  after: boolean;
}

/** One row of chips. Arrows show up at the ends that still hide some. */
export function ChipStrip({
  role,
  label,
  className,
  children,
}: {
  role: 'group' | 'navigation';
  label: string;
  className?: string;
  children: ReactNode;
}): ReactNode {
  const strip = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<HiddenSides>({ before: false, after: false });

  const measure = (): void => {
    const element = strip.current;
    if (!element) return;
    const before = element.scrollLeft > 1;
    const after = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
    setHidden((state) => (state.before === before && state.after === after ? state : { before, after }));
  };
  // The chips change with the filter, which resizes nothing.
  useLayoutEffect(measure);
  useEffect(() => {
    const element = strip.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The keyboard reaches hidden chips by itself, so the arrows stay out of its way.
  const arrow = (direction: -1 | 1): ReactNode => (
    <button
      type="button"
      className={styles.stripArrow}
      data-side={direction < 0 ? 'before' : 'after'}
      tabIndex={-1}
      aria-hidden="true"
      title="Show more"
      onClick={() =>
        strip.current?.scrollBy({ left: direction * strip.current.clientWidth * 0.75, behavior: 'smooth' })
      }
    >
      {direction < 0 ? <ChevronLeftIcon size={13} /> : <ChevronRightIcon size={13} />}
    </button>
  );
  return (
    <div className={[styles.strip, className].filter(Boolean).join(' ')}>
      <div
        ref={strip}
        className={styles.stripChips}
        role={role}
        aria-label={label}
        data-before={hidden.before || undefined}
        data-after={hidden.after || undefined}
        onScroll={measure}
      >
        {children}
      </div>
      {hidden.before ? arrow(-1) : null}
      {hidden.after ? arrow(1) : null}
    </div>
  );
}
