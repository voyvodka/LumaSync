import type { TranslationKey } from "@/features/i18n/catalogue";
import { LIGHT_STATE_VIEW } from "@/features/lights/model/lightState";
import {
  DEVICE_ERROR_CODES,
  SERIAL_CONNECT_STATUS,
  type SerialOutputStatus,
} from "@/shared/contracts/device";

/** Where a strip stands, in one word. A closed set: a new state fails to compile until it says how it reads. */
export type StripState =
  | "connecting"
  | "connected"
  | "unlit"
  | "reconnecting"
  | "disconnected"
  | "unreachable"
  | "busy"
  | "replug"
  | "firmwareMismatch";

/** The dot beside the word. */
export type StripTone = "live" | "idle" | "busy" | "warn" | "error";

/** The one action the state asks for, at rest; `null` when there is nothing to do. */
export type StripAction = "connect" | "retry" | "flash" | "settings" | null;

export interface StripStateView {
  word: TranslationKey;
  tone: StripTone;
  action: StripAction;
}

/** A state Lights knows too has the word it has there (`LIGHT_STATE_VIEW`). */
export const STRIP_STATE_VIEW = {
  connecting: { word: LIGHT_STATE_VIEW.connecting.word, tone: "busy", action: null },
  connected: { word: "device:strip.state.connected", tone: "live", action: "flash" },
  unlit: { word: "device:strip.state.unlit", tone: "warn", action: "retry" },
  // A static word, not a spinner: it can wait for the cable for hours, and the shell reconnects it.
  reconnecting: { word: "device:strip.state.reconnecting", tone: "idle", action: null },
  disconnected: { word: LIGHT_STATE_VIEW.notConnected.word, tone: "idle", action: "connect" },
  unreachable: { word: LIGHT_STATE_VIEW.unreachable.word, tone: "warn", action: "retry" },
  busy: { word: LIGHT_STATE_VIEW.openFailed.word, tone: "warn", action: "retry" },
  replug: { word: "device:strip.state.replug", tone: "error", action: "retry" },
  firmwareMismatch: { word: "device:strip.state.firmwareMismatch", tone: "warn", action: "settings" },
} as const satisfies Record<StripState, StripStateView>;

/** A port that is there and would not open: another app has it, or it has to be plugged in again. */
export function serialRefusal(entry: SerialOutputStatus | null): "busy" | "replug" | null {
  if (entry === null || entry.connected) return null;
  switch (entry.status.code) {
    case SERIAL_CONNECT_STATUS.REPLUG_REQUIRED:
      return "replug";
    case SERIAL_CONNECT_STATUS.IO_ERROR:
    case SERIAL_CONNECT_STATUS.PERMISSION_DENIED:
      return "busy";
    default:
      return null;
  }
}

export interface SerialStripFacts {
  /** A connect of this strip's port is running. */
  connecting: boolean;
  /** The registry's entry for the strip's port; `null` when Rust has none. */
  entry: SerialOutputStatus | null;
  /** The user said the strip did not light when it was flashed, and nothing has lit it since. */
  unlit: boolean;
  /** The firmware answered with a profile other than the one chosen. */
  firmwareMismatch: boolean;
}

/**
 * The state of a serial strip. A strip whose port went away is waiting to come back: the shell
 * reconnects it when the port reappears. A port another app holds reads as busy; one the OS refuses
 * until the cable is re-plugged says so.
 */
export function serialStripState(facts: SerialStripFacts): StripState {
  if (facts.connecting) return "connecting";
  const entry = facts.entry;
  if (entry?.connected) {
    if (facts.firmwareMismatch) return "firmwareMismatch";
    return facts.unlit ? "unlit" : "connected";
  }
  if (entry?.status.code === DEVICE_ERROR_CODES.PORT_NOT_FOUND) return "reconnecting";
  return serialRefusal(entry) ?? "disconnected";
}

/** The state of a WLED strip: it answers or it does not; there is no cable to wait for. */
export function wledStripState(facts: { connecting: boolean; bound: boolean; silent: boolean; unlit: boolean }): StripState {
  if (facts.connecting) return "connecting";
  if (facts.silent) return "unreachable";
  if (!facts.bound) return "disconnected";
  return facts.unlit ? "unlit" : "connected";
}
