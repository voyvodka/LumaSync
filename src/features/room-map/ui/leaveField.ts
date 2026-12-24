/** Esc in a field: the keys go to the room it stands in. A popover's field has none around it and is
 *  only left, so the next Esc closes the popover. */
export function leaveField(field: HTMLElement): void {
  const room = field.closest<HTMLElement>(".lm-room-editor");
  if (room) room.focus({ preventScroll: true });
  else field.blur();
}
