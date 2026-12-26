import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { shellStore } from "@/features/persistence/shellStore";
import { heldInPlace } from "@/features/room-map/model/backlight";
import { stripForCalibration, type CalibratedStrip } from "@/features/room-map/model/calibrationStrip";
import { newStripPlace } from "@/features/room-map/model/newStripPlace";
import { mapStoredRooms } from "@/features/room-map/model/storedRooms";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { readTape, saidLeds } from "@/features/strips/model/stripTape";
import { areBoundAlike, boundAs, isBound, placementsOf, placementStrip, stripOnPort, unbound, type SavedStrip } from "@/features/strips/model/placementStrip";
import type { LightId } from "@/shared/contracts/lights";
import type { StripTape } from "@/shared/contracts/strips";
import { stripsOf } from "@/features/strips/model/stripSelectors";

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
 * The room map with a place for the strip on `portName`, by its id where `saved` has it, or the same map when there is
 * one. A drawing of no strip is adopted rather than a second one laid, so a map the user drew keeps its one strip, but
 * only when that is unambiguous: it is the only drawing, and the strip is the one strip light (`alone`). A strip
 * without a controller can have a drawing too, and keeps it.
 */
export function withStripForPort(
  roomMap: RoomMapConfig,
  portName: string,
  ledCount: number,
  newStripId: () => string,
  alone = true,
  saved: readonly SavedStrip[] = [],
): { roomMap: RoomMapConfig; changed: boolean } {
  const strips = roomMap.usbStrips;
  const light = stripOnPort(saved, portName);
  const binding = { ...(light && { lightId: light.id }), portName };
  const own = light ? placementsOf(light, strips, saved) : strips.filter((strip) => strip.portName === portName);
  if (own.length > 0) {
    // One an older build bound has no id yet, or that of a strip that is gone.
    const isSaid = own.every((strip) => strip.portName === portName && (!light || strip.lightId === light.id));
    if (isSaid) return { roomMap, changed: false };
    return { roomMap: { ...roomMap, usbStrips: strips.map((strip) => (own.includes(strip) ? { ...strip, ...binding } : strip)) }, changed: true };
  }

  const unlinked = strips.filter((strip) => !isBound(strip));
  const adoptable = unlinked.length === 1 && alone;
  if (adoptable) {
    const [placement] = unlinked;
    return {
      roomMap: {
        ...roomMap,
        usbStrips: strips.map((strip) => (strip === placement ? { ...heldInPlace(strip, roomMap.tvAnchor), ...binding } : strip)),
      },
      changed: true,
    };
  }

  const strip: UsbStripPlacement = { stripId: newStripId(), ...newStripPlace(roomMap), ledCount, ...binding };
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
    const strips = stripsOf(current);
    const saved = stripOnPort(strips, portName);
    const next = withStripForPort(
      roomMap,
      portName,
      stripLedCount(saved?.layout, saved?.tape),
      () => newStripId,
      alone,
      strips,
    );
    roster = next.roomMap.usbStrips;
    if (!next.changed) return null;
    return { roomMap: next.roomMap };
  });
  return roster;
}

const inEveryRoom = (edit: (room: RoomMapConfig, saved: readonly SavedStrip[]) => RoomMapConfig) =>
  shellStore.update((current) => {
    const saved = stripsOf(current);
    const write = mapStoredRooms(current, (room) => (Array.isArray(room.usbStrips) ? edit(room, saved) : room));
    return Object.keys(write).length > 0 ? write : null;
  });

/** It names a strip that is there. */
const isNamed = ({ lightId }: UsbStripPlacement, saved: readonly SavedStrip[]) => saved.some(({ id }) => id === lightId);

/** The places of strip `id` that was on `from` until now: those that name it, and those on that port that name none. */
const ownPlaces = (room: RoomMapConfig, id: LightId | undefined, from: string | null, saved: readonly SavedStrip[]) =>
  room.usbStrips.filter((strip) => (id !== undefined && strip.lightId === id) || (from !== null && strip.portName === from && !isNamed(strip, saved)));

/** The strip on `to` was on `from` until now: its place in this room says so. What else stands on `to` was of a strip
 *  that is gone, and is only drawn from here on, or it would be read as a second piece of this one. */
function movedToPort(room: RoomMapConfig, from: string | null, to: string, saved: readonly SavedStrip[]): RoomMapConfig {
  const id = stripOnPort(saved, to)?.id;
  const own = ownPlaces(room, id, from, saved);
  // With none to move, a place on `to` is as good as its own.
  if (own.length === 0) return room;
  const isLeft = (strip: UsbStripPlacement) => strip.portName === to && !own.includes(strip) && !isNamed(strip, saved);
  const usbStrips = room.usbStrips.map((strip): UsbStripPlacement => {
    if (isLeft(strip)) return unbound(strip);
    if (!own.includes(strip) || (strip.portName === to && strip.lightId === id)) return strip;
    return boundAs(strip, { lightId: id, portName: to });
  });
  return usbStrips.some((strip, i) => strip !== room.usbStrips[i]) ? { ...room, usbStrips } : room;
}

/**
 * The strip on `from` is on `to` now: its place goes with it in every room on file, for whoever opens one of them in a
 * build that finds a strip by its port. One that has no place in the open room gets one, as a strip that was added does.
 */
export async function moveStripToPort(from: string | null, to: string, alone = true): Promise<void> {
  await inEveryRoom((room, saved) => movedToPort(room, from, to, saved));
  await ensureStripForPort(to, alone);
}

/** Strip `id` was on `from` and is on no port now: by its id alone its places are found. The port is free, and the next
 *  strip on it is another. */
export async function moveStripOffPort(from: string, id: LightId): Promise<void> {
  await inEveryRoom((room, saved) => {
    const own = ownPlaces(room, id, from, saved).filter(({ lightId, portName }) => lightId !== id || portName !== undefined);
    if (own.length === 0) return room;
    return { ...room, usbStrips: room.usbStrips.map((strip) => (own.includes(strip) ? boundAs(strip, { lightId: id }) : strip)) };
  });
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
 * says that a hand has placed the strip. Two places of one strip are two pieces, each with a count of its own.
 */
export function withStripCopy(roomMap: RoomMapConfig, { leds, ledsPerMeter }: StripCopy, of: CalibratedStrip, saved: readonly SavedStrip[] = []): { roomMap: RoomMapConfig; changed: boolean } {
  const target = stripForCalibration(roomMap.usbStrips, of, saved);
  const strip = target && placementStrip(target, saved);
  const pieces = strip ? placementsOf(strip, roomMap.usbStrips, saved) : roomMap.usbStrips.filter((other) => target && areBoundAlike(other, target));
  if (!target || pieces.length > 1) return { roomMap, changed: false };
  const density = isBound(target) && ledsPerMeter !== undefined && target.ledsPerMeter !== undefined ? ledsPerMeter : target.ledsPerMeter;
  const ledCount = ledCountFromTotal(leds);
  if (target.ledCount === ledCount && target.ledsPerMeter === density) return { roomMap, changed: false };
  const copied = { ...target, ledCount, ...(density !== target.ledsPerMeter && { ledsPerMeter: density }) };
  return { roomMap: { ...roomMap, usbStrips: roomMap.usbStrips.map((each) => (each === target ? copied : each)) }, changed: true };
}

/** Keeps the copy in step with what LED Setup saved. */
export async function syncStripCopy(copy: StripCopy, of: CalibratedStrip): Promise<void> {
  await shellStore.update((current) => {
    if (!current.roomMap) return null;
    const next = withStripCopy(current.roomMap, copy, of, stripsOf(current));
    return next.changed ? { roomMap: next.roomMap } : null;
  });
}
