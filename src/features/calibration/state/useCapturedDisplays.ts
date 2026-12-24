import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { shellStore } from "@/features/persistence/shellStore";
import type { DisplayInfo } from "@/shared/contracts/display";
import { displayName } from "@/shared/ui/DisplayMenu/displayName";

import { peekLedSetupSource, readLedSetupSource, type LedSetupSource } from "./ledSetupSource";

export interface CapturedDisplays {
  displays: DisplayInfo[];
  /** The one captured. A saved display that is gone reads as the main one, as Rust captures it. */
  selected: DisplayInfo;
}

function readDisplays(source: LedSetupSource | null): CapturedDisplays | null {
  if (source === null) return null;
  const { displays, selectedDisplayId } = source;
  const selected =
    displays.find((display) => display.id === selectedDisplayId) ??
    displays.find((display) => display.isPrimary) ??
    displays[0];
  return selected === undefined ? null : { displays, selected };
}

/** The displays and the captured one; `null` until they are known, and with none. */
export function useCapturedDisplays(): CapturedDisplays | null {
  const [source, setSource] = useState<LedSetupSource | null>(peekLedSetupSource);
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
    const stop = shellStore.onSaved((saved) => {
      if ("selectedDisplayId" in saved) read();
    });
    // Nothing announces a display plugged in or out; coming back to the window is when it is looked for.
    window.addEventListener("focus", read);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", read);
      stop();
    };
  }, []);
  return readDisplays(source);
}

/**
 * Saves the display every output's Ambilight is captured from; Rust moves a running capture on the
 * save. Picking the one already captured saves too: that is how a capture that died starts again.
 */
export function useChooseCapturedDisplay(): (display: DisplayInfo) => void {
  return useCallback((display) => {
    shellStore.save({ selectedDisplayId: display.id }).catch((error: unknown) => {
      console.error("[LumaSync] saving the captured display failed:", error);
    });
  }, []);
}

/** The captured display's name, for a strip's Layout row, when there is more than one to tell apart. */
export function useCapturedDisplayName(): string | null {
  const { t } = useTranslation();
  const captured = useCapturedDisplays();
  if (captured === null || captured.displays.length < 2) return null;
  return displayName(captured.selected, captured.displays, t);
}
