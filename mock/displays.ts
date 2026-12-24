/**
 * The displays and the one the lights follow, as `commands/displays.rs` answers them: one snapshot
 * for the command, the event and everything that needs to know where the capture is.
 */

import {
  CAPTURE_DISPLAY_STATE,
  type CaptureDisplayStatus,
  type DisplayInfo,
  type DisplaySnapshot,
  type SavedDisplay,
} from "../src/shared/contracts/display";
import { getWorld } from "./state";

function displayList(): DisplayInfo[] {
  return getWorld().displays.map((d, index) => ({
    id: d.id,
    label: d.name,
    builtIn: d.builtIn ?? false,
    width: d.width,
    height: d.height,
    x: index === 0 ? 0 : 3600,
    y: 0,
    scaleFactor: 2,
    isPrimary: index === 0,
  }));
}

/** `MISSING_AFTER` in `displays.rs`. */
const MISSING_AFTER_MS = 10_000;

/** The choice that is not there, and since when. */
let missing: { id: string; since: number } | null = null;

/** How much longer a chosen display that is not there is waited for; `null` when none is. */
export function waitsForDisplay(): number | null {
  const { shellState, displays } = getWorld();
  const saved = shellState.selectedDisplayId?.trim() || null;
  if (saved === null || displays.some((d) => d.id === saved)) {
    missing = null;
    return null;
  }
  if (displays.length === 0) return null;
  if (missing?.id !== saved) missing = { id: saved, since: Date.now() };
  const left = missing.since + MISSING_AFTER_MS - Date.now();
  return left > 0 ? left : null;
}

/** What `choose_capture_display` saves beside the id; a list without identities would leave `key` out. */
export function recordOf(id: string): SavedDisplay | null {
  const shown = displayList().find((d) => d.id === id);
  if (!shown) return null;
  return { key: id, ...(shown.label && { name: shown.label }), width: shown.width, height: shown.height, legacyId: id };
}

function captureStatus(displays: readonly DisplayInfo[]): CaptureDisplayStatus {
  const { shellState, captureDisplayState } = getWorld();
  const saved = shellState.selectedDisplayId?.trim() || null;
  const chosen = displays.find((d) => d.id === saved);
  const record = shellState.captureDisplay?.legacyId === saved ? shellState.captureDisplay : undefined;
  const waits = waitsForDisplay() !== null;
  const state =
    captureDisplayState ??
    (displays.length === 0 || waits
      ? CAPTURE_DISPLAY_STATE.WAITING
      : saved === null
        ? CAPTURE_DISPLAY_STATE.MAIN
        : chosen
          ? CAPTURE_DISPLAY_STATE.CHOSEN
          : record
            ? CAPTURE_DISPLAY_STATE.MISSING
            : CAPTURE_DISPLAY_STATE.EARLIER_MISSING);
  const light = state === CAPTURE_DISPLAY_STATE.CHOSEN ? (chosen ?? displays[0]) : displays[0];
  return {
    state,
    displayId: state === CAPTURE_DISPLAY_STATE.WAITING || state === CAPTURE_DISPLAY_STATE.MISSING ? null : (light?.id ?? null),
    name: chosen?.label ?? record?.name ?? null,
    width: chosen?.width ?? record?.width ?? null,
    height: chosen?.height ?? record?.height ?? null,
  };
}

export function displaySnapshot(): DisplaySnapshot {
  const displays = displayList();
  return { revision: getWorld().displaysRevision ?? 1, displays, capture: captureStatus(displays), saveFailed: false };
}
