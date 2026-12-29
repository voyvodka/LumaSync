// Where a device goes by itself: before the monitor on the desk as somebody lays it out, a computer's case and a chair on
// the floor beside it and in front, and the free floor in a room without a desk.
import { coveredRects } from "@/features/room-view/model/deskPlan";
import { DEVICE_SIZE, type DeviceLook, isDevice } from "@/features/room-view/model/deviceLooks";
import { classifyFurniture, type FurnitureModel } from "@/features/room-view/model/furnitureModel";
import { screenHold } from "@/features/room-view/model/screenHold";
import { type FurniturePlacement, type HueChannelPlacement, resolveHueFixture, resolveRoomFootprint, resolveScreenRotation, type RoomCorner, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { moveHueChannelToWorld, planMetresToHue } from "./hueChannelPosition";
import { hasOwnKeys, isTyped } from "./deskKeys";
import { floorSpot } from "./floorSpot";
import { atHeightMetres, lampTopOf } from "./lightSeat";
import { over, takenIn, type Taken } from "./monitorSpot";
import { outsideOutline } from "./roomFootprint";

export interface DeviceSpot extends RoomCorner {
  /** Of its middle over the floor, in metres. */
  height: number;
  /** The way its back is turned, as `HueChannelPlacement.facing`. */
  facing: number;
}

/** A device's height is kept this far over what it stands on, which is well within what counts as standing there. */
const FOOT_M = 0.03;
/** From the desk's front edge to a keyboard, for the wrists. */
const WRISTS = 0.08;
const EDGE = 0.02;
const GAP = 0.03;
const STEP = 0.05;
/** What lies in the middle of a desk with nothing said of it, which goes when a keyboard of the user's comes. */
const OWN_KEYS = { hw: 0.32, hd: 0.09 } as const;

/** What lies on the pad that is under them both. */
const ON_PAD: ReadonlySet<string> = new Set<DeviceLook>(["keyboard", "keyboardCompact", "keypad", "mouse"]);
const ON_FLOOR: ReadonlySet<string> = new Set<DeviceLook>(["pcTower", "pcShowcase", "gamingChair"]);

const radians = (degrees: number) => (degrees * Math.PI) / 180;
const upTo360 = (degrees: number) => ((degrees % 360) + 360) % 360;
const deviceOf = (light: HueChannelPlacement) => {
  const look = resolveHueFixture(light);
  return look && isDevice(look) ? look : null;
};

function deskOf(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>): FurniturePlacement | null {
  return screenHold(config, models)?.desk ?? config.furniture.find((f) => models.get(f.id)?.kind === "desk") ?? null;
}

type Local = readonly [right: number, near: number];

export function deviceSpot(config: RoomMapConfig, look: DeviceLook, self?: HueChannelPlacement): DeviceSpot {
  const { width, depth, height } = DEVICE_SIZE[look];
  const models = classifyFurniture(config);
  const others = self ? { ...config, hueChannels: config.hueChannels.filter((light) => light.channelIndex !== self.channelIndex) } : config;
  const outline = resolveRoomFootprint(config);
  const { widthMeters, depthMeters } = config.dimensions;
  const desk = deskOf(config, models);
  const everything = takenIn(others, models, desk);
  const onFloor = (): DeviceSpot => {
    const around = [...config.furniture.filter((piece) => piece.type !== "rug"), ...(config.tvAnchor ? [config.tvAnchor] : [])];
    const lights = everything.filter((one) => one.device && one.low < height).map((one, i) => ({ id: `device-${i}`, type: "other" as const, x: one.x - one.hw, y: one.y - one.hd, width: one.hw * 2, height: one.hd * 2 }));
    const { x, y } = floorSpot(config, width, depth, [...around, ...lights]);
    return { x: x + width / 2, y: y + depth / 2, height: FOOT_M, facing: 0 };
  };
  if (!desk) return onFloor();

  // The desk as its owner has it before them: `right` along it and `near` toward them, from the middle of its run.
  const hold = screenHold(config, models);
  const screen = hold?.desk?.id === desk.id ? hold : null;
  const own = desk.rotation ?? 0;
  const seen = screen ? Math.cos(radians(resolveScreenRotation(config.tvAnchor!) + 180 - own)) : 1;
  const facing = upTo360(seen < 0 ? own + 180 : own);
  const [c, s] = [Math.cos(radians(facing)), Math.sin(radians(facing))];
  const run = coveredRects(desk)[0]!;
  const middle = { x: desk.x + desk.width / 2, y: desk.y + desk.height / 2 };
  const flip = seen < 0 ? -1 : 1;
  const [ru, rv] = [run.x * flip, run.y * flip];
  const plan = ([u, v]: Local): RoomCorner => ({ x: middle.x + (u + ru) * c - (v + rv) * s, y: middle.y + (u + ru) * s + (v + rv) * c });
  const local = (at: RoomCorner): Local => {
    const [dx, dy] = [at.x - middle.x, at.y - middle.y];
    return [dx * c + dy * s - ru, dy * c - dx * s - rv];
  };
  const [hw, hd] = [run.hw, run.hd];
  const top = lampTopOf(desk, models) ?? 0;
  const [su, sv] = screen ? local(screen) : ([0, -hd + 0.2] as const);
  const half = (screen?.width ?? 0.6) / 2;

  const skips = (one: Taken) => (look === "mousePad" && (one.foot === true || ON_PAD.has(one.device ?? ""))) || (one.device === "mousePad" && ON_PAD.has(look));
  const taken = everything.filter((one) => !skips(one));
  if (screen && !isTyped(look) && look !== "mouse" && !hasOwnKeys(others, desk)) {
    taken.push({ ...plan([su, 0]), ...OWN_KEYS, rotation: facing, low: top, high: top + 0.05 });
  }
  /** Free all over, with a finger's room round it. A pair of speakers is free where each of them is. */
  const isFree = (at: Local, base: number): boolean => {
    const boxes: readonly (readonly [number, number, number])[] = look === "speakers" ? [-1, 1].map((side) => [side * Math.max(half + 0.1, 0.42), 0.055, depth / 2] as const) : [[0, width / 2, depth / 2]];
    return boxes.every(([off, w, d]) => {
      const points = Array.from({ length: 35 }, (_, i) => plan([at[0] + off + w * ((i % 7) / 3 - 1), at[1] + d * (Math.floor(i / 7) / 2 - 1)]));
      if (points.some(({ x, y }) => x < 0 || y < 0 || x > widthMeters || y > depthMeters || outsideOutline(x, y, outline))) return false;
      return !taken.some((one) => one.low < base + height - 0.002 && one.high > base + 0.002 && points.some((point) => over(point, one, GAP / 2)));
    });
  };
  const put = (at: Local, base: number): DeviceSpot => ({ ...plan(at), height: base + FOOT_M, facing });
  const first = (spots: readonly Local[], base: number): DeviceSpot | null => {
    const at = spots.find((one) => isFree(one, base));
    return at ? put(at, base) : null;
  };

  /** The desk's own places from the one wanted outward, all of the thing on it. */
  const onDesk = (wanted: Local): DeviceSpot | null => {
    const wide = look === "speakers" ? Math.max(half + 0.1, 0.42) + 0.055 : width / 2;
    const [mu, mv] = [hw - wide - EDGE, hd - depth / 2 - EDGE];
    if (mu < 0 || mv < 0) return null;
    const spots: Local[] = [[Math.min(Math.max(wanted[0], -mu), mu), Math.min(Math.max(wanted[1], -mv), mv)]];
    for (let u = -mu; u <= mu + 1e-9; u += STEP) for (let v = -mv; v <= mv + 1e-9; v += STEP) spots.push([u, v]);
    const far = ([u, v]: Local) => Math.hypot(u - wanted[0], (v - wanted[1]) * 1.4);
    return first(spots.sort((a, b) => far(a) - far(b)), top);
  };

  const near = hd - WRISTS;
  const keys = near - DEVICE_SIZE.keyboard.depth / 2;
  if (ON_FLOOR.has(look)) {
    const beside = hw + width / 2 + 0.06;
    // In front, and with somebody's chair there already beside that.
    const seats = [0, 0.75, -0.75, 1.5, -1.5].flatMap((u) => [0.2, 0.45].map((v): Local => [su + u, hd + v]));
    const sides = [1, -1].flatMap((side) => [0, -0.1, 0.1].map((v): Local => [side * beside, v]));
    return first(look === "gamingChair" ? seats : sides, 0) ?? (look === "gamingChair" ? null : onDesk([hw, 0])) ?? onFloor();
  }
  const side = half + 0.12;
  const WANTED: Readonly<Record<Exclude<DeviceLook, "pcTower" | "pcShowcase" | "gamingChair">, Local>> = {
    keyboard: [su, keys],
    keyboardCompact: [su, keys],
    mouse: [su + 0.31, keys],
    mousePad: [su + 0.09, near - DEVICE_SIZE.mousePad.depth / 2 + 0.06],
    keypad: [su - 0.31, keys],
    laptop: screen ? [su - side - 0.2, 0] : [0, 0],
    speakers: [su, sv + 0.02],
    headset: [su + side + 0.12, 0],
    headsetStand: [su + side + 0.12, sv],
    microphone: [su - side, sv + 0.12],
    gamepad: [su + side + 0.1, keys],
    wheel: [su, hd - depth / 2],
    deskDevice: [su - side - 0.05, sv + 0.24],
  };
  return onDesk(WANTED[look as keyof typeof WANTED]) ?? onFloor();
}

/** A light of the room that was just made a device, in that one's own place. */
export function putInPlace(config: RoomMapConfig, light: HueChannelPlacement): HueChannelPlacement {
  const look = deviceOf(light);
  if (!look) return light;
  const spot = deviceSpot(config, look, light);
  const { x, y } = planMetresToHue(spot.x, spot.y, config.dimensions.widthMeters, config.dimensions.depthMeters);
  return { ...atHeightMetres(moveHueChannelToWorld(light, config.zones, x, y), config, spot.height), facing: spot.facing };
}
