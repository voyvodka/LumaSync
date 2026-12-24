/** True when a key event belongs to a form control or editable region, so an
 *  app shortcut must stand aside and let the native behaviour run — typing,
 *  Backspace, arrow keys on a slider, and the field's own Cmd/Ctrl+Z undo. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Leaves the field being edited inside `within`, so it saves what was typed. For a press that takes
 *  the field away: React reports no blur for an element it unmounts. */
export function leaveFieldIn(within: Element | null): void {
  const field = document.activeElement;
  if (isEditableTarget(field) && within?.contains(field)) (field as HTMLElement).blur();
}

const TEXTLESS_INPUTS: ReadonlySet<string> = new Set([
  "range", "checkbox", "radio", "button", "submit", "reset", "color", "file", "image",
]);

/** The narrower test, for an app-wide shortcut: a slider or a box keeps focus after a press, and a
 *  modifier and a digit mean nothing to it. */
export function takesText(target: EventTarget | null): boolean {
  return isEditableTarget(target) && !(target instanceof HTMLInputElement && TEXTLESS_INPUTS.has(target.type));
}
