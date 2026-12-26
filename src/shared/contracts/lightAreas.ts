/**
 * Which part of the picture each Hue light takes its colour from, for the drawing on its page and the area on
 * the screen. Rust answers it, by the room as it is saved and the way the running mode reads the picture, so
 * where a light looks is worked out in one place. The weight round a point is `lookAt.ts`'s, held to the
 * sampler by one case file. docs/architecture/picture-quality.md, "A light judges its side as a whole".
 *
 * Rust handoff: `src-tauri/src/commands/light_areas.rs`.
 */

import type { LightId } from "./lights";
import type { HueFixture, HueLookAt } from "./roomMap";
import type { CommandStatusOf } from "./status";

export const LIGHT_AREA_COMMANDS = {
  /** Reads the saved room and the followed screen, and asks no bridge. */
  READ: "read_light_areas",
} as const;

/** One of the area's channels as last read, by the names of `HueAreaChannelInfo`. `fixture` is the bridge's word for the lamp, absent while unread. */
export interface LightAreaAsk {
  channelId: number;
  /** A lamp of another brand: it goes by its own place in the saved room, and `channelId` is a number the asker gave
   *  it. */
  lightId?: LightId;
  lightKey?: string;
  lightIds: string[];
  positionX: number;
  positionY: number;
  positionZ: number | null;
  bridgePositionX?: number;
  bridgePositionY?: number;
  fixture?: HueFixture;
}

export interface ReadLightAreasArgs {
  /** Empty with lamps of other brands alone. */
  areaId: string;
  lights: LightAreaAsk[];
}

/** A soft area of the picture: most at its point, falling to nothing `reach` away. */
export interface LightLook {
  /** Shares of the picture's width and height, `(0, 0)` top-left. */
  x: number;
  y: number;
  /** As a share of the picture's width, as far up and down on the glass. */
  reach: number;
  /** How much of the light this area is, 0..1. The rest is the whole picture's. */
  share: number;
}

export interface LightArea {
  channelId: number;
  /** Where it looks now, the user's `lookAt` in it. */
  now: LightLook;
  /** Where its place in the room has it look: what a step starts from and what a reset goes back to. */
  own: LightLook;
  /** The step the user has set, as it is stored: past the edge of the picture `now` stops short of it. `null` for none. */
  lookAt: HueLookAt | null;
}

export interface ReadLightAreasResult {
  /** In the order asked. Empty unless the status is {@link LIGHT_AREA_STATUS.READ}. */
  areas: LightArea[];
  /** The followed screen's width over its height. */
  aspect: number;
  /** `share` of an area set by hand. */
  shareByHand: number;
  status: CommandStatusOf<LightAreaStatusCode>;
}

export const LIGHT_AREA_STATUS = {
  READ: "LIGHT_AREAS_READ",
  /** The saved room cannot be read, and the lights go by where the bridge has them: there is no area to draw. */
  NO_ROOM: "LIGHT_AREAS_NO_ROOM",
} as const;

export type LightAreaStatusCode = (typeof LIGHT_AREA_STATUS)[keyof typeof LIGHT_AREA_STATUS];
