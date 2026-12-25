import { useEffect } from "react";

let held = 0;

/** Counts in something a page would lose by being taken down; the returned call counts it out, once. */
export function holdUnfinishedWork(): () => void {
  let holds = true;
  held += 1;
  return () => {
    if (!holds) return;
    holds = false;
    held -= 1;
  };
}

/** While `active`, the window keeps this page: a left click on the tray icon brings it back as it is. */
export function useUnfinishedWork(active: boolean): void {
  useEffect(() => (active ? holdUnfinishedWork() : undefined), [active]);
}

const WRITTEN_IN = "input:not([type=range], [type=checkbox], [type=radio], [type=button], [type=color]), textarea, [contenteditable=true]";

/** Something a page holds, or a field the user is still in: most save what was typed as they are left. */
export function isWorkUnfinished(): boolean {
  return held > 0 || document.activeElement?.matches(WRITTEN_IN) === true;
}
