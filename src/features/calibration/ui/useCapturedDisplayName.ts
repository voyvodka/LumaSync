import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CaptureDisplayStatus, DisplayInfo } from "@/shared/contracts/display";
import { listenDisplaysChanged } from "../displayEventsApi";
import { noteDisplays, peekLedSetupSource, readLedSetupSource } from "../state/ledSetupSource";
import { displayName } from "./top/displayName";

/**
 * The captured display's name, for a strip's Layout row, when there is more than one to tell apart;
 * `null` with one display, or before the displays are known. It is chosen in LED Setup alone.
 */
export function useCapturedDisplayName(): string | null {
  const { t } = useTranslation();
  const [source, setSource] = useState<{ displays: DisplayInfo[]; capture: CaptureDisplayStatus } | null>(
    peekLedSetupSource,
  );
  useEffect(() => {
    let cancelled = false;
    readLedSetupSource()
      .then((next) => {
        if (!cancelled) setSource(next);
      })
      .catch((error: unknown) => {
        console.warn("[LumaSync] the captured display's name could not be read:", error);
      });
    const listening = listenDisplaysChanged((snapshot) => {
      if (!cancelled) setSource(noteDisplays(snapshot));
    }).catch((error: unknown) => {
      console.error("[LumaSync] listening for display changes failed:", error);
      return null;
    });
    return () => {
      cancelled = true;
      void listening.then((stop) => stop?.());
    };
  }, []);
  if (source === null || source.displays.length < 2) return null;
  const display = source.displays.find((candidate) => candidate.id === source.capture.displayId);
  return display ? displayName(display, source.displays, t) : null;
}
