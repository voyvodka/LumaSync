import type { TranslationKey } from "@/features/i18n/catalogue";
import { LIGHT_VIEW, isLetGo, isThere, lightViewOf } from "@/features/lights/model/lightState";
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
}

export const STRIP_PAGE_VIEW = {
  connecting: { word: LIGHT_VIEW.connecting.word, tone: "busy", action: null },
  connected: { word: "device:strip.state.connected", tone: "live", action: "flash" },
  // Its switch is all there is to do: LumaSync holds no port of it to blink it through.
  off: { word: LIGHT_VIEW.off.word, tone: "idle", action: null },
  unlit: { word: "device:strip.state.unlit", tone: "warn", action: "flash" },
  firmwareMismatch: { word: "device:strip.state.firmwareMismatch", tone: "warn", action: "settings" },
  letGo: { word: LIGHT_VIEW.notConnected.word, tone: "idle", action: "connect" },
  // A static word, not a spinner: it can wait for the cable for hours, and Rust opens it when it is back.
  unplugged: { word: "device:strip.state.reconnecting", tone: "idle", action: null },
  replug: { word: "device:strip.state.replug", tone: "error", action: "retry" },
  needsUpdate: { word: LIGHT_VIEW.needsUpdate.word, tone: "warn", action: null },
} as const satisfies Record<string, StripStateView>;

/**
 * How a strip's page says its row: the word Lights has, but for what the page can say closer (a cable
 * that is out, one to plug in again) and for what it knows by itself.
 */
export function stripViewOf(row: Pick<LightRow, "brand" | "on" | "state" | "reason">, page: StripPageFacts): StripStateView {
  if (page.trying || row.state === LIGHT_STATE.OPENING) return STRIP_PAGE_VIEW.connecting;
  if (isLetGo(row)) return STRIP_PAGE_VIEW.letGo;
  if (row.state === LIGHT_STATE.OFF) return STRIP_PAGE_VIEW.off;
  if (isThere(row)) {
    if (page.firmwareMismatch) return STRIP_PAGE_VIEW.firmwareMismatch;
    return page.unlit ? STRIP_PAGE_VIEW.unlit : STRIP_PAGE_VIEW.connected;
  }
  if (row.state === LIGHT_STATE.UNPLUGGED) return STRIP_PAGE_VIEW.unplugged;
  if (row.reason === LIGHT_REASON.REPLUG) return STRIP_PAGE_VIEW.replug;
  if (row.reason === LIGHT_REASON.NEWER_VERSION) return STRIP_PAGE_VIEW.needsUpdate;
  return { word: lightViewOf(row).word, tone: "warn", action: "retry" };
}
