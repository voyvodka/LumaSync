import { DISPLAY_EVENTS, type DisplaySnapshot } from "../src/shared/contracts/display";
import { displaySnapshot, waitsForDisplay } from "./displays";
import { emitMockEvent } from "./events";
import { mutate } from "./state";

let ends: ReturnType<typeof setTimeout> | null = null;

/** The snapshot, and the word once the wait for a chosen display that is not there is over. */
export function followDisplays(): DisplaySnapshot {
  const left = waitsForDisplay();
  if (left !== null && ends === null) {
    ends = setTimeout(() => {
      ends = null;
      // Gone a second time since, it is waited for anew.
      if (waitsForDisplay() === null) announceDisplays();
      else followDisplays();
    }, left);
  }
  return displaySnapshot();
}

/** After a change of the displays or of the choice: a new revision, told to the app. */
export function announceDisplays(): void {
  mutate((w) => {
    w.displaysRevision = (w.displaysRevision ?? 1) + 1;
  });
  void emitMockEvent(DISPLAY_EVENTS.CHANGED, followDisplays());
}
