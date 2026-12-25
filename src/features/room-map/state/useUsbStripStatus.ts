import { useCallback } from "react";

import { portOf } from "@/features/lights/model/stripRows";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { isThere, lightViewOf } from "@/features/lights/model/lightState";
import { sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import { LIGHT_BRAND, LIGHT_STATE, type LightId, type LightRow } from "@/shared/contracts/lights";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";

/**
 * Whether the strip is there to be lit. `unknown` ⇒ the lights have not been read yet, and nothing is
 * said rather than guessed. `unlinked` ⇒ the strip names no port.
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
  /** A blink may reach it: one that is switched off is held all the same. */
  blinks: boolean;
}

/** What is said of one that is not there to be lit; null where it is, or nothing is known yet. */
export function awayWordOf({ status, word }: LightNow): TranslationKey | null {
  if (status === "unlinked") return "roomMap:inspector.usbNoPort";
  return status === "disconnected" ? (word ?? "roomMap:inspector.usbConnectionDisconnected") : null;
}

export interface UsbStripStatus {
  /** A drawn strip, by the port it is on; two saved on one port are the first of them. */
  stripStatus: (strip: UsbStripPlacement) => LightNow;
  /** The bridge, for the lights of its area as the editor draws them. */
  hueBridgeStatus: UsbStripConnectionStatus;
  /** The Hue area as a light. */
  hueNow: LightNow;
}

type Standing = Pick<LightRow, "id" | "brand" | "address" | "on" | "state" | "reason">;

const standings = (rows: readonly LightRow[] | null): Standing[] | null =>
  rows && rows.map(({ id, brand, address, on, state, reason }) => ({ id, brand, address, on, state, reason }));

function nowOf(row: Standing | undefined, port: string | null): LightNow {
  if (row === undefined) return { status: "disconnected", port, id: null, lit: false, word: null, blinks: false };
  const lit = row.state === LIGHT_STATE.LIT;
  const there = isThere(row);
  return {
    status: there ? "connected" : "disconnected",
    port,
    id: row.id,
    lit,
    word: lit ? null : lightViewOf(row).word,
    blinks: there || (row.state === LIGHT_STATE.OFF && !row.on),
  };
}

const UNKNOWN = { id: null, lit: false, word: null, blinks: false };

/** How each strip and the bridge read right now, for either face of the room map. */
export function useUsbStripStatus(hueReachable: boolean | undefined): UsbStripStatus {
  // The list every other screen reads, so a forget or an unplug anywhere reaches the room map.
  const lights = useLightRows(standings, sameRows);

  const stripStatus = useCallback(
    (strip: UsbStripPlacement): LightNow => {
      const { portName } = strip;
      if (!portName) return { ...UNKNOWN, status: "unlinked", port: null };
      if (lights === null) return { ...UNKNOWN, status: "unknown", port: portName };
      return nowOf(lights.find((row) => portOf(row) === portName), portName);
    },
    [lights],
  );
  // `undefined` means no source of truth (a legacy embed passes nothing) and
  // must show no state at all — it is not the same as `false`.
  const hueBridgeStatus: UsbStripConnectionStatus =
    hueReachable === undefined ? "unknown" : hueReachable ? "connected" : "disconnected";
  const hue = lights?.find(({ brand }) => brand === LIGHT_BRAND.HUE);

  return { stripStatus, hueBridgeStatus, hueNow: hue ? nowOf(hue, null) : { ...UNKNOWN, status: hueBridgeStatus, port: null } };
}
