// The fixtures whose drawing is in the looks' own chunk (`ui/scene/lookRoom.ts`), and what each stands in for without it.
import { resolveHueFixture, type RoomMapConfig } from "@/shared/contracts/roomMap";

import type { LampFamily } from "./lampFamily";

/** The nearest fixture there is of each, for a chunk that could not be read. */
export const NEAREST = {
  hexPanels: "wall",
  squarePanels: "wall",
  trianglePanels: "wall",
  lightLines: "lightstrip",
  neonRope: "lightstrip",
  glowColumn: "tableLamp",
  ceilingPanel: "ceiling",
  wallWasher: "playBar",
} as const satisfies Partial<Record<LampFamily, LampFamily>>;

/** What is drawn in place of a look that has no model yet. */
const WITHOUT_MODEL: Readonly<Partial<Record<LampFamily, LampFamily>>> = {
  headset: "go",
  headsetStand: "go",
  keyboard: "go",
  keyboardCompact: "go",
  keypad: "go",
  mouse: "go",
  mousePad: "go",
  gamepad: "go",
  wheel: "go",
  speakers: "go",
  microphone: "go",
  laptop: "go",
  pcTower: "glowColumn",
  pcShowcase: "glowColumn",
  gamingChair: "glowColumn",
  deskDevice: "go",
};
/** The look whose model stands in the room for `family`. */
export const modelOf = (family: LampFamily): LampFamily => WITHOUT_MODEL[family] ?? family;

export type LampLook = keyof typeof NEAREST;

export const isLook = (family: LampFamily): family is LampLook => family in NEAREST;

/** Whether a lamp of the room is drawn from that chunk. */
export const needsLooks = (config: RoomMapConfig, families: ReadonlyMap<number, LampFamily>): boolean =>
  config.hueChannels.some((channel) => isLook(modelOf(resolveHueFixture(channel) ?? families.get(channel.channelIndex) ?? "bulb")));
