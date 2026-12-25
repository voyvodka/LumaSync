// How a light's key is matched: `HueAreaChannelInfo.lightKey` says what one is. `placed_by` in
// `commands/hue/sender/channels.rs` holds the stream to the same rule. See docs/architecture/room-map.md.
import type { HueChannelPlacement } from "@/shared/contracts/roomMap";

/** The key of a record the area was read without finding a light for. With no key it would go by its numbers,
 *  to whichever light has those next. */
export const NO_LIGHTS_KEY = "";

/** A record nobody has read since keys were kept, which goes by its numbers. */
export function isUnread(light: Pick<HueChannelPlacement, "lightKey">): boolean {
  return light.lightKey == null;
}

/** The one light with a lamp of `key` on its channel: a channel's key changes when a lamp joins it or leaves
 *  it. Several, and it is nobody's. */
export function onlySharing<T extends Pick<HueChannelPlacement, "lightKey">>(key: string, lights: readonly T[]): T | undefined {
  const lamps = new Set(key.split("+"));
  const sharing = lights.filter((light) => light.lightKey?.split("+").some((lamp) => lamp !== NO_LIGHTS_KEY && lamps.has(lamp)));
  return sharing.length === 1 ? sharing[0] : undefined;
}
