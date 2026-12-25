import { lightsSetAside, type RoomMapConfig } from "@/shared/contracts/roomMap";

import type { NumberedLights } from "./hueLightNumbers";

/** The room with the lights, zones and lights set aside of area `from` under `to`, as `move_area` in
 *  `commands/hue/areas/kept.rs` leaves the file. */
export function underArea(room: RoomMapConfig, from: string, to: string): NumberedLights<RoomMapConfig> {
  const isIts = (record: { entertainmentAreaId?: string | null }) => record.entertainmentAreaId === from;
  const aside = lightsSetAside(room);
  if (![...room.hueChannels, ...room.zones, ...aside].some(isIts)) return { room, moved: false };
  const move = <T extends { entertainmentAreaId?: string | null }>(records: readonly T[]) =>
    records.map((record) => (isIts(record) ? { ...record, entertainmentAreaId: to } : record));
  return {
    room: { ...room, hueChannels: move(room.hueChannels), zones: move(room.zones), ...(aside.length > 0 && { hueLightsAside: move(aside) }) },
    moved: true,
  };
}
