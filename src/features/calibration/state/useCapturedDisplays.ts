import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { CAPTURE_DISPLAY_STATE, type CaptureDisplayStatus, type DisplayInfo } from "@/shared/contracts/display";
import { displayName } from "@/shared/ui/DisplayMenu/displayName";
import { missingChoice, type MissingChoice } from "@/shared/ui/DisplayMenu/missingChoice";

import { chooseCaptureDisplay } from "../calibrationApi";
import { listenDisplaysChanged } from "../displayEventsApi";
import { noteDisplays, peekLedSetupSource, readLedSetupSource } from "./ledSetupSource";

export interface CapturedDisplays {
  displays: DisplayInfo[];
  /** The one captured, as Rust answers it: the main one stands in for a saved one that is gone.
   *  `null` while the light comes from none. */
  selected: DisplayInfo | null;
  /** Nothing is chosen: the light moves with the main one. */
  followsMain: boolean;
  /** The chosen one while it is not there. */
  missing: MissingChoice | null;
}

type Shown = { displays: DisplayInfo[]; capture: CaptureDisplayStatus };

/** The displays and the captured one; `null` until they are known, and with none. */
export function useCapturedDisplays(): CapturedDisplays | null {
  const [source, setSource] = useState<Shown | null>(peekLedSetupSource);
  useEffect(() => {
    let cancelled = false;
    const read = () => {
      readLedSetupSource()
        .then((next) => {
          if (!cancelled) setSource(next);
        })
        .catch((error: unknown) => {
          console.warn("[LumaSync] the displays could not be read:", error);
        });
    };
    read();
    const listening = listenDisplaysChanged((snapshot) => {
      if (!cancelled) setSource(noteDisplays(snapshot));
    }).catch((error: unknown) => {
      console.error("[LumaSync] listening for display changes failed:", error);
      return null;
    });
    // Rust announces what the system reports to it; coming back to the window finds what went unreported.
    window.addEventListener("focus", read);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", read);
      void listening.then((stop) => stop?.());
    };
  }, []);
  if (source === null || source.displays.length === 0) return null;
  const { displays, capture } = source;
  return {
    displays,
    selected: displays.find((display) => display.id === capture.displayId) ?? null,
    followsMain: capture.state === CAPTURE_DISPLAY_STATE.MAIN,
    missing: missingChoice(capture),
  };
}

/**
 * Saves the display every output's Ambilight is captured from; Rust moves a running capture on the
 * save. Picking the one already captured saves too: that is how a capture that died starts again.
 * `null` follows the main display.
 */
export function useChooseCapturedDisplay(): (display: DisplayInfo | null) => void {
  return useCallback((display) => {
    chooseCaptureDisplay(display?.id ?? null).catch((error: unknown) => {
      console.error("[LumaSync] saving the captured display failed:", error);
    });
  }, []);
}

/** The captured display's name, for a strip's Layout row, when there is more than one to tell apart. */
export function useCapturedDisplayName(): string | null {
  const { t } = useTranslation();
  const captured = useCapturedDisplays();
  if (captured === null || captured.selected === null || captured.displays.length < 2) return null;
  return displayName(captured.selected, captured.displays, t);
}
