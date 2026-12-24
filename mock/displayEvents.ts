import { DISPLAY_EVENTS } from "../src/shared/contracts/display";
import { displaySnapshot } from "./displays";
import { emitMockEvent } from "./events";
import { mutate } from "./state";

/** After a change of the displays or of the choice: a new revision, told to the app. */
export function announceDisplays(): void {
  mutate((w) => {
    w.displaysRevision = (w.displaysRevision ?? 1) + 1;
  });
  void emitMockEvent(DISPLAY_EVENTS.CHANGED, displaySnapshot());
}
