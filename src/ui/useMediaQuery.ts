import { useCallback, useSyncExternalStore } from 'react';

/** Phones held sideways and tablets as well, where a strip of small tabs is just as hard to use. */
export const TAB_LIST_QUERY = '(max-width: 700px), (max-width: 900px) and (pointer: coarse)';
/** Up to this width an open entry covers the results list instead of sitting beside it. */
export const COVERING_QUERY = '(max-width: 900px)';

function read(query: string): MediaQueryList | undefined {
  return typeof window === 'undefined' ? undefined : window.matchMedia?.(query);
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = read(query);
      media?.addEventListener('change', onChange);
      return () => media?.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => read(query)?.matches ?? false, () => false);
}
