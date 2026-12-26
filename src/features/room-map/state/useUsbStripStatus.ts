import { useCallback } from "react";

import { portOf } from "@/features/lights/model/stripRows";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { isThere, lightViewOf } from "@/features/lights/model/lightState";
import { lightSwitch } from "@/features/lights/model/lights";
import { sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import { LIGHT_BRAND, LIGHT_STATE, type LightId, type LightRow } from "@/shared/contracts/lights";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";

import { isBound } from "@/features/strips/model/placementStrip";

import { usbStripObjectId } from "../model/objectId";

/**
 * Whether the strip is there to be lit. `unknown` ⇒ the lights have not been read yet, and nothing is
 * said rather than guessed. `unlinked` ⇒ the strip is of no light, or of one that is gone.
 */
export type UsbStripConnectionStatus = "connected" | "disconnected" | "unlinked" | "unknown";

export interface LightNow {
  status: UsbStripConnectionStatus;
  port: string | null;
  /** The saved light it is; `null` for a drawing of none. */
  id: LightId | null;
  lit: boolean;
  /** The word Lights has for it, unless it is lit; `null` where no light says anything. */
  word: TranslationKey | null;
  /** Nothing the running mode sends can light it: it is switched off or not there. */
  away: boolean;
  /** Switched off by the user: LumaSync holds no port of it, so nothing reaches it, a blink neither. */
  off: boolean;
  /** Its switch; `null` where it has none, and its page is the way on. */
  on: boolean | null;
}

/** What is said of one that cannot be lit; null where it can, or nothing is known yet. */
export function awayWordOf({ status, word, away }: LightNow): TranslationKey | null {
  if (status === "unlinked") return word ?? "roomMap:inspector.usbNoPort";
  return away ? (word ?? "roomMap:inspector.usbConnectionDisconnected") : null;
}

/** The word every other screen has for it as it is now; null while nothing is known. */
export function stripWordOf(now: LightNow): TranslationKey | null {
  return awayWordOf(now) ?? (now.status === "connected" ? (now.word ?? "lights:state.lit") : null);
}

/** Those the room draws dark whatever runs, by object id: linked to a light that cannot be lit now. One linked to none
 *  glows, since a room can be planned before its strips are there. */
export function unlitStrips(strips: readonly UsbStripPlacement[], stripStatus: UsbStripStatus["stripStatus"]): ReadonlySet<string> {
  return new Set(
    strips.flatMap((strip) => {
      const { status, away } = stripStatus(strip);
      return away && status !== "unlinked" ? [usbStripObjectId(strip.stripId)] : [];
    }),
  );
}

export interface UsbStripStatus {
  /** A drawn strip, by the light it names, else by its port; two saved on one port are the first of them. */
  stripStatus: (strip: UsbStripPlacement) => LightNow;
  /** The bridge, for the lights of its area as the editor draws them. */
  hueBridgeStatus: UsbStripConnectionStatus;
  /** The Hue area as a light. */
  hueNow: LightNow;
  /** Any light of the user's, drawn in the room or not. */
  nowOf: (id: LightId) => LightNow;
}

type Standing = Pick<LightRow, "id" | "brand" | "address" | "on" | "state" | "reason">;

const standings = (rows: readonly LightRow[] | null): Standing[] | null =>
  rows && rows.map(({ id, brand, address, on, state, reason }) => ({ id, brand, address, on, state, reason }));

function standingOf(row: Standing | undefined, port: string | null): LightNow {
  if (row === undefined) return { status: "disconnected", port, id: null, lit: false, word: null, away: true, off: false, on: null };
  const lit = row.state === LIGHT_STATE.LIT;
  const there = isThere(row);
  const view = lightViewOf(row);
  return {
    status: there ? "connected" : "disconnected",
    port,
    id: row.id,
    lit,
    word: lit ? null : view.word,
    away: !lit && row.state !== LIGHT_STATE.READY,
    off: !row.on,
    on: lightSwitch({ tone: view.tone, on: row.on }),
  };
}

/** A lamp's place whose light was forgotten. */
export const NO_LIGHT: LightNow = { status: "unlinked", port: null, id: null, lit: false, word: "roomMap:inspector.lampNoLight", away: true, off: false, on: null };

const UNKNOWN = { id: null, lit: false, word: null, away: false, off: false, on: null };

/** How each strip and the bridge read right now, for either face of the room map. */
export function useUsbStripStatus(hueReachable: boolean | undefined): UsbStripStatus {
  // The list every other screen reads, so a forget or an unplug anywhere reaches the room map.
  const lights = useLightRows(standings, sameRows);

  const stripStatus = useCallback(
    (strip: UsbStripPlacement): LightNow => {
      const { lightId, portName = null } = strip;
      if (!isBound(strip)) return { ...UNKNOWN, status: "unlinked", port: null, away: true };
      if (lights === null) return { ...UNKNOWN, status: "unknown", port: portName };
      const row = lights.find(({ id }) => id === lightId) ?? lights.find((each) => portName !== null && portOf(each) === portName);
      // Its light was forgotten, and no port says that it could come back.
      if (!row && portName === null) return { ...UNKNOWN, status: "unlinked", port: null, away: true };
      return standingOf(row, row ? portOf(row) : portName);
    },
    [lights],
  );
  const nowOf = useCallback(
    (id: LightId): LightNow => {
      const row = lights?.find((one) => one.id === id);
      return standingOf(row, row ? portOf(row) : null);
    },
    [lights],
  );
  // `undefined` means no source of truth (a legacy embed passes nothing) and
  // must show no state at all — it is not the same as `false`.
  const hueBridgeStatus: UsbStripConnectionStatus =
    hueReachable === undefined ? "unknown" : hueReachable ? "connected" : "disconnected";
  const hue = lights?.find(({ brand }) => brand === LIGHT_BRAND.HUE);

  return { stripStatus, hueBridgeStatus, hueNow: hue ? standingOf(hue, null) : { ...UNKNOWN, status: hueBridgeStatus, port: null }, nowOf };
}
