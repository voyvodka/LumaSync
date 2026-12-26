import { normalizeLedCalibrationConfig } from "@/features/calibration/model/contracts";
import { LED_CALIBRATION_MAX_TOTAL_LEDS, type LedCalibrationConfig } from "@/shared/contracts/calibration";
import { resolveStripDensity, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { litLeds, type SecondLap, secondLap, type Zigzag, zigzagOf } from "./stripLaps";
import { readTape, saidLeds } from "./stripTape";

/** What the room draws of a saved strip: which port it is on, how its LEDs run, and how long it is. */
export type SavedStrip = Pick<LedStrip, "id" | "transport" | "layout" | "tape">;

export const stripOnPort = <T extends Pick<SavedStrip, "transport">>(strips: readonly T[], portName: string | null | undefined): T | undefined =>
  portName ? strips.find(({ transport }) => transport?.kind === "serial" && transport.portName === portName) : undefined;

type Binding = Pick<UsbStripPlacement, "lightId" | "portName">;

/** The saved strip a placement on the room map draws: the one it names, or where it names none that is there, the one
 *  on its port. Before the strips are read there is none, and nobody may take that for a word on it. */
export function placementStrip<T extends Pick<SavedStrip, "id" | "transport">>(placement: Binding, strips: readonly T[]): T | undefined {
  const { lightId, portName } = placement;
  return (lightId ? strips.find(({ id }) => id === lightId) : undefined) ?? stripOnPort(strips, portName);
}

/** The placements that draw this strip: one, or its pieces. */
export const placementsOf = <P extends Binding>(strip: Pick<SavedStrip, "id">, placements: readonly P[], strips: readonly SavedStrip[]): P[] =>
  placements.filter((placement) => placementStrip(placement, strips)?.id === strip.id);

/** It is of a strip, whether that is there or not. Else it is only drawn. */
export const isBound = ({ lightId, portName }: Binding): boolean => Boolean(lightId || portName);

/** Both are of one strip, as far as they say so themselves. */
export const areBoundAlike = (a: Binding, b: Binding): boolean =>
  a.lightId && b.lightId ? a.lightId === b.lightId : Boolean(a.portName) && a.portName === b.portName;

/** Only drawn, of no strip. */
export function unbound<T extends Binding>(placement: T): Omit<T, "lightId" | "portName"> {
  const { lightId: _light, portName: _port, ...drawn } = placement;
  return drawn;
}

/** `placement` as the strip that `of` is of. */
export const boundAs = <T extends UsbStripPlacement>(placement: T, { lightId, portName }: Binding): T =>
  ({ ...unbound(placement), ...(lightId && { lightId }), ...(portName && { portName }) }) as T;

/** What a saved strip says of a placement that is all of it. */
export interface PlacedTape {
  layout: LedCalibrationConfig;
  /** All that are said to be on it. */
  leds: number;
  /** What of them goes round the screen again. */
  second: SecondLap | null;
  /** How they lie to and fro behind it. */
  zigzag: Zigzag | null;
  /** Of those, what is lit nowhere. */
  spare: number;
  ledsPerMeter: number | undefined;
}

/** Whether the placement is the whole of a saved strip: two of one strip share it, and which part is where nobody
 *  has said. */
export function isWholeStrip(placement: UsbStripPlacement, placements: readonly UsbStripPlacement[], strips: readonly SavedStrip[]): boolean {
  const own = placementStrip(placement, strips);
  return own !== undefined && placementsOf(own, placements, strips).every(({ stripId }) => stripId === placement.stripId);
}

/** That strip's layout and tape, once LED Setup has said how its LEDs run. The placement's own count is a copy of
 *  it for older builds; its density counts while the strip has none. */
export function placementTape(placement: UsbStripPlacement, placements: readonly UsbStripPlacement[], strips: readonly SavedStrip[]): PlacedTape | undefined {
  if (!isWholeStrip(placement, placements, strips)) return undefined;
  const saved = placementStrip(placement, strips);
  const layout = normalizeLedCalibrationConfig(saved?.layout);
  if (!layout) return undefined;
  const { top, right, bottom, left } = layout.counts;
  const lit = top + right + bottom + left;
  if (lit <= 0 || lit > LED_CALIBRATION_MAX_TOTAL_LEDS) return undefined;
  const tape = readTape(saved?.tape);
  const leds = saidLeds(lit, tape);
  return { layout, leds, second: secondLap(layout, tape), zigzag: zigzagOf(layout, tape), spare: leds - litLeds(layout, tape), ledsPerMeter: tape.ledsPerMeter ?? resolveStripDensity(placement) };
}
