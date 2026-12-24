import { useEffect, useMemo, useState } from "react";
import type { TFunction } from "i18next";

import { getDisplays } from "@/features/calibration/calibrationApi";
import { listenDisplaysChanged } from "@/features/calibration/displayEventsApi";
import { noteDisplays } from "@/features/calibration/state/ledSetupSource";
import { displayName } from "@/features/calibration/ui/top/displayName";
import { CAPTURE_DISPLAY_STATE, type DisplaySnapshot } from "@/shared/contracts/display";

import type { MissingDisplay } from "./buildShellNotices";

export function missingDisplayOf({ displays, capture }: DisplaySnapshot, t: TFunction): MissingDisplay | null {
  if (capture.state === CAPTURE_DISPLAY_STATE.MAIN || capture.state === CAPTURE_DISPLAY_STATE.CHOSEN) return null;
  const standIn = displays.find((display) => display.id === capture.displayId);
  const only = displays.length === 1 ? displays[0] : null;
  return {
    state: capture.state,
    name: capture.name?.trim() || null,
    standIn: standIn ? displayName(standIn, displays, t) : null,
    only: only ? { id: only.id, name: displayName(only, displays, t) } : null,
  };
}

/** The display Ambilight should show, while it is not there: read once as Ambilight starts, then as Rust announces it. */
export function useMissingDisplay(enabled: boolean, t: TFunction): MissingDisplay | null {
  const [seen, setSeen] = useState<DisplaySnapshot | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const take = (snapshot: DisplaySnapshot) => {
      if (!cancelled) setSeen(noteDisplays(snapshot));
    };
    // Listened to before the read, so a change between the two is not missed.
    const listening = listenDisplaysChanged(take).catch((error: unknown) => {
      console.error("[LumaSync] the notices cannot follow display changes:", error);
      return null;
    });
    getDisplays()
      .then(take)
      .catch((error: unknown) => {
        console.warn("[LumaSync] the displays could not be read for the notices:", error);
      });
    return () => {
      cancelled = true;
      void listening.then((stop) => stop?.());
    };
  }, [enabled]);
  return useMemo(() => (enabled && seen !== null ? missingDisplayOf(seen, t) : null), [enabled, seen, t]);
}
