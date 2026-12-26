// A place picked for a light on the area's page, taken into the room: the room's record is what the
// stream lights by. See docs/architecture/hue.md, "Areas are changed from here".
import { moveHueChannelToWorld, resolveHueChannelWorld } from "@/features/room-map/model/hueChannelPosition";
import { findScopedHueChannel, updateScopedHueChannel } from "@/features/room-map/model/hueChannelScope";
import { readLightsInRooms } from "@/features/room-map/model/hueLightNumbers";
import { assignChannel } from "@/features/room-map/model/hueZoneRules";
import type { StoredRooms } from "@/features/room-map/model/storedRooms";
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { HueAreaChannelPlace, HueAreaState } from "@/shared/contracts/hueAreas";
import { DEFAULT_ROOM_MAP, hueChannelsForArea, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";

import { bridgeSnapshot } from "./hueSyncState";

type StoredPlaces = StoredRooms & Pick<ShellState, "hueBridgeSyncedPositions">;

/** A light as the room had it before a save put it at `x`, `y`. */
export interface PlaceBefore {
  was: HueChannelPlacement;
  x: number;
  y: number;
}

const SAME_PLACE = 1e-6;
const isAt = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < SAME_PLACE && Math.abs(a.y - b.y) < SAME_PLACE;

/** Whether a channel shows this light: its key names each member's service, then its segment. */
export function isChannelOf(lightKey: string | null | undefined, serviceId: string): boolean {
  return lightKey?.split("+").some((member) => member.slice(0, member.lastIndexOf(":")) === serviceId) ?? false;
}

function channelsOf(area: HueAreaState): HueAreaChannelInfo[] {
  return area.channels.map((channel, index) => ({ ...channel, index, lightIds: [], lightCount: 1, autoRegion: "none" }));
}

/** The lights under the numbers `area` gives them, and what the bridge holds, before any place is set. */
function numbered(stored: StoredPlaces, area: HueAreaState): Partial<StoredPlaces> {
  const channels = channelsOf(area);
  return {
    ...readLightsInRooms(stored, { areaId: area.id, channels }),
    hueBridgeSyncedPositions: { ...stored.hueBridgeSyncedPositions, [area.id]: bridgeSnapshot(channels) },
  };
}

/** The user said where it stands, so a zone that does not reach there lets go of it. */
function standAt(room: RoomMapConfig, areaId: string, light: HueChannelPlacement, to: { x: number; y: number }): RoomMapConfig {
  const { channelIndex } = light;
  const put = (from: RoomMapConfig): RoomMapConfig => ({
    ...from,
    hueChannels: updateScopedHueChannel(from.hueChannels, areaId, channelIndex, (one) => moveHueChannelToWorld(one, from.zones, to.x, to.y)),
  });
  const inside = put(room);
  const now = findScopedHueChannel(inside.hueChannels, areaId, channelIndex);
  if (!now || isAt(resolveHueChannelWorld(now, inside.zones), to)) return inside;
  const out = assignChannel(room, { channelIndex, areaId, zoneId: null });
  return out.ok ? put({ ...room, ...out.patch }) : inside;
}

/**
 * What to save once the bridge has taken `area`: its lights under their numbers, the bridge's arrangement,
 * and for each light in `picked` the place the bridge now has it at, on every one of its channels. A height
 * is the room's and stays. `before` takes it back (`putPlacesBack`). `at` is for places the bridge did not
 * take while it streamed: the lights go there all the same.
 */
export function takeSavedPlaces(
  stored: StoredPlaces,
  area: HueAreaState,
  picked: readonly string[],
  at: readonly HueAreaChannelPlace[] = area.channels,
): { write: Partial<StoredPlaces>; before: PlaceBefore[] } {
  // Not an area without lights, which the bridge does not have: an answer that does not say.
  if (area.channels.length === 0) return { write: {}, before: [] };
  const write = numbered(stored, area);
  let room = write.roomMap ?? stored.roomMap ?? DEFAULT_ROOM_MAP;
  const before: PlaceBefore[] = [];
  for (const channel of at) {
    if (!picked.some((serviceId) => isChannelOf(channel.lightKey, serviceId))) continue;
    const was = hueChannelsForArea(room.hueChannels, area.id).find((light) => light.lightKey === channel.lightKey);
    if (!was) continue;
    const to = { x: channel.positionX, y: channel.positionY };
    room = standAt(room, area.id, was, to);
    before.push({ was, ...to });
  }
  return { write: before.length > 0 ? { ...write, roomMap: room } : write, before };
}

/** The same once the save was undone: a light goes back to its place in the room, unless it was moved there since. */
export function putPlacesBack(stored: StoredPlaces, area: HueAreaState, before: readonly PlaceBefore[]): Partial<StoredPlaces> {
  if (area.channels.length === 0) return {};
  const write = numbered(stored, area);
  const start = write.roomMap ?? stored.roomMap ?? DEFAULT_ROOM_MAP;
  let room = start;
  for (const { was, x, y } of before) {
    const light = hueChannelsForArea(room.hueChannels, area.id).find((one) => one.lightKey === was.lightKey);
    if (!light || !isAt(resolveHueChannelWorld(light, room.zones), { x, y })) continue;
    const { channelIndex } = light;
    if (was.zoneId && !light.zoneId && was.zoneRelativePosition) {
      const into = assignChannel(room, {
        channelIndex,
        areaId: area.id,
        zoneId: was.zoneId,
        dropped: { channel: { ...light, x: was.x, y: was.y }, at: was.zoneRelativePosition },
      });
      if (into.ok) {
        room = { ...room, ...into.patch };
        continue;
      }
    }
    room = {
      ...room,
      hueChannels: updateScopedHueChannel(room.hueChannels, area.id, channelIndex, (one) => ({
        ...one,
        x: was.x,
        y: was.y,
        ...(one.zoneId && was.zoneRelativePosition ? { zoneRelativePosition: was.zoneRelativePosition } : {}),
      })),
    };
  }
  return room === start ? write : { ...write, roomMap: room };
}
