import { useEffect, useState, type RefObject } from 'react';

export const CHANGELOG_DOCKED_EVENT = 'manifest-explorer:changelog-docked';

export function useChangelogDocked(targetRef: RefObject<HTMLButtonElement | null>): boolean {
  const [changelogDocked, setChangelogDocked] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    let frame: number | undefined;

    function handleDocked(event: Event): void {
      if (!targetRef.current || (event as CustomEvent<HTMLElement>).detail !== targetRef.current) {
        return;
      }

      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        setChangelogDocked(false);
        frame = window.requestAnimationFrame(() => {
          frame = undefined;
          setChangelogDocked(true);
        });
      } else {
        setChangelogDocked(true);
      }

      timer = window.setTimeout(() => {
        timer = undefined;
        setChangelogDocked(false);
      }, 520);
    }

    window.addEventListener(CHANGELOG_DOCKED_EVENT, handleDocked);
    return () => {
      window.removeEventListener(CHANGELOG_DOCKED_EVENT, handleDocked);
      if (timer !== undefined) window.clearTimeout(timer);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [targetRef]);

  return changelogDocked;
}
