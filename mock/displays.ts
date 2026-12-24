/**
 * The displays and the one the lights follow, as `commands/displays.rs` answers them: one snapshot
 * for the command, the event and everything that needs to know where the capture is.
 */

import {
  CAPTURE_DISPLAY_STATE,
  type CaptureDisplayStatus,
  type DisplayInfo,
  type DisplaySnapshot,
} from "../src/shared/contracts/display";
import { getWorld } from "./state";

function displayList(): DisplayInfo[] {
  return getWorld().displays.map((d, index) => ({
    id: d.id,
    label: d.name,
    builtIn: false,
    width: d.width,
    height: d.height,
    x: index === 0 ? 0 : 3600,
    y: 0,
    scaleFactor: 2,
    isPrimary: index === 0,
  }));
}

function captureStatus(displays: readonly DisplayInfo[]): CaptureDisplayStatus {
  const { shellState, captureDisplayState } = getWorld();
  const saved = shellState.selectedDisplayId?.trim() || null;
  const chosen = displays.find((d) => d.id === saved);
  const state =
    captureDisplayState ??
    (displays.length === 0
      ? CAPTURE_DISPLAY_STATE.WAITING
      : saved === null
        ? CAPTURE_DISPLAY_STATE.MAIN
        : chosen
          ? CAPTURE_DISPLAY_STATE.CHOSEN
          : CAPTURE_DISPLAY_STATE.EARLIER_MISSING);
  return {
    state,
    displayId: state === CAPTURE_DISPLAY_STATE.WAITING ? null : ((chosen ?? displays[0])?.id ?? null),
    name: chosen?.label ?? null,
    width: chosen?.width ?? null,
    height: chosen?.height ?? null,
  };
}

export function displaySnapshot(): DisplaySnapshot {
  const displays = displayList();
  return { revision: getWorld().displaysRevision ?? 1, displays, capture: captureStatus(displays), saveFailed: false };
}
