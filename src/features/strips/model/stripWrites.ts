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

export function withStripLayout(state: ShellState, layout: LedCalibrationConfig): StripsPatch {
  const { strips } = editTarget(state, (strip) => ({ ...strip, layout }));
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

/** A file edited by hand can hold a device with no address. */
function isOnWled({ transport }: LedStrip, ip: string): boolean {
  return transport?.kind === "wled" && typeof transport.sink.ip === "string" && transport.sink.ip.trim() === ip.trim();
}

function isOn(strip: LedStrip, device: StripTransport): boolean {
  if (device.kind === "wled") return isOnWled(strip, device.sink.ip);
  return strip.transport?.kind === "serial" && strip.transport.portName === device.portName;
}

/**
 * `strips[at]` turned on, on the device it is saved with. One strip is lit at a time, so the others are
 * switched off for it, and stay as they are otherwise. One that is on already takes nobody's place, but for
 * a WLED device: one of those is bound at a time, and a launch takes the first that is on.
 */
function withOwnStripOn(strips: readonly LedStrip[], at: number, transport: StripTransport): LedStrip[] {
  const wasOn = strips[at]!.enabled;
  return strips.map((strip, other) => {
    if (other === at) return { ...strip, transport, enabled: true };
    const stays = wasOn && !(transport.kind === "wled" && strip.transport?.kind === "wled");
    return stays || !strip.enabled ? strip : { ...strip, enabled: false };
  });
}

/**
 * A strip saved on this device already is the one that is driven. Else the target strip is now driven
 * through `transport`. One local sink is bound at a time, so any
 * other strip holding the other kind is dropped — its boot path would connect it beside this one — as saving
 * one key used to delete the other.
 */
function withTransport(state: ShellState, transport: StripTransport, portName?: string): StripsPatch {
  const own = stripsOf(state).findIndex((strip) => isOn(strip, transport));
  if (own !== -1) return { ledStrips: withOwnStripOn(stripsOf(state), own, transport) };
  const { strips, index } = editTarget(state, (strip) => ({ ...strip, transport }), { portName });
  return {
    ledStrips: strips.filter(
      (strip, at) => at === index || strip.transport === null || strip.transport.kind === transport.kind,
    ),
  };
}

/**
 * Whether the serial controller on `portName` is its strip's first, so its firmware is still open. A
 * strip that has a port and no profile runs as LumaSync v1 and may be lit by it: it is never switched.
 */
export function awaitsSerialFirmware(state: ShellState, portName: string): boolean {
  const strips = stripsOf(state);
  if (strips.some((strip) => isOn(strip, { kind: "serial", portName }))) return false;
  const target = strips[targetIndex(strips)];
  return target === undefined || (target.transport?.kind !== "serial" && target.hardware.firmwareProfile == null);
}

/** `firmware` is what the controller is taken to run; a strip that is set up keeps its own. */
export function withSerialTransport(state: ShellState, portName: string, firmware?: FirmwareProfile): StripsPatch {
  const patch = withTransport(state, { kind: "serial", portName }, portName);
  // LumaSync v1 is what an absent profile means, and stays unsaved.
  if (firmware === undefined || firmware === FIRMWARE_PROFILE.LUMASYNC_V1 || !awaitsSerialFirmware(state, portName)) return patch;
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
  if (strips.some((strip) => isOn(strip, { kind: "wled", sink }))) return patch;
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
  const onDevice = (strip: LedStrip) => isOnWled(strip, ip);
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

/** The strips on the WLED device at `ip` that are switched off, each with its place in the list. */
export function offStripsOnWled(state: ShellState, ip: string): { strip: LedStrip; at: number }[] {
  return stripsOf(state).flatMap((strip, at) =>
    !strip.enabled && isOnWled(strip, ip) ? [{ strip, at }] : [],
  );
}

/** The state with those strips in their places again, where they are gone. */
export function withStripsBack(state: ShellState, kept: readonly { strip: LedStrip; at: number }[]): StripsPatch | null {
  const strips = [...stripsOf(state)];
  const gone = kept.filter(({ strip }) => strips.every(({ id }) => id !== strip.id));
  for (const { strip, at } of gone) strips.splice(at, 0, strip);
  return gone.length === 0 ? null : { ledStrips: strips };
}
