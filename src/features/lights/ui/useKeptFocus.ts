import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from "react";

export interface KeptFocus<T extends HTMLElement> {
  ref: RefObject<T | null>;
  onFocus: () => void;
  onBlur: (event: FocusEvent<T>) => void;
}

/**
 * A light's row changes what it offers when the light does: its switch goes and a way to its page
 * comes. Focus went with the switch to the top of the window; it moves to what took its place.
 */
export function useKeptFocus<T extends HTMLElement>(offers: string): KeptFocus<T> {
  const ref = useRef<T | null>(null);
  const focused = useRef(false);
  const offered = useRef(offers);
  useLayoutEffect(() => {
    if (offered.current === offers) return;
    offered.current = offers;
    if (!focused.current || document.activeElement !== document.body) return;
    ref.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [offers]);
  return {
    ref,
    onFocus: () => {
      focused.current = true;
    },
    // A window that loses focus blurs it too, and gives it back.
    onBlur: ({ target }) => {
      if (document.activeElement !== target) focused.current = false;
    },
  };
}
