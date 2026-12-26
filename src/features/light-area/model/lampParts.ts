import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { LightAreaAsk } from "@/shared/contracts/lightAreas";
import type { HueFixture } from "@/shared/contracts/roomMap";

type Channel = Pick<HueAreaChannelInfo, "channelId" | "lightIds">;

/** The channels by lamp, in the order they come: the bridge gives a lamp one for each of its colours. */
export function lampsOf<T extends Channel>(channels: readonly T[]): [T, ...T[]][] {
  const lamps = new Map<string, [T, ...T[]]>();
  for (const channel of channels) {
    const lights = [...channel.lightIds].sort().join() || `#${channel.channelId}`;
    const lamp = lamps.get(lights);
    if (lamp) lamp.push(channel);
    else lamps.set(lights, [channel]);
  }
  return [...lamps.values()];
}

/** The channels as Rust is asked where they look, with what the bridge says each lamp is. */
export function asksOf(channels: readonly HueAreaChannelInfo[], fixtures: ReadonlyMap<number, HueFixture>): LightAreaAsk[] {
  return channels.map(({ index, channelId, lightKey, lightIds, positionX, positionY, positionZ, bridgePositionX, bridgePositionY }) => {
    const fixture = fixtures.get(index);
    return { channelId, lightKey, lightIds, positionX, positionY, positionZ, bridgePositionX, bridgePositionY, ...(fixture && { fixture }) };
  });
}
