import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { shellStore } from "@/features/persistence/shellStore";
import { heldInPlace } from "@/features/room-map/model/backlight";
import { stripForCalibration } from "@/features/room-map/model/calibrationStrip";
import { newStripPlace } from "@/features/room-map/model/newStripPlace";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { readTape, saidLeds } from "@/features/strips/model/stripTape";
import type { LedStrip, StripTape } from "@/shared/contracts/strips";
import { stripsOf, type StripSource } from "@/features/strips/model/stripSelectors";

/** LED count for a strip added before LED Setup has run. */
export const FALLBACK_STRIP_LED_COUNT = 60;
const MAX_STRIP_LED_COUNT = 1000;

/** What LED Setup says of the strip when it was there: it is the strip the user described. */
export function stripLedCount(calibration: LedCalibrationConfig | undefined, tape?: StripTape): number {
  return ledCountFromTotal(calibration && saidLeds(calibration.totalLeds, readTape(tape)));
}

function ledCountFromTotal(total: number | undefined): number {
  if (typeof total !== "number" || !Number.isFinite(total) || total < 1) return FALLBACK_STRIP_LED_COUNT;
  return Math.min(MAX_STRIP_LED_COUNT, Math.round(total));
}

/**
 * The room map with a roster entry for `portName`, or the same map when one
 * already covers it. A placement authored before strips carried a port is
 * adopted rather than duplicated, so a map the user drew keeps its one strip —
 * but only when that is unambiguous: it is the one unlinked placement, and the
 * strip on `portName` is the one strip light (`alone`). A WLED light or one
 * without a controller has a placement without a port too, and keeps it.
 */
export function withStripForPort(
  roomMap: RoomMapConfig,
  portName: string,
  ledCount: number,
  newStripId: () => string,
  alone = true,
): { roomMap: RoomMapConfig; changed: boolean } {
  const strips = roomMap.usbStrips;
  if (strips.some((strip) => strip.portName === portName)) return { roomMap, changed: false };

  const unlinked = strips.filter((strip) => !strip.portName);
  const adoptable = unlinked.length === 1 && alone;
  if (adoptable) {
    const [placement] = unlinked;
    return {
      roomMap: {
        ...roomMap,
        usbStrips: strips.map((strip) => (strip === placement ? { ...heldInPlace(strip, roomMap.tvAnchor), portName } : strip)),
      },
      changed: true,
    };
  }

  const strip: UsbStripPlacement = { stripId: newStripId(), ...newStripPlace(roomMap), ledCount, portName };
  return { roomMap: { ...roomMap, usbStrips: [...strips, strip] }, changed: true };
}

/**
 * Makes sure the strip on `portName` is in the roster after the user added it,
 * writing only when something changes. Resolves with the roster as
 * stored. Output never reads `roomMap.usbStrips` — see
 * docs/architecture/ui-and-shell.md, "Devices → USB has one add path".
 *
 * Goes through `shellStore.update`, not load-then-save: a save replaces the
 * whole `roomMap` key, so channels or zones written between the read and the
 * save would be reverted.
 */
export async function ensureStripForPort(portName: string, alone = true): Promise<UsbStripPlacement[]> {
  const newStripId = `usb-${crypto.randomUUID()}`;
  let roster: UsbStripPlacement[] = [];
  await shellStore.update((current) => {
    const roomMap = current.roomMap ?? DEFAULT_ROOM_MAP;
    const saved = stripOn(current, portName);
    const next = withStripForPort(
      roomMap,
      portName,
      stripLedCount(saved?.layout, saved?.tape),
      () => newStripId,
      alone,
    );
    roster = next.roomMap.usbStrips;
    if (!next.changed) return null;
    return { roomMap: next.roomMap };
  });
  return roster;
}

function stripOn(state: StripSource, portName: string): LedStrip | undefined {
  return stripsOf(state).find(({ transport }) => transport?.kind === "serial" && transport.portName === portName);
}

/**
 * The strip on `from` is on `to` now: its place in the room goes with it. One that has none there gets one, as
 * a strip that was added does.
 */
export async function moveStripToPort(from: string | null, to: string, alone = true): Promise<void> {
  let moved = false;
  await shellStore.update((current) => {
    const strips = current.roomMap?.usbStrips ?? [];
    moved = from !== null && strips.some(({ portName }) => portName === from) && !strips.some(({ portName }) => portName === to);
    if (!moved) return null;
    return {
      roomMap: {
        ...current.roomMap!,
        usbStrips: strips.map((strip) => (strip.portName === from ? { ...strip, portName: to } : strip)),
      },
    };
  });
  if (!moved) await ensureStripForPort(to, alone);
}

/** What LED Setup says of a strip, for its place in the room. */
export interface StripCopy {
  /** On the whole of it, lit or not. */
  leds: number;
  ledsPerMeter?: number;
}

/**
 * The room map with that strip's copy on its place, or the same map. A build that reads the strip itself has no use
 * for it (`withStripTapes`); an older one draws from it. A place whose density nobody typed keeps none: one there
 * says that a hand has placed the strip. Two places on one port are two pieces, each with a count of its own.
 */
export function withStripCopy(roomMap: RoomMapConfig, { leds, ledsPerMeter }: StripCopy, connectedPort: string | null): { roomMap: RoomMapConfig; changed: boolean } {
  const target = stripForCalibration(roomMap.usbStrips, connectedPort);
  const shared = target?.portName !== undefined && roomMap.usbStrips.some((strip) => strip !== target && strip.portName === target.portName);
  if (!target || shared) return { roomMap, changed: false };
  const density = target.portName && ledsPerMeter !== undefined && target.ledsPerMeter !== undefined ? ledsPerMeter : target.ledsPerMeter;
  const ledCount = ledCountFromTotal(leds);
  if (target.ledCount === ledCount && target.ledsPerMeter === density) return { roomMap, changed: false };
  const copied = { ...target, ledCount, ...(density !== target.ledsPerMeter && { ledsPerMeter: density }) };
  return { roomMap: { ...roomMap, usbStrips: roomMap.usbStrips.map((strip) => (strip === target ? copied : strip)) }, changed: true };
}

/** Keeps the copy in step with what LED Setup saved. */
export async function syncStripCopy(copy: StripCopy, connectedPort: string | null): Promise<void> {
  await shellStore.update((current) => {
    if (!current.roomMap) return null;
    const next = withStripCopy(current.roomMap, copy, connectedPort);
    return next.changed ? { roomMap: next.roomMap } : null;
  });
}
