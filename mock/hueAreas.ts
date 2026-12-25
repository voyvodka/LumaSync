/**
 * The lights and areas of the mock's Hue Bridge. An area with `lights` holds those; one without is an
 * area of a scenario from before areas could be edited, and holds the bridge's channels.
 */

import { HUE_AREA_PLACE_FROM, HUE_AREA_SPOT, type HueAreaPoint, type HueAreaSpot } from "../src/shared/contracts/hueAreas";
import type { MockHueArea, MockHueAreaLight, MockHueLamp, MockWorld } from "./state";

type MockHue = MockWorld["hue"];

const at = (x: number, y: number, z: number): HueAreaPoint => ({ x, y, z });

/** `SPOTS` in `commands/hue/areas/place.rs`. */
export const SPOT_AT: Record<HueAreaSpot, readonly [number, number]> = {
  [HUE_AREA_SPOT.FRONT_LEFT]: [-0.8, 0.9],
  [HUE_AREA_SPOT.FRONT_MIDDLE]: [0, 0.9],
  [HUE_AREA_SPOT.FRONT_RIGHT]: [0.8, 0.9],
  [HUE_AREA_SPOT.MIDDLE_LEFT]: [-0.8, 0],
  [HUE_AREA_SPOT.MIDDLE]: [0, 0],
  [HUE_AREA_SPOT.MIDDLE_RIGHT]: [0.8, 0],
  [HUE_AREA_SPOT.BACK_LEFT]: [-0.8, -0.8],
  [HUE_AREA_SPOT.BACK_MIDDLE]: [0, -0.8],
  [HUE_AREA_SPOT.BACK_RIGHT]: [0.8, -0.8],
};

const middleOf = (points: readonly HueAreaPoint[], axis: "x" | "y"): number =>
  points.reduce((sum, point) => sum + point[axis], 0) / Math.max(points.length, 1);

export function spotOf(points: readonly HueAreaPoint[]): HueAreaSpot {
  const away = ([x, y]: readonly [number, number]) => (x - middleOf(points, "x")) ** 2 + (y - middleOf(points, "y")) ** 2;
  const spots = Object.values(HUE_AREA_SPOT);
  return spots.reduce((best, spot) => (away(SPOT_AT[spot]) < away(SPOT_AT[best]) ? spot : best));
}

/** The light whole, with its middle at the spot, as far as the walls let it. */
export function movedTo(points: readonly HueAreaPoint[], spot: HueAreaSpot): HueAreaPoint[] {
  const step = (axis: "x" | "y", to: number) => {
    const along = points.map((point) => point[axis]);
    const wanted = to - middleOf(points, axis);
    return Math.min(Math.max(wanted, -1 - Math.min(...along)), 1 - Math.max(...along));
  };
  const [dx, dy] = [step("x", SPOT_AT[spot][0]), step("y", SPOT_AT[spot][1])];
  const kept = (value: number) => Math.round(value * 100_000) / 100_000;
  return points.map((point) => at(kept(point.x + dx), kept(point.y + dy), point.z));
}

const lamp = (
  id: string,
  name: string,
  archetype: string,
  room: string,
  points: HueAreaPoint[],
  placeFrom: MockHueLamp["placeFrom"] = HUE_AREA_PLACE_FROM.SPREAD,
): MockHueLamp => ({ serviceId: `entertainment-${id}`, lightId: `light-${id}`, name, archetype, room, points, placeFrom });

/** Ten that can join, in two rooms and in none: a name that says where, a strip with two ends, a guess. */
export const HOUSEHOLD: MockHueLamp[] = [
  lamp("play-left", "Play sol", "hue_play", "Oturma odası", [at(-0.8, 0.9, -0.2)], HUE_AREA_PLACE_FROM.NAME),
  lamp("play-right", "Play sağ", "hue_play", "Oturma odası", [at(0.8, 0.9, -0.2)], HUE_AREA_PLACE_FROM.NAME),
  lamp("tv-strip", "TV şeridi", "hue_lightstrip_tv", "Oturma odası", [at(-0.4, 0.9, -0.2), at(0.4, 0.9, -0.2)], HUE_AREA_PLACE_FROM.TYPE),
  lamp("floor", "Ayaklı lamba", "floor_shade", "Oturma odası", [at(0, 0.9, 0)]),
  lamp("bed-left", "Başucu 1", "table_shade", "Yatak odası", [at(-0.8, 0.9, -0.2)]),
  lamp("bed-right", "Başucu 2", "table_shade", "Yatak odası", [at(0, 0.9, -0.2)]),
  lamp("bed-ceiling", "Tavan", "ceiling_round", "Yatak odası", [at(0, 0, 1)], HUE_AREA_PLACE_FROM.NAME),
  lamp("bed-strip", "Dolap şeridi", "hue_lightstrip", "Yatak odası", [at(0.2, 0.9, -0.2), at(1, 0.9, -0.2)]),
  lamp("hall", "Koridor", "sultan_bulb", "", [at(-0.8, 0.9, -0.2)]),
  lamp("spare", "Yedek ampul", "sultan_bulb", "", [at(0.8, 0.9, -0.2)]),
];

export function areaOf(id: string, name: string, lampIds: readonly string[], more: Partial<MockHueArea> = {}): MockHueArea {
  const lights = HOUSEHOLD.filter((light) => lampIds.some((lampId) => light.lightId === `light-${lampId}`)).map(
    ({ serviceId, points }) => ({ serviceId, points }),
  );
  return counted({ id, name, roomName: null, activeStreamer: false, channelCount: 0, lightCount: 0, ...more, lights });
}

/** A light with two ends has a channel for each of its three segments. */
const segmentsOf = (light: MockHueAreaLight) => (light.points.length > 1 ? 3 : 1);

export function counted(area: MockHueArea): MockHueArea {
  if (!area.lights) return area;
  const channelCount = area.lights.reduce((sum, light) => sum + segmentsOf(light), 0);
  return { ...area, channelCount, lightCount: area.lights.length };
}

/** The lamps the bridge has: the scenario's own, or one for each of its channels. */
export function lampsOf(hue: MockHue): MockHueLamp[] {
  return (
    hue.lamps ??
    hue.channels.map(({ index, name, stored }) =>
      lamp(String(index), name, "sultan_bulb", "", [at(stored?.x ?? 0, stored?.y ?? 0, stored?.z ?? 0)]),
    )
  );
}

export function lightsOf(hue: MockHue, area: MockHueArea): MockHueAreaLight[] {
  return area.lights ?? lampsOf(hue).slice(0, area.lightCount).map(({ serviceId, points }) => ({ serviceId, points }));
}

export interface MockAreaChannel {
  channelId: number;
  lightKey: string;
  lightId: string | null;
  point: HueAreaPoint;
}

/** Numbered from 0 whenever the lights change, as the bridge does it. */
export function channelsOf(hue: MockHue, area: MockHueArea): MockAreaChannel[] {
  const lamps = lampsOf(hue);
  return lightsOf(hue, area)
    .flatMap((light) => {
      const [first = at(0, 0, 0), last = first] = light.points;
      const segments = segmentsOf(light);
      return Array.from({ length: segments }, (_, segment) => {
        const part = segments > 1 ? segment / (segments - 1) : 0;
        const between = (axis: "x" | "y" | "z") => first[axis] + (last[axis] - first[axis]) * part;
        return {
          lightKey: `${light.serviceId}:${segment}`,
          lightId: lamps.find((known) => known.serviceId === light.serviceId)?.lightId ?? null,
          point: at(between("x"), between("y"), between("z")),
        };
      });
    })
    .map((channel, channelId) => ({ channelId, ...channel }));
}

/** Any text that moves with the name, the lights and their places. */
export function revisionOf(hue: MockHue, area: MockHueArea): string {
  const lights = lightsOf(hue, area).map(({ serviceId, points }) => [serviceId, ...points.flatMap(({ x, y, z }) => [x, y, z])].join());
  return [area.name, ...lights.sort()].join("|");
}
