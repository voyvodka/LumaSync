import type { TFunction } from "i18next";

import {
  type HueChannelPlacement,
  type DecorLightFixture,
  type LightStructure,
  replaceHueChannel,
  resolveRoomFootprint,
  type RoomMapConfig,
  type RoomStructure,
  STRUCTURE_KINDS,
} from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import {
  moveHueChannelToWorld,
  metresToHue,
  planMetresToHue,
  resolveHueChannelWorld,
  resolveHueChannelWorldZ,
  setHueChannelWorldZ,
} from "./hueChannelPosition";
import { hangHeight } from "./hueHang";
import { freedLight, segmentsOf, segmentSpots } from "./hueLamps";
import { shiftAllInside } from "./insideWalls";
import { numberedNames } from "./numberedNames";
import { pointBox } from "./roomGroups";
import { editStructure, type StructuresPatch } from "./storedStructures";

const NAME_KEY = {
  pendant: "roomMap:view.family.pendant",
  ceiling: "roomMap:view.family.ceiling",
  spot: "roomMap:view.family.spot",
  bulb: "roomMap:view.family.bulb",
} as const satisfies Record<DecorLightFixture, string>;

export function decorLightName(light: Pick<LightStructure, "label" | "fixture">, t: TFunction): string {
  return light.label || t(NAME_KEY[light.fixture]);
}

// A template hangs three spots, none with a name of its own.
export function decorLightNames(config: Pick<RoomMapConfig, "structures">, t: TFunction): Map<string, string> {
  return numberedNames(listDecorLights(config), (light) => decorLightName(light, t));
}

export const DECOR_LOWEST_M = 0.3;

export function findDecorLight(config: Pick<RoomMapConfig, "structures">, structureId: string): LightStructure | null {
  const found = resolveRoomStructures(config).find((s) => s.id === structureId);
  return found?.kind === STRUCTURE_KINDS.LIGHT ? found : null;
}

export function listDecorLights(config: Pick<RoomMapConfig, "structures">): LightStructure[] {
  return resolveRoomStructures(config).filter((s): s is LightStructure => s.kind === STRUCTURE_KINDS.LIGHT);
}

export function decorLightHeight(light: Pick<LightStructure, "fixture" | "dropMeters">, ceiling: number): number {
  if (light.dropMeters !== undefined) return Math.max(ceiling - light.dropMeters, DECOR_LOWEST_M);
  return hangHeight(light.fixture, ceiling) ?? ceiling;
}

export function updateDecorLight(
  config: Pick<RoomMapConfig, "structures">,
  structureId: string,
  patch: Partial<Omit<LightStructure, "id" | "kind">>,
): StructuresPatch | null {
  return editStructure(config, structureId, STRUCTURE_KINDS.LIGHT, (stored) => ({ ...stored, ...patch }) as RoomStructure);
}

export function removeDecorLight(config: Pick<RoomMapConfig, "structures">, structureId: string): StructuresPatch | null {
  return editStructure(config, structureId, STRUCTURE_KINDS.LIGHT, () => null);
}

export function moveDecorLight(
  config: Pick<RoomMapConfig, "structures" | "dimensions">,
  structureId: string,
  x: number,
  y: number,
): StructuresPatch | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const { widthMeters, depthMeters } = config.dimensions;
  return updateDecorLight(config, structureId, {
    x: Math.min(Math.max(x, 0), widthMeters),
    y: Math.min(Math.max(y, 0), depthMeters),
  });
}

export function setDecorLightHeight(
  config: Pick<RoomMapConfig, "structures" | "dimensions">,
  structureId: string,
  height: number,
): StructuresPatch | null {
  if (!Number.isFinite(height)) return null;
  const ceiling = config.dimensions.heightMeters;
  const at = Math.min(Math.max(height, DECOR_LOWEST_M), ceiling);
  return updateDecorLight(config, structureId, { dropMeters: ceiling - at });
}

const CLOSE = 1e-6;

/** One patch, so one undo step puts the lamp and the channel back. Null for a locked channel. */
export function driveDecorWithHue(
  config: RoomMapConfig,
  structureId: string,
  channel: HueChannelPlacement,
): Partial<RoomMapConfig> | null {
  const light = findDecorLight(config, structureId);
  const removed = removeDecorLight(config, structureId);
  if (!light || !removed || channel.locked) return null;
  const { widthMeters, depthMeters, heightMeters } = config.dimensions;
  const at = planMetresToHue(light.x, light.y, widthMeters, depthMeters);
  const z = metresToHue(decorLightHeight(light, heightMeters), heightMeters);
  const place = (from: HueChannelPlacement, { x, y } = at) =>
    setHueChannelWorldZ({ ...moveHueChannelToWorld(from, config.zones, x, y), fixture: light.fixture }, config.zones, z);
  // Its middle where the house lamp hung, and the whole of a long one inside the room, whose inner walls it could cross.
  const spots = segmentSpots(place(freedLight(channel, config)), config);
  const by = shiftAllInside(spots.map(pointBox), resolveRoomFootprint(config));
  const mean = (axis: "x" | "y") => spots.reduce((sum, spot) => sum + spot[axis], 0) / spots.length;
  const spot = !by || (by.x === 0 && by.y === 0) ? at : planMetresToHue(mean("x") + by.x, mean("y") + by.y, widthMeters, depthMeters);
  const [held, free] = [place(channel, spot), place(freedLight(channel, config), spot)];
  const [there, wanted] = [held, free].map((one) => segmentsOf(one, config).map((own) => ({ ...resolveHueChannelWorld(own, config.zones), z: resolveHueChannelWorldZ(own, config.zones) })));
  // A zone holds its lights inside it; a lamp outside it takes the light out rather than stopping it at the edge.
  const reaches = there!.every((spot, i) => (["x", "y", "z"] as const).every((axis) => Math.abs(spot[axis] - wanted![i]![axis]) <= CLOSE));
  return { hueChannels: replaceHueChannel(config.hueChannels, reaches ? held : free), ...removed };
}
