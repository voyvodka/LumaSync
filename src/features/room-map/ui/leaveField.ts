/** Esc in a field: the keys go to the room it stands in, or to the popover, so a screen reader keeps its
 *  place and the next Esc closes that. A popover takes focus only from here: were it always to, a press on
 *  the padding round a drawer's cards would leave them. */
export function leaveField(field: HTMLElement): void {
  const popover = field.closest<HTMLElement>('[role="dialog"]');
  if (popover && !popover.hasAttribute("tabindex")) popover.tabIndex = -1;
  const home = popover ?? field.closest<HTMLElement>(".lm-room-editor");
  if (home) home.focus({ preventScroll: true });
  else field.blur();
}
