// The furniture and the lamps a picker shows a picture of, and what each of them is made of: how the pictures are drawn, and how a
// test sees that a model is no longer the one in its picture.
import { Color } from "three";

import { furnitureTile } from "../../src/features/room-map/model/paletteTiles";
import * as accents from "../../src/features/room-view/ui/scene/accents";
import { KIT } from "../../src/features/room-view/ui/scene/accentKit";
import { furnitureParts } from "../../src/features/room-view/ui/scene/furniture";
import { frostedShade } from "../../src/features/room-view/ui/scene/glow";
import { lampFixture } from "../../src/features/room-view/ui/scene/lamps";
import { device } from "../../src/features/room-view/ui/scene/devices";
import { look } from "../../src/features/room-view/ui/scene/looks";
import type { Part } from "../../src/features/room-view/ui/scene/parts";
import type { LampFamily } from "../../src/features/room-view/model/lampFamily";
import { isDevice } from "../../src/features/room-view/model/deviceLooks";
import { isLook } from "../../src/features/room-view/model/lampLooks";
import { FURNITURE_CATALOGUE, FURNITURE_VARIANTS, type FurnitureType, type FurnitureVariant } from "../../src/shared/contracts/roomMap";

export interface Pictured {
  name: string;
  type: FurnitureType;
  variant: FurnitureVariant;
}

/** A monitor is the screen's to pick, not the furniture's. */
export const PICTURED: readonly Pictured[] = (Object.keys(FURNITURE_CATALOGUE) as FurnitureType[]).flatMap((type) =>
  FURNITURE_CATALOGUE[type].variants.filter((variant) => variant !== FURNITURE_VARIANTS.MONITOR).map((variant) => ({ name: `${type}-${variant}`, type, variant })),
);

/** Alone and at its own size, in the colour it is added in. */
export function partsOf({ type, variant }: Pictured): Part[] {
  const { piece, model } = furnitureTile(type, variant);
  // A desk read alone has a screen on it; a wardrobe's bare top is a cupboard's.
  return furnitureParts(piece, variant === FURNITURE_VARIANTS.DESK ? { kind: "desk", screenX: 0 } : model, accents);
}

/** Vertices, the box in metres and the mean colour, to two places. */
export type Shape = readonly [points: number, width: number, height: number, depth: number, red: number, green: number, blue: number];

/** The room each lamp is drawn in, and how high it is. */
export const LAMP_ROOM_M = { width: 6, depth: 4, height: 2.4 };

/** Where each lamp is drawn: its height, how far it is off the wall behind it, and the way one is turned whose lit
 *  side would be away from the camera. */
const LAMP_PLACE: Readonly<Record<LampFamily, readonly [height: number, off: number, facing?: number]>> = {
  floorLamp: [1.45, 0.45],
  signe: [0.7, 0.3, 88],
  playBar: [0.13, 0.2, 88],
  wallWasher: [0.13, 0.2, 88],
  tableLamp: [0.35, 0.4],
  glowColumn: [0.12, 0.4],
  go: [0.07, 0.4],
  iris: [0.1, 0.35, 88],
  bloom: [0.07, 0.35, 88],
  pendant: [1.7, 1],
  ceiling: [2.4, 1],
  ceilingPanel: [2.4, 1],
  spot: [2.2, 0.6, 88],
  wall: [1.3, 0],
  hexPanels: [1.3, 0],
  squarePanels: [1.3, 0],
  trianglePanels: [1.3, 0],
  lightLines: [1.3, 0],
  neonRope: [1.3, 0],
  lightstrip: [1.3, 0.03],
  tube: [1.3, 0.12],
  bulb: [2.4, 1],
  headset: [0.07, 0.4],
  headsetStand: [0.07, 0.4],
  keyboard: [0.07, 0.4],
  keyboardCompact: [0.07, 0.4],
  keypad: [0.07, 0.4],
  mouse: [0.07, 0.4],
  mousePad: [0.07, 0.4],
  gamepad: [0.07, 0.4],
  wheel: [0.07, 0.4],
  speakers: [0.07, 0.25],
  microphone: [0.07, 0.4],
  laptop: [0.07, 0.4],
  pcTower: [0.07, 0.4],
  pcShowcase: [0.07, 0.4],
  gamingChair: [0.07, 0.6, 205],
  deskDevice: [0.07, 0.4],
};
export const lampPlace = (family: LampFamily) => LAMP_PLACE[family];

function lampParts(family: LampFamily): Part[] {
  const [y, wall] = lampPlace(family);
  const { height: ceiling } = LAMP_ROOM_M;
  if (isLook(family) || isDevice(family)) {
    const { body, zones } = isDevice(family) ? device(KIT, family, { surface: 0, variant: 0 }) : look(KIT, family, { y, surface: 0, ceiling, wall });
    return [...body, ...zones.flat()];
  }
  const { body, glow } = lampFixture(family, { x: 0, y, z: 0 }, 0, ceiling);
  return [...body, frostedShade(glow)];
}
export const lampShape = (family: LampFamily): Shape => shapeOfParts(lampParts(family));
export const shapeOf = (pictured: Pictured): Shape => shapeOfParts(partsOf(pictured));

function shapeOfParts(parts: readonly Part[]): Shape {
  const colour = new Color();
  const tint = [0, 0, 0];
  const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  let points = 0;
  for (const { geometry, color } of parts) {
    const at = geometry.getAttribute("position");
    points += at.count;
    colour.set(color).toArray().forEach((part, i) => (tint[i]! += part * at.count));
    for (let i = 0; i < at.count; i++) {
      [at.getX(i), at.getY(i), at.getZ(i)].forEach((value, axis) => {
        low[axis] = Math.min(low[axis]!, value);
        high[axis] = Math.max(high[axis]!, value);
      });
    }
    geometry.dispose();
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  const [width, height, depth] = high.map((most, axis) => round(most - low[axis]!)) as [number, number, number];
  const [red, green, blue] = tint.map((sum) => round(sum / points)) as [number, number, number];
  return [points, width, height, depth, red, green, blue];
}
