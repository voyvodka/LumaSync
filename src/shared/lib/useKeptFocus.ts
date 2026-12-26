import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from "react";

export interface KeptFocus<T extends HTMLElement> {
  ref: RefObject<T | null>;
  onFocus: () => void;
  onBlur: (event: FocusEvent<T>) => void;
}

/**
 * A row changes what it offers when its device does: "Retry" goes and "Flash" comes. Focus went with the button to the
 * top of the window; it moves to what took its place. What is on its way out is `inert`, and takes none.
 */
export function useKeptFocus<T extends HTMLElement>(offers: string): KeptFocus<T> {
  const ref = useRef<T | null>(null);
  const focused = useRef(false);
  const offered = useRef(offers);
  useLayoutEffect(() => {
    if (offered.current === offers) return;
    offered.current = offers;
    if (!focused.current || document.activeElement !== document.body) return;
    const buttons = [...(ref.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
    buttons.find((button) => button.closest("[inert]") === null)?.focus({ preventScroll: true });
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
