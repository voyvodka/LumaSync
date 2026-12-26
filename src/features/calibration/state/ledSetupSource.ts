import { lightsStore } from "@/features/lights/state/lightsStore";
import { savedStripsOf } from "@/features/lights/model/stripRows";
import { shellStore } from "@/features/persistence/shellStore";
import { reportShellStateWrite } from "@/features/persistence/writeHealth";
import { placementsOf } from "@/features/strips/model/placementStrip";
import type { LedChipType } from "@/shared/contracts/device";
import type { CaptureDisplayStatus, DisplayInfo, DisplaySnapshot } from "@/shared/contracts/display";
import type { LightId, LightRow } from "@/shared/contracts/lights";
import { resolveScreenAspect, resolveStripDensity, screenHeightPerWidth, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ScreenSize } from "../model/stripLength";
import { getDisplays } from "../calibrationApi";

/** What LED Setup reads before it can draw anything true: the displays, the one the light comes from, the lights, and the open room. */
export interface LedSetupSource {
  displays: DisplayInfo[];
  capture: CaptureDisplayStatus;
  lights: readonly LightRow[];
  /** `null` where there is none, or it could not be read: the page then says no size. */
  room: RoomMapConfig | null;
}

/** What LED Setup needs of the strip it edits: its chip, the LED count a WLED device reported, and what the room says of it. */
export interface EditedStripFacts {
  chipType: LedChipType | null;
  /** What the device says, unchecked; WLED alone says so. */
  reportedLeds: number | null;
  /** LEDs per metre typed in the room before the strip had its own. */
  placedDensity: number | undefined;
}

/** What the strip's place in the room says of its density. Two places of one strip are two pieces, and neither is it. */
function placedDensity({ room, lights }: LedSetupSource, strip: LightRow | undefined): number | undefined {
  const places = strip ? placementsOf(strip, room?.usbStrips ?? [], savedStripsOf(lights)) : [];
  return places.length === 1 ? resolveStripDensity(places[0]!) : undefined;
}

/** The screen the lights of the open room follow. */
export function roomScreen({ room }: LedSetupSource): ScreenSize | null {
  const tv = room?.tvAnchor;
  return tv ? { width: tv.width, height: tv.width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect)) } : null;
}

/** Of strip `stripId`; with none, nothing is saved yet and nothing is known. */
export function editedStripFacts(source: LedSetupSource, stripId?: LightId): EditedStripFacts {
  const strip = source.lights.find(({ id }) => id === stripId);
  return { chipType: strip?.hardware.chipType ?? null, reportedLeds: strip?.deviceZones ?? null, placedDensity: placedDensity(source, strip) };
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

/** The page works without it, so a room that cannot be read holds nothing up. */
async function readRoom(): Promise<RoomMapConfig | null> {
  try {
    return (await shellStore.load()).roomMap ?? null;
  } catch (error) {
    console.warn("[LumaSync] LED Setup could not read the room map:", error);
    return null;
  }
}

export function readLedSetupSource(): Promise<LedSetupSource> {
  reading ??= Promise.all([getDisplays(), lightsStore.refresh(), readRoom()])
    .then(([answer, snapshot, room]) => {
      const { displays, capture } = noteDisplays(answer);
      last = { displays, capture, lights: snapshot?.lights ?? [], room };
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
