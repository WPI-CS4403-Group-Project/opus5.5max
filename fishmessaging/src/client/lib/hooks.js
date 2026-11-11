import { useEffect, useState } from 'react';

export function useDebouncedValue(value, delayMs) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

/** True on phones and tablets, where Enter should add a new line instead of sending. */
export function isTouchFirst() {
  return window.matchMedia('(hover: none) and (pointer: coarse)').matches;
}

export function isNarrowScreen() {
  return window.matchMedia('(max-width: 760px)').matches;
}
