import { lightsStore } from "@/features/lights/state/lightsStore";
import { reportShellStateWrite } from "@/features/persistence/writeHealth";
import type { LedChipType } from "@/shared/contracts/device";
import type { CaptureDisplayStatus, DisplayInfo, DisplaySnapshot } from "@/shared/contracts/display";
import type { LightId, LightRow } from "@/shared/contracts/lights";
import { getDisplays } from "../calibrationApi";

/** What LED Setup reads before it can draw anything true: the displays, the one the light comes from, and the lights. */
export interface LedSetupSource {
  displays: DisplayInfo[];
  capture: CaptureDisplayStatus;
  lights: readonly LightRow[];
}

/** What LED Setup needs of the strip it edits: its chip, and the LED count a WLED device reported. */
export interface EditedStripFacts {
  chipType: LedChipType | null;
  /** What the device says, unchecked; WLED alone says so. */
  reportedLeds: number | null;
}

/** Of strip `stripId`; with none, nothing is saved yet and nothing is known. */
export function editedStripFacts(source: LedSetupSource, stripId?: LightId): EditedStripFacts {
  const strip = source.lights.find(({ id }) => id === stripId);
  return { chipType: strip?.hardware.chipType ?? null, reportedLeds: strip?.deviceZones ?? null };
}

let last: LedSetupSource | null = null;
let newest: DisplaySnapshot | null = null;
let reading: Promise<LedSetupSource> | null = null;

/**
 * The last answer this session, so a return to LED Setup opens on it at once instead of on an empty
 * display list that fills in: "no displays", a 16:9 monitor reshaping to the real one, Test turning
 * on. Each visit still reads again, and a real change (a display plugged in) then applies.
 */
export function peekLedSetupSource(): LedSetupSource | null {
  return last;
}

/**
 * Takes a display snapshot, whether a command answered it or Rust announced it, unless a newer one
 * is held: events and answers can arrive out of order.
 */
export function noteDisplays(snapshot: DisplaySnapshot): DisplaySnapshot {
  if (newest === null || snapshot.revision >= newest.revision) {
    newest = snapshot;
    // Rust writes this one, so the window's own write queue never hears that it failed.
    if (snapshot.saveFailed) reportShellStateWrite(false);
  }
  if (last !== null) last = { ...last, displays: newest.displays, capture: newest.capture };
  return newest;
}

export function readLedSetupSource(): Promise<LedSetupSource> {
  reading ??= Promise.all([getDisplays(), lightsStore.refresh()])
    .then(([answer, snapshot]) => {
      const { displays, capture } = noteDisplays(answer);
      last = { displays, capture, lights: snapshot?.lights ?? [] };
      return last;
    })
    .finally(() => {
      reading = null;
    });
  return reading;
}

/** Test-only: forget an earlier case's answer. */
export function __resetLedSetupSourceForTests(): void {
  last = null;
  newest = null;
  reading = null;
}
