import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { shellStore } from "@/features/persistence/shellStore";
import { heldInPlace } from "@/features/room-map/model/backlight";
import { stripForCalibration } from "@/features/room-map/model/calibrationStrip";
import { newStripPlace } from "@/features/room-map/model/newStripPlace";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { stripsOf, type StripSource } from "@/features/strips/model/stripSelectors";

/** LED count for a strip added before LED Setup has run. */
export const FALLBACK_STRIP_LED_COUNT = 60;
const MAX_STRIP_LED_COUNT = 1000;

/** The saved layout's total when there is one: it is the strip the user described. */
export function stripLedCount(calibration: LedCalibrationConfig | undefined): number {
  return ledCountFromTotal(calibration?.totalLeds);
}

function ledCountFromTotal(total: number | undefined): number {
  if (typeof total !== "number" || !Number.isFinite(total) || total < 1) return FALLBACK_STRIP_LED_COUNT;
  return Math.min(MAX_STRIP_LED_COUNT, Math.round(total));
}

/**
 * The room map with a roster entry for `portName`, or the same map when one
 * already covers it. A placement authored before strips carried a port is
 * adopted rather than duplicated, so a map the user drew keeps its one strip —
 * but only when that is unambiguous: it is the one unlinked placement, and no
 * other port was driving the strip until now. `previousPort` is that port (the
 * one connected, or last connected, before this connect); a second controller
 * on another port gets its own strip instead of relabelling the first one's.
 */
export function withStripForPort(
  roomMap: RoomMapConfig,
  portName: string,
  ledCount: number,
  newStripId: () => string,
  previousPort: string | null = null,
): { roomMap: RoomMapConfig; changed: boolean } {
  const strips = roomMap.usbStrips;
  if (strips.some((strip) => strip.portName === portName)) return { roomMap, changed: false };

  const unlinked = strips.filter((strip) => !strip.portName);
  const adoptable = unlinked.length === 1 && (previousPort === null || previousPort === portName);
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
export async function ensureStripForPort(
  portName: string,
  previousPort: string | null = null,
): Promise<UsbStripPlacement[]> {
  const newStripId = `usb-${crypto.randomUUID()}`;
  let roster: UsbStripPlacement[] = [];
  await shellStore.update((current) => {
    const roomMap = current.roomMap ?? DEFAULT_ROOM_MAP;
    const next = withStripForPort(
      roomMap,
      portName,
      stripLedCount(layoutOn(current, portName)),
      () => newStripId,
      previousPort,
    );
    roster = next.roomMap.usbStrips;
    if (!next.changed) return null;
    return { roomMap: next.roomMap };
  });
  return roster;
}

function layoutOn(state: StripSource, portName: string): LedCalibrationConfig | undefined {
  return stripsOf(state).find(({ transport }) => transport?.kind === "serial" && transport.portName === portName)?.layout;
}

/**
 * The strip on `from` is on `to` now: its place in the room goes with it. One that has none there gets one, as
 * a strip that was added does.
 */
export async function moveStripToPort(from: string | null, to: string): Promise<void> {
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
  if (!moved) await ensureStripForPort(to, from);
}

/** The room map with that strip's LED count set to `totalLeds`, or the same map. */
export function withStripLedCount(
  roomMap: RoomMapConfig,
  totalLeds: number,
  connectedPort: string | null,
): { roomMap: RoomMapConfig; changed: boolean } {
  const target = stripForCalibration(roomMap.usbStrips, connectedPort);
  const ledCount = ledCountFromTotal(totalLeds);
  if (!target || target.ledCount === ledCount) return { roomMap, changed: false };
  return {
    roomMap: {
      ...roomMap,
      usbStrips: roomMap.usbStrips.map((strip) => (strip === target ? { ...strip, ledCount } : strip)),
    },
    changed: true,
  };
}

/**
 * Keeps the roster strip's LED count in step with a newly saved LED Setup
 * total. The count is stamped once at connect; without this the room map's
 * strip — and anything derived from it — kept the count from that day on.
 */
export async function syncStripLedCount(totalLeds: number, connectedPort: string | null): Promise<void> {
  await shellStore.update((current) => {
    if (!current.roomMap) return null;
    const next = withStripLedCount(current.roomMap, totalLeds, connectedPort);
    if (!next.changed) return null;
    return { roomMap: next.roomMap };
  });
}
