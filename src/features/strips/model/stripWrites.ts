import { FIRMWARE_PROFILE, type ColorCorrectionConfig, type FirmwareProfile, type WledUdpSinkConfig } from "@/shared/contracts/device";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { ShellState } from "@/shared/contracts/shell";
import { FIRST_STRIP_ID, type LedStrip, type StripHardware, type StripTransport } from "@/shared/contracts/strips";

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
 * The strip a first write creates — what the legacy derivation gives for the same keys: the id of
 * the placement on its port, else the first placement's, and the global colour correction.
 */
function firstStrip(state: ShellState, portName?: string): LedStrip {
  const placements = placementsOf(state);
  const id =
    (portName !== undefined
      ? stripIdOf(placements.find((placement) => placement.portName === portName))
      : undefined) ??
    stripIdOf(placements[0]) ??
    FIRST_STRIP_ID;
  return {
    id,
    enabled: true,
    transport: null,
    hardware: {},
    ...(state.colorCorrection != null ? { colorCorrection: state.colorCorrection } : {}),
  };
}

function editTarget(
  state: ShellState,
  edit: (strip: LedStrip) => LedStrip,
  options: { portName?: string } = {},
): { strips: LedStrip[]; index: number } {
  const strips = [...stripsOf(state)];
  let index = targetIndex(strips);
  if (index === -1) {
    strips.push(firstStrip(state, options.portName));
    index = 0;
  }
  strips[index] = edit(strips[index]!);
  return { strips, index };
}

function patchHardware(strip: LedStrip, patch: Partial<StripHardware>): LedStrip {
  const hardware: StripHardware = { ...strip.hardware };
  for (const [key, value] of Object.entries(patch) as [keyof StripHardware, unknown][]) {
    if (value === undefined) delete hardware[key];
    else (hardware as Record<string, unknown>)[key] = value;
  }
  return { ...strip, hardware };
}

/** Sets the given hardware fields on strip `stripId`; `undefined` clears one. `null` when no strip
 *  has that id, as a rename. */
export function withHardwareOf(state: ShellState, stripId: string, patch: Partial<StripHardware>): StripsPatch | null {
  const strips = [...stripsOf(state)];
  const index = strips.findIndex((strip) => strip.id === stripId);
  if (index === -1) return null;
  strips[index] = patchHardware(strips[index]!, patch);
  return { ledStrips: strips };
}

export function withStripLayout(state: ShellState, layout: LedCalibrationConfig): StripsPatch {
  const { strips } = editTarget(state, (strip) => ({ ...strip, layout }));
  return { ledStrips: strips };
}

/** The same, on strip `stripId`; `null` when no strip has that id, so a strip forgotten meanwhile
 *  is not replaced by writing its layout onto another. */
export function withLayoutOf(state: ShellState, stripId: string, layout: LedCalibrationConfig): StripsPatch | null {
  const strips = [...stripsOf(state)];
  const index = strips.findIndex((strip) => strip.id === stripId);
  if (index === -1) return null;
  strips[index] = { ...strips[index]!, layout };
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

/**
 * The target strip is now driven through `transport`. One local sink is bound at a time, so any
 * other strip holding the other kind is dropped — its boot path would connect it beside this one — as saving
 * one key used to delete the other.
 */
function withTransport(state: ShellState, transport: StripTransport, portName?: string): StripsPatch {
  const { strips, index } = editTarget(state, (strip) => ({ ...strip, transport }), { portName });
  return {
    ledStrips: strips.filter(
      (strip, at) => at === index || strip.transport === null || strip.transport.kind === transport.kind,
    ),
  };
}

/**
 * Whether a serial controller connected now is this strip's first, so its firmware is still open. A
 * strip that has a port and no profile runs as LumaSync v1 and may be lit by it: it is never switched.
 */
export function awaitsSerialFirmware(state: ShellState): boolean {
  const strips = stripsOf(state);
  const target = strips[targetIndex(strips)];
  return target === undefined || (target.transport?.kind !== "serial" && target.hardware.firmwareProfile == null);
}

/** `firmware` is what the controller is taken to run; a strip that is set up keeps its own. */
export function withSerialTransport(state: ShellState, portName: string, firmware?: FirmwareProfile): StripsPatch {
  const patch = withTransport(state, { kind: "serial", portName }, portName);
  // LumaSync v1 is what an absent profile means, and stays unsaved.
  if (firmware === undefined || firmware === FIRMWARE_PROFILE.LUMASYNC_V1 || !awaitsSerialFirmware(state)) return patch;
  const strips = patch.ledStrips!;
  const index = targetIndex(strips);
  return { ledStrips: strips.map((strip, at) => (at === index ? patchHardware(strip, { firmwareProfile: firmware }) : strip)) };
}

/**
 * A strip that leaves its port with no profile ran as LumaSync v1. Only the port said so, so it is
 * written down here: a silent controller added later must not pass for the strip's first.
 */
export function withWledTransport(state: ShellState, sink: WledUdpSinkConfig): StripsPatch {
  const strips = stripsOf(state);
  const before = strips[targetIndex(strips)];
  const patch = withTransport(state, { kind: "wled", sink });
  if (before?.transport?.kind !== "serial" || before.hardware.firmwareProfile != null) return patch;
  return {
    ledStrips: patch.ledStrips!.map((strip) =>
      strip.id === before.id ? patchHardware(strip, { firmwareProfile: FIRMWARE_PROFILE.LUMASYNC_V1 }) : strip,
    ),
  };
}

/**
 * The WLED device at `ip` dropped from the strips, as `forget_wled_in` does in Rust: the primary
 * strip keeps its layout and hardware with no transport, and goes once it describes nothing; any
 * other strip on that device goes.
 */
export function withoutWledDevice(state: ShellState, ip: string): StripsPatch | null {
  const strips = stripsOf(state);
  const primary = strips.findIndex((strip) => strip.enabled);
  const onDevice = (strip: LedStrip) =>
    strip.transport?.kind === "wled" && typeof strip.transport.sink.ip === "string" && strip.transport.sink.ip.trim() === ip.trim();
  if (!strips.some(onDevice)) return null;
  const next: LedStrip[] = [];
  strips.forEach((strip, at) => {
    if (!onDevice(strip)) return next.push(strip);
    if (at !== primary) return;
    const kept = { ...strip, transport: null };
    if (kept.layout !== undefined || Object.values(kept.hardware).some((value) => value != null)) next.push(kept);
  });
  return { ledStrips: next };
}

/** Longest name a strip keeps, in characters as the user sees them. */
export const STRIP_NAME_MAX = 40;

/**
 * The strip `stripId` renamed; a blank name clears it, back to the name of its device. `null` when
 * no strip has that id — a rename never lands on another strip or creates one.
 */
export function withStripName(state: ShellState, stripId: string, name: string): StripsPatch | null {
  const strips = [...stripsOf(state)];
  const index = strips.findIndex((strip) => strip.id === stripId);
  if (index === -1) return null;
  // By code point, so an emoji at the cut is not split in half.
  const trimmed = Array.from(name.trim()).slice(0, STRIP_NAME_MAX).join("").trim();
  const { name: _previous, ...rest } = strips[index]!;
  strips[index] = trimmed === "" ? rest : { ...rest, name: trimmed };
  return { ledStrips: strips };
}

/**
 * Strip `stripId` forgotten: its layout, hardware and name go with it, and nothing reconnects it at
 * launch. `null` when no strip has that id. The room map's drawing is left alone.
 */
export function withoutStrip(state: ShellState, stripId: string): StripsPatch | null {
  const strips = stripsOf(state);
  if (!strips.some((strip) => strip.id === stripId)) return null;
  const rest = strips.filter((strip) => strip.id !== stripId);
  // Readers here and in Rust take the first enabled strip as the primary; with none enabled the
  // next write with no strip named would land on whichever came first.
  if (rest.length > 0 && !rest.some((strip) => strip.enabled)) rest[0] = { ...rest[0]!, enabled: true };
  return { ledStrips: rest };
}
