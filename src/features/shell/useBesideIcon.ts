import { useEffect } from "react";

import type { BesideNews } from "@/shared/contracts/shell";
import { useStableCallback } from "@/shared/lib/useStableCallback";

import { answerBeside } from "./besideApi";
import { listenBeside } from "./besideEventsApi";
import { waitForFrames } from "./frameWait";
import { compactFrame, windowLifecycleSettled } from "./windowLifecycle";

export interface BesideIconInput {
  /** Something in the window would be lost by laying out compact. */
  holdsWork: () => boolean;
  beginVisit: () => Promise<void>;
  endVisit: (kept: boolean) => Promise<void>;
}

/**
 * A left click on the tray icon (Windows): compact beside it, until the user clicks elsewhere. Rust owns the
 * click, the place and the end; the page lays itself out and answers. See docs/architecture/ui-and-shell.md,
 * "Compact beside the tray icon".
 */
export function useBesideIcon({ holdsWork, beginVisit, endVisit }: BesideIconInput): void {
  const visit = async (turn: number): Promise<void> => {
    await windowLifecycleSettled();
    if (holdsWork()) {
      await answerBeside(turn, { kind: "asIs" });
      return;
    }
    await beginVisit();
    const goesOn = await answerBeside(turn, { kind: "place", ...compactFrame() });
    // At the size it will be seen in, or the window would open on the last picture of the other one.
    if (goesOn) await waitForFrames(2);
    if (!goesOn || !(await answerBeside(turn, { kind: "show" }))) await endVisit(false);
  };
  const hear = useStableCallback(async ({ turn, state }: BesideNews) => {
    try {
      if (state === "asked") await visit(turn);
      else await endVisit(state === "kept");
    } catch (error) {
      console.error("[LumaSync] the window beside the tray icon failed:", error);
      await endVisit(false).catch((failure: unknown) => console.error("[LumaSync] the window did not go back to what it was:", failure));
    }
  });
  useEffect(() => {
    const listening = listenBeside((news) => void hear(news)).catch((error: unknown) => {
      console.error("[LumaSync] the page cannot follow a click on the tray icon:", error);
      return null;
    });
    return () => void listening.then((stop) => stop?.());
  }, [hear]);
}
