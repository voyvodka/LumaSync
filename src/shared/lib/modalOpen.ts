import { useSyncExternalStore } from "react";

import { createStore } from "./store";

const open = createStore(0);

/** Counts a modal dialog in; the returned call counts it out, once. `useDialogFocus` does both. */
export function raiseModal(): () => void {
  let raised = true;
  open.set(open.get() + 1);
  return () => {
    if (!raised) return;
    raised = false;
    open.set(open.get() - 1);
  };
}

/** Whether a modal dialog owns the window, for the handlers that sit outside its focus trap. */
export function isModalOpen(): boolean {
  return open.get() > 0;
}

export function useModalOpen(): boolean {
  return useSyncExternalStore(open.subscribe, isModalOpen);
}
