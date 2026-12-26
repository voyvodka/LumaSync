/**
 * Where each Hue light looks, near enough to Rust's answer to draw by: a screen a third of the room wide in the
 * middle of the front wall, and the kinds told apart only as far as a drawing shows it. The room's own maths is
 * `room_affinity.rs`'s and is not copied here.
 */
import type { LightArea, LightAreaAsk, LightLook } from "../src/shared/contracts/lightAreas";
import { hueChannelsForArea, resolveHueFixture, resolveHueLookAt } from "../src/shared/contracts/roomMap";
import { brandLampsOf, shownLampIn } from "../src/features/room-map/model/brandLamps";
import { getWorld } from "./state";

export const MOCK_ASPECT = 16 / 9;
export const SHARE_BY_HAND = 0.8;
const SCREEN_SHARE_OF_ROOM = 0.33;
const WIDE = new Set(["ceiling", "pendant", "ceilingPanel"]);

const held = (value: number) => Math.min(Math.max(value, 0), 1);

export function mockLightAreas(areaId: string, lights: readonly LightAreaAsk[]): LightArea[] {
  const placed = hueChannelsForArea(getWorld().shellState.roomMap?.hueChannels ?? [], areaId);
  return lights.map((light) => {
    const record = light.lightId
      ? (brandLampsOf(getWorld().shellState.roomMap ?? {}).filter((lamp) => lamp.lightId === light.lightId).map((lamp) => shownLampIn(getWorld().shellState.roomMap!, lamp))[0])
      : placed.find((one) => (light.lightKey && one.lightKey === light.lightKey) || one.channelId === light.channelId);
    const at = record ?? { x: light.positionX, y: light.positionY, z: light.positionZ ?? 0 };
    const isPart = lights.some((other) => other !== light && other.lightIds.some((id) => light.lightIds.includes(id)));
    const fixture = (record && resolveHueFixture(record)) ?? light.fixture ?? "bulb";
    const own: LightLook = {
      x: held(0.5 + at.x / 2 / SCREEN_SHARE_OF_ROOM),
      y: held((1 - at.z) / 2),
      reach: isPart ? 0.25 : WIDE.has(fixture) ? 0.8 : 0.5,
      share: SHARE_BY_HAND * (0.25 + 0.75 * held((1 + at.y) / 2)),
    };
    const look = record && resolveHueLookAt(record);
    const now = look ? { x: held(own.x + look.dx), y: held(own.y + look.dy), reach: look.reach ?? own.reach, share: SHARE_BY_HAND } : own;
    return { channelId: light.channelId, now, own, lookAt: look ?? null };
  });
}
