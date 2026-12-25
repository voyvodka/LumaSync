import type { TranslationKey } from "@/features/i18n/catalogue";
import { LIGHT_VIEW, isLetGo, isSwitchedOff, isThere, lightViewOf } from "@/features/lights/model/lightState";
import { LIGHT_REASON, LIGHT_STATE, type LightRow } from "@/shared/contracts/lights";

/** The dot beside the word. */
export type StripTone = "live" | "idle" | "busy" | "warn" | "error";

/** The one action the state asks for, at rest; `null` when there is nothing to do. */
export type StripAction = "connect" | "retry" | "flash" | "settings" | null;

export interface StripStateView {
  word: TranslationKey;
  tone: StripTone;
  action: StripAction;
}

/** What only the strip's page knows of it. */
export interface StripPageFacts {
  /** A try the user asked for has just begun. */
  trying: boolean;
  /** The user said the strip did not light when it was flashed, and nothing has lit it since. */
  unlit: boolean;
  /** The firmware answered with a profile other than the one chosen. */
  firmwareMismatch: boolean;
  /** Why a strip that is switched off waits for a connect, which its row does not say; `null` for one that is
   *  off by the outputs alone and can be reached. */
  out: StripOut | null;
}

/** `away`: nobody tried, or it was let go of. `refused`: a try failed. `unplugged`: its cable is out. */
export type StripOut = "away" | "refused" | "unplugged";

export const STRIP_PAGE_VIEW = {
  connecting: { word: LIGHT_VIEW.connecting.word, tone: "busy", action: null },
  connected: { word: "device:strip.state.connected", tone: "live", action: "flash" },
  off: { word: LIGHT_VIEW.off.word, tone: "idle", action: "flash" },
  offAway: { word: LIGHT_VIEW.off.word, tone: "idle", action: "connect" },
  offRefused: { word: LIGHT_VIEW.off.word, tone: "idle", action: "retry" },
  // Rust says so when the cable is back, and opens it then or leaves it to Connect.
  offUnplugged: { word: LIGHT_VIEW.off.word, tone: "idle", action: null },
  unlit: { word: "device:strip.state.unlit", tone: "warn", action: "flash" },
  firmwareMismatch: { word: "device:strip.state.firmwareMismatch", tone: "warn", action: "settings" },
  letGo: { word: LIGHT_VIEW.notConnected.word, tone: "idle", action: "connect" },
  // A static word, not a spinner: it can wait for the cable for hours, and Rust opens it when it is back.
  unplugged: { word: "device:strip.state.reconnecting", tone: "idle", action: null },
  replug: { word: "device:strip.state.replug", tone: "error", action: "retry" },
  needsUpdate: { word: LIGHT_VIEW.needsUpdate.word, tone: "warn", action: null },
} as const satisfies Record<string, StripStateView>;

const OUT_VIEW = {
  away: STRIP_PAGE_VIEW.offAway,
  refused: STRIP_PAGE_VIEW.offRefused,
  unplugged: STRIP_PAGE_VIEW.offUnplugged,
} as const satisfies Record<StripOut, StripStateView>;

/**
 * How a strip's page says its row: the word Lights has, but for what the page can say closer (a cable
 * that is out, one to plug in again) and for what it knows by itself.
 */
export function stripViewOf(row: Pick<LightRow, "brand" | "on" | "state" | "reason">, page: StripPageFacts): StripStateView {
  if (page.trying || row.state === LIGHT_STATE.OPENING) return STRIP_PAGE_VIEW.connecting;
  if (isLetGo(row)) return STRIP_PAGE_VIEW.letGo;
  if (page.out !== null && isSwitchedOff(row)) return OUT_VIEW[page.out];
  if (isThere(row) || row.state === LIGHT_STATE.OFF) {
    if (page.firmwareMismatch) return STRIP_PAGE_VIEW.firmwareMismatch;
    if (page.unlit) return STRIP_PAGE_VIEW.unlit;
    return row.state === LIGHT_STATE.OFF ? STRIP_PAGE_VIEW.off : STRIP_PAGE_VIEW.connected;
  }
  if (row.state === LIGHT_STATE.UNPLUGGED) return STRIP_PAGE_VIEW.unplugged;
  if (row.reason === LIGHT_REASON.REPLUG) return STRIP_PAGE_VIEW.replug;
  if (row.reason === LIGHT_REASON.NEWER_VERSION) return STRIP_PAGE_VIEW.needsUpdate;
  return { word: lightViewOf(row).word, tone: "warn", action: "retry" };
}
