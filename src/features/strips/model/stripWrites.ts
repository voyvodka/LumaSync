import type { ColorCorrectionConfig } from "@/shared/contracts/device";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { ShellState } from "@/shared/contracts/shell";
import { FIRST_STRIP_ID, type LedStrip, type StripTape } from "@/shared/contracts/strips";

import { placementsOf, stripIdOf } from "./legacyStrips";
import { stripsOf } from "./stripSelectors";

// Each helper maps the stored state to the partial a `shellStore.update` writes, so a strips edit
// is a revision-guarded read-modify-write. Strips keep every field they were read with.

type StripsPatch = Pick<ShellState, "ledStrips">;

/** The strip a write with no strip named lands on: the first enabled one, else the first. Readers
 *  take only an enabled one, so a hand-edited list with none enabled is written but not driven. */
function targetIndex(strips: readonly LedStrip[]): number {
  const enabled = strips.findIndex((strip) => strip.enabled);
  return enabled !== -1 ? enabled : strips.length > 0 ? 0 : -1;
}

/**
 * The strip a first layout creates — what the legacy derivation gives for the same keys: the id of
 * the first placement, and the global colour correction.
 */
function firstStrip(state: ShellState): LedStrip {
  return {
    id: stripIdOf(placementsOf(state)[0]) ?? FIRST_STRIP_ID,
    enabled: true,
    transport: null,
    hardware: {},
    ...(state.colorCorrection != null ? { colorCorrection: state.colorCorrection } : {}),
  };
}

/** A layout with no strip named, and what is said of the strip itself: the first one's, which makes the strip when there is none. */
export function withStripLayout(state: ShellState, layout: LedCalibrationConfig, tape: StripTape = {}): StripsPatch {
  const strips = [...stripsOf(state)];
  if (strips.length === 0) strips.push(firstStrip(state));
  const index = targetIndex(strips);
  const strip = strips[index]!;
  // What a later build keeps in it is not this page's to drop.
  const said = strip.tape !== undefined || Object.keys(tape).length > 0;
  strips[index] = { ...strip, layout, ...(said && { tape: { ...strip.tape, leds: tape.leds, ledsPerMeter: tape.ledsPerMeter, laps: tape.laps, rows: tape.rows } }) };
  return { ledStrips: strips };
}

/**
 * One correction plan still drives the strip and Hue alike, so the global key is written; the
 * target strip gets the same copy. Never creates a strip: a Hue-only install has none.
 */
export function withColorCorrection(
  state: ShellState,
  colorCorrection: ColorCorrectionConfig,
): Pick<ShellState, "colorCorrection" | "ledStrips"> {
  const strips = [...stripsOf(state)];
  const index = targetIndex(strips);
  if (index === -1) return { colorCorrection };
  strips[index] = { ...strips[index]!, colorCorrection };
  return { colorCorrection, ledStrips: strips };
}
