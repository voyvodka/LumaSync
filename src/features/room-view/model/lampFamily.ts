// What a Hue light looks like in the room, from the bridge's own word for it. Free of three.js.

import type { HueFixture } from "@/shared/contracts/roomMap";

import { DEVICE_LOOKS } from "./deviceLooks";

/** The shapes the room draws a light as: the contract's fixtures, which the map can also store. */
export type LampFamily = HueFixture;

/** CLIP v2 archetypes grouped by the nearest shape there is. The set is open: a word not listed here draws as
 *  a bulb, the shape that claims least about the fixture. Every one known but the bulbs is listed, which
 *  `lamp_archetypes.json` holds this and `areas/place.rs` to. */
const FAMILY_OF: Readonly<Record<string, LampFamily>> = {
  hue_play: "playBar",
  hue_play_wallwasher: "wallWasher",
  hue_lightstrip: "lightstrip",
  hue_lightstrip_tv: "lightstrip",
  hue_lightstrip_pc: "lightstrip",
  hue_omniglow: "lightstrip",
  hue_omniglow_arc: "lightstrip",
  hue_neon: "neonRope",
  hue_flux_arc: "lightstrip",
  flexible_tube: "neonRope",
  string_light: "lightstrip",
  string_globe: "lightstrip",
  string_permanent: "lightstrip",
  string_icicle: "lightstrip",
  string_grid: "lightstrip",
  string_net: "lightstrip",
  christmas_tree: "lightstrip",
  floor_shade: "floorLamp",
  floor_lantern: "floorLamp",
  up_and_down: "floorLamp",
  up_and_down_up: "floorLamp",
  up_and_down_down: "floorLamp",
  bollard: "floorLamp",
  hue_signe: "signe",
  vertical_tube: "signe",
  table_shade: "tableLamp",
  table_wash: "tableLamp",
  flexible_lamp: "tableLamp",
  twilight: "tableLamp",
  twilight_front: "tableLamp",
  twilight_back: "tableLamp",
  pendant_round: "pendant",
  pendant_long: "pendant",
  pendant_spot: "pendant",
  pendant_tube: "pendant",
  ceiling_round: "ceiling",
  ceiling_square: "ceilingPanel",
  ceiling_horizontal: "ceiling",
  ceiling_tube: "ceiling",
  recessed_ceiling: "ceiling",
  recessed_ceiling_tube: "ceiling",
  hue_centris: "ceiling",
  hue_go: "go",
  hue_go_xxl: "go",
  hue_iris: "iris",
  hue_bloom: "bloom",
  single_spot: "spot",
  double_spot: "spot",
  ground_spot: "spot",
  wall_spot: "spot",
  recessed_floor: "spot",
  hue_floodlight_camera: "spot",
  wall_lantern: "wall",
  wall_shade: "wall",
  wall_washer: "wall",
  wall_rectangle: "wall",
  panels: "hexPanels",
  hue_tube: "tube",
  rigid_tube: "tube",
};

/** Within this of the ceiling, a spot or a bulb is drawn mounted on it rather than standing. */
export const CEILING_MOUNT_M = 0.1;

/** What has a front and a back: the fixtures that light one side only, and the devices. The room turns them to a wall or
 *  to the stored facing. */
export const ONE_SIDED: ReadonlySet<LampFamily> = new Set<LampFamily>(["playBar", "signe", "iris", "bloom", "spot", "wall", "wallWasher", ...DEVICE_LOOKS]);

/** Every fixture in the order a picker lists them: standing, on surfaces, overhead, on the wall, strips, bulbs, and what
 *  stands on a desk or beside it. */
export const FIXTURE_ORDER: readonly LampFamily[] = [
  "floorLamp",
  "signe",
  "playBar",
  "wallWasher",
  "tableLamp",
  "glowColumn",
  "go",
  "iris",
  "bloom",
  "pendant",
  "ceiling",
  "ceilingPanel",
  "spot",
  "wall",
  "hexPanels",
  "squarePanels",
  "trianglePanels",
  "lightLines",
  "neonRope",
  "lightstrip",
  "tube",
  "bulb",
  "headset",
  "headsetStand",
  "keyboard",
  "keyboardCompact",
  "keypad",
  "mouse",
  "mousePad",
  "gamepad",
  "wheel",
  "speakers",
  "microphone",
  "laptop",
  "pcTower",
  "pcShowcase",
  "gamingChair",
  "deskDevice",
];

/** `zones` is how many colours it shows at once: one of several is no bulb, unless the bridge says that it is. */
export function lampFamily(archetype: string | null | undefined, zones = 1): LampFamily {
  return (archetype && FAMILY_OF[archetype]) || (zones > 1 && !archetype?.endsWith("_bulb") ? "lightstrip" : "bulb");
}

/** A channel's shape from its lights' archetypes: the first that names a fixture, since a channel's
 *  lights are usually one product; a bulb only when none does. */
export function channelLampFamily(
  lightIds: readonly string[],
  archetypes: Readonly<Record<string, string | null>>,
  zones: ReadonlyMap<string, number> = new Map(),
): LampFamily {
  for (const id of lightIds) {
    const family = lampFamily(archetypes[id], zones.get(id));
    if (family !== "bulb") return family;
  }
  return "bulb";
}
