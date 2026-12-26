import {
  DEFAULT_SERIAL_BAUD,
  FIRMWARE_PROFILE,
  LED_WHITE_TONE,
  SERIAL_BAUD_RATES,
  type LedWhiteTone,
  type SerialBaud,
  type WledUdpSinkConfig,
} from "@/shared/contracts/device";
import type { ShellState } from "@/shared/contracts/shell";
import type { LedStrip, StripHardware } from "@/shared/contracts/strips";

import { legacyStripsOf } from "./legacyStrips";
import { readStoredStrips } from "./storedStrips";

/** What a strip read needs from a loaded state. */
export type StripSource = Pick<ShellState, "ledStrips" | "colorCorrection" | "roomMap">;

/** `ledStrips` when the state holds it; a file not yet migrated is read through its legacy keys. */
export function stripsOf(state: StripSource): LedStrip[] {
  return state.ledStrips != null ? readStoredStrips(state.ledStrips) : legacyStripsOf(state);
}

/** The strip a setting with no strip named applies to: the first one enabled, else the first, as `primary_strip`
 *  picks it in Rust. One whose device a later build added is none: this build cannot light it. */
export function primaryStripOf(state: StripSource): LedStrip | undefined {
  const strips = stripsOf(state).filter(({ transport }) => transport === null || transport.kind === "serial" || transport.kind === "wled");
  return strips.find((strip) => strip.enabled) ?? strips[0];
}

/** The saved WLED device at `ip`, or the first one without it, whether or not its strip is on. */
export function savedWledSink(state: StripSource, ip?: string): WledUdpSinkConfig | undefined {
  for (const { transport } of stripsOf(state)) {
    if (transport?.kind === "wled" && (ip === undefined || transport.sink.ip === ip)) return transport.sink;
  }
  return undefined;
}

/**
 * The speed a strip is sent at, as `effective_serial_baud` decides it in Rust: the saved one with the
 * Adalight profile, the default with any other. A speed stays saved under LumaSync v1, whose firmware
 * listens at the default alone, so the saved field says nothing by itself.
 */
export function serialBaudOf(hardware: StripHardware): SerialBaud {
  if (hardware.firmwareProfile !== FIRMWARE_PROFILE.ADALIGHT) return DEFAULT_SERIAL_BAUD;
  return SERIAL_BAUD_RATES.find((rate) => rate === hardware.serialBaud) ?? DEFAULT_SERIAL_BAUD;
}

/** What a health check is made with: it speaks for this firmware and this speed, and for no other. */
export function checkSetupOf(hardware: StripHardware): string {
  return `${hardware.firmwareProfile ?? FIRMWARE_PROFILE.LUMASYNC_V1} ${serialBaudOf(hardware)}`;
}

/** The colour of the strip's white LEDs; one this build does not know reads as neutral. */
export function whiteToneOf(hardware: StripHardware): LedWhiteTone {
  return Object.values(LED_WHITE_TONE).find((tone) => tone === hardware.whiteTone) ?? LED_WHITE_TONE.NEUTRAL;
}
