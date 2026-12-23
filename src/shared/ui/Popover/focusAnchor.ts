/**
 * Hands focus back to what opened a popover. A group takes none itself — a popover beside a radio
 * group floats off the whole of it — so its one tab stop does, or focus would fall to the page.
 */
export function focusAnchor(anchor: HTMLElement | null) {
  if (!anchor) return;
  const takesFocus = anchor.tabIndex >= 0 || anchor.hasAttribute("tabindex");
  (takesFocus ? anchor : anchor.querySelector<HTMLElement>('[tabindex="0"]:not(:disabled)'))?.focus();
}
