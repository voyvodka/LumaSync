import { CAPTURE_DISPLAY_STATE, type DisplayId, type DisplayInfo, type DisplaySnapshot } from "@/shared/contracts/display";

/** What Rust answers for `displays` with `savedId` as the saved choice. */
export function displaySnapshot(displays: DisplayInfo[], savedId: DisplayId | null = null, revision = 1): DisplaySnapshot {
  const chosen = displays.find((display) => display.id === savedId);
  const main = displays.find((display) => display.isPrimary) ?? displays[0];
  return {
    revision,
    displays,
    capture: {
      state:
        main === undefined
          ? CAPTURE_DISPLAY_STATE.WAITING
          : savedId === null
            ? CAPTURE_DISPLAY_STATE.MAIN
            : chosen
              ? CAPTURE_DISPLAY_STATE.CHOSEN
              : CAPTURE_DISPLAY_STATE.EARLIER_MISSING,
      displayId: (chosen ?? main)?.id ?? null,
      name: chosen?.label ?? null,
      width: chosen?.width ?? null,
      height: chosen?.height ?? null,
    },
    saveFailed: false,
  };
}
