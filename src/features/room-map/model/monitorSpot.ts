// Where one more monitor fits on a desk: beside those that stand there, clear of what else does.
import { coveredPieces, coveredRects } from "@/features/room-view/model/deskPlan";
import { baseOf, classifyFurniture, drawnTop, type FurnitureModel, type MonitorModel } from "@/features/room-view/model/furnitureModel";
import { DEVICE_SIZE, type DeviceLook, isDevice } from "@/features/room-view/model/deviceLooks";
import { MONITOR_SETBACK, screenHold, standsIn } from "@/features/room-view/model/screenHold";
import { FOLLOWED } from "@/features/room-view/model/sharedStand";
import { type FurniturePlacement, resolveFurnitureType, resolveHueFacing, resolveHueFixture, resolveRoomFootprint, resolveScreenRotation, type RoomCorner, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { MONITOR_SIZE, type NewPiece } from "./furnitureKinds";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { everySegment } from "./hueLamps";
import { lightHeightMetres } from "./lightSeat";
import { furnitureObjectId } from "./objectId";
import { outsideOutline } from "./roomFootprint";

/** Between two panels, and how far the new one is turned in toward who sits there. */
const APART = 0.02;
const TURNED_IN = 20;
/** Its middle is on the desk by this much: the panel may reach past the end, as on a real 1.40 m desk. */
const IN_FROM_EDGE = 0.1;
const CLEAR = 0.02;
const LAMP = 0.08;
/** Half of what a foot takes up, along the panel and out of it. */
export const FOOT = [0.125, 0.09] as const;
const STEP = 0.1;
const TRIAL = "trial-monitor";

const mm = (v: number) => Math.round(v * 1000) / 1000;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** A panel on the plan by its middle: `rotation` 180 faces the room from the TV wall. */
interface Stood extends RoomCorner {
  width: number;
  rotation: number;
}

/** Something in the way, `low` to `high` over the floor. */
export interface Taken extends RoomCorner {
  hw: number;
  hd: number;
  rotation: number;
  low: number;
  high: number;
  /** A light that is one of the things on a desk, by its look. */
  device?: DeviceLook;
  /** A monitor's foot, which stands on a mat as well as beside it. */
  foot?: true;
}

/** Toward the right hand of who looks at a screen turned so. */
const rightOf = (rotation: number): RoomCorner => ({ x: -Math.cos(radians(rotation)), y: -Math.sin(radians(rotation)) });

/** Beside `by` on that hand of its sitter, its near end at the other's and its far end toward them. */
function beside(by: Stood, side: 1 | -1, width: number): Stood {
  const rotation = (((by.rotation + side * TURNED_IN) % 360) + 360) % 360;
  const [out, along] = [rightOf(by.rotation), rightOf(rotation)];
  const [far, half] = [side * (by.width / 2 + APART), (side * width) / 2];
  return { x: by.x + out.x * far + along.x * half, y: by.y + out.y * far + along.y * half, width, rotation };
}

export const over = (at: RoomCorner, taken: Taken, by: number): boolean => {
  const a = radians(taken.rotation);
  const [dx, dy] = [at.x - taken.x, at.y - taken.y];
  return Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) < taken.hw + by && Math.abs(dy * Math.cos(a) - dx * Math.sin(a)) < taken.hd + by;
};

/** Points along the panel, and at its foot's corners. */
const along = ({ x, y, width, rotation }: Stood): RoomCorner[] => Array.from({ length: 13 }, (_, i) => ({ x: x + rightOf(rotation).x * width * (i / 12 - 0.5), y: y + rightOf(rotation).y * width * (i / 12 - 0.5) }));
const foot = ({ x, y, width, rotation }: Stood): RoomCorner[] => {
  const right = rightOf(rotation);
  const half = Math.min(FOOT[0], width * 0.21);
  return [[-1, -1], [-1, 1], [1, -1], [1, 1], [0, 0]].map(([w, d]) => ({ x: x + right.x * half * w! - right.y * FOOT[1] * d!, y: y + right.y * half * w! + right.x * FOOT[1] * d! }));
};

/** A monitor as what is in the way: its foot, and its panel over it. */
const monitorTaken = (at: Stood, base: number, mount: number, tall: number): Taken[] => [
  { ...at, hw: at.width / 2, hd: 0.03, low: mount - tall / 2, high: mount + tall / 2 },
  { ...at, hw: Math.min(FOOT[0], at.width * 0.21), hd: FOOT[1], low: base, high: mount, foot: true },
];

const middleOf = (f: { x: number; y: number; width: number; height: number }): RoomCorner => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 });
const stoodAs = (f: FurniturePlacement): Stood => ({ ...middleOf(f), width: f.width, rotation: f.rotation ?? 0 });

export function takenIn(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>, desk: FurniturePlacement | null): Taken[] {
  const { widthMeters, depthMeters } = config.dimensions;
  const screen = screenHold(config, models);
  return [
    ...config.furniture.filter((f) => f !== desk && resolveFurnitureType(f.type) !== "rug").flatMap((f): Taken[] => {
      const model = models.get(f.id)!;
      const base = baseOf(model);
      if (model.kind === "monitor") return monitorTaken(stoodAs(f), base, base + model.mount, model.tall);
      return coveredPieces(f).map((part) => ({ ...middleOf(part), hw: part.width / 2, hd: part.height / 2, rotation: part.rotation ?? 0, low: base, high: base + drawnTop(f, model) }));
    }),
    ...(screen ? monitorTaken({ x: screen.x, y: screen.y, width: screen.width, rotation: resolveScreenRotation(config.tvAnchor!) }, screen.support, screen.mount, screen.height) : []),
    ...everySegment(config).map((channel): Taken => {
      const height = lightHeightMetres(channel, config);
      const look = resolveHueFixture(channel);
      if (look && isDevice(look)) {
        const size = DEVICE_SIZE[look];
        // Its foot is what it stands on, a few centimetres under the height it is kept at.
        return { ...hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters), hw: size.width / 2, hd: size.depth / 2, rotation: resolveHueFacing(channel) ?? 0, low: height - 0.03, high: height - 0.03 + size.height, device: look };
      }
      return { ...hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters), hw: LAMP, hd: LAMP, rotation: 0, low: height - LAMP, high: height + LAMP };
    }),
  ];
}

/** The first of `spots` where `own`, a monitor by all but its place, stands on `desk` clear of everything; with none,
 *  on whatever is under it there. */
function fitted<T extends NewPiece>(config: RoomMapConfig, desk: FurniturePlacement | null, own: T, spots: readonly Stood[]): T | null {
  const models = classifyFurniture(config);
  const taken = takenIn(config, models, desk);
  const outline = resolveRoomFootprint(config);
  const onTop = ({ x, y }: RoomCorner, on: FurniturePlacement) => {
    const a = radians(on.rotation ?? 0);
    const [dx, dy] = [x - middleOf(on).x, y - middleOf(on).y];
    const [lx, ly] = [dx * Math.cos(a) + dy * Math.sin(a), dy * Math.cos(a) - dx * Math.sin(a)];
    return coveredRects(on).some((r) => Math.abs(lx - r.x) <= r.hw - IN_FROM_EDGE + 1e-6 && Math.abs(ly - r.y) <= r.hd - IN_FROM_EDGE + 1e-6);
  };
  for (const at of spots) {
    const piece = { ...own, x: mm(at.x - own.width / 2), y: mm(at.y - own.height / 2), rotation: at.rotation };
    const model = classifyFurniture({ ...config, furniture: [...config.furniture, { ...piece, id: TRIAL }] }).get(TRIAL);
    if (model?.kind !== "monitor" || (desk && (model.on !== furnitureObjectId(desk.id) || !onTop(at, desk)))) continue;
    const panel = along(at);
    if (panel.some(({ x, y }) => x < 0 || y < 0 || x > config.dimensions.widthMeters || y > config.dimensions.depthMeters || outsideOutline(x, y, outline))) continue;
    const mount = model.base + model.mount;
    const meets = (points: readonly RoomCorner[], low: number, high: number) => taken.some((t) => t.low < high - 0.01 && t.high > low + 0.01 && points.some((point) => over(point, t, CLEAR / 2)));
    if (meets(panel, mount - model.tall / 2, mount + model.tall / 2) || meets(foot(at), model.base, model.base + 0.05)) continue;
    return piece;
  }
  return null;
}

const SIDES = [1, -1] as const;

/** The followed monitor where it is on that desk, as drawn; a wall's TV or one on another desk is none. */
function followedOn(config: RoomMapConfig, desk: FurniturePlacement): (Stood & { mount: number }) | null {
  const hold = screenHold(config);
  return hold?.desk?.id === desk.id ? { x: hold.x, y: hold.y, width: hold.width, rotation: resolveScreenRotation(config.tvAnchor!), mount: hold.mount } : null;
}

const othersOn = (config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>, desk: FurniturePlacement) =>
  config.furniture.flatMap((item) => {
    const model = models.get(item.id);
    return model?.kind === "monitor" && model.on === furnitureObjectId(desk.id) ? [{ item, model }] : [];
  });

/**
 * A new monitor on `desk`: beside the followed one, or the first that stands there, on the sitter's right and then on
 * their left; on a desk with none at the back of its run, as near the middle as it is free. Null with no such place.
 */
export function monitorOn(config: RoomMapConfig, desk: FurniturePlacement): NewPiece | null {
  const models = classifyFurniture(config);
  const own: NewPiece = { type: "other", variant: "monitor", x: 0, y: 0, width: MONITOR_SIZE.width, height: MONITOR_SIZE.depth };
  const tall = (own.width * 9) / 16;
  const followed = followedOn(config, desk);
  const [other] = othersOn(config, models, desk);
  const by = followed ?? (other && stoodAs(other.item));
  if (by) {
    const topMeters = followed ? levelWith(config, desk, models, followed.mount, tall) : other!.item.topMeters !== undefined ? mm(other!.model.mount + tall / 2) : undefined;
    // The arm that is free on the stand it comes beside is for it.
    const pole = standsIn(config, models).get(followed ? FOLLOWED : other!.item.id);
    const screenStyle = pole?.other === null ? (followed ? config.tvAnchor!.screenStyle : other!.item.screenStyle) : undefined;
    return fitted(config, desk, { ...own, ...(topMeters !== undefined && { topMeters }), ...(screenStyle && { screenStyle }) }, SIDES.map((side) => beside(by, side, own.width)));
  }
  const run = coveredRects(desk)[0]!;
  const a = radians(desk.rotation ?? 0);
  const back = run.y - run.hd + Math.min(MONITOR_SETBACK, run.hd);
  const outs = Array.from({ length: Math.floor(run.hw / STEP) + 1 }, (_, i) => i * STEP).flatMap((out) => (out === 0 ? [0] : [out, -out]));
  return fitted(config, desk, own, outs.map((out) => {
    const lx = run.x + out;
    return { x: middleOf(desk).x + lx * Math.cos(a) - back * Math.sin(a), y: middleOf(desk).y + lx * Math.sin(a) + back * Math.cos(a), width: own.width, rotation: ((desk.rotation ?? 0) + 180) % 360 };
  }));
}

/** The upper edge that puts a panel's middle level with a followed one that was given a height of its own. */
function levelWith(config: RoomMapConfig, desk: FurniturePlacement, models: ReadonlyMap<string, FurnitureModel>, mount: number, tall: number): number | undefined {
  const model = models.get(desk.id);
  return config.tvAnchor?.mountHeightMeters == null || !model ? undefined : mm(mount - drawnTop(desk, model) + tall / 2);
}

/** How many places along its own line a copy looks for on each side, past the copies that are there. */
const PLACES = 8;

/** A copy of a monitor: on a desk beside it, else beside the others there, and null where the desk has no place. On
 *  anything else, a wall or the floor it goes along the line of its panel, by its width, and stays on its cabinet where
 *  that has room; `undefined` where the room has no such place. */
export function monitorCopy(config: RoomMapConfig, src: FurniturePlacement, id: string): FurniturePlacement | null | undefined {
  const models = classifyFurniture(config);
  const model = models.get(src.id) as MonitorModel;
  const under = config.furniture.find((f) => furnitureObjectId(f.id) === model.on) ?? null;
  if (!under || models.get(under.id)?.kind !== "desk") {
    const own = stoodAs(src);
    const right = rightOf(own.rotation);
    const line = Array.from({ length: PLACES }, (_, i) => (i + 1) * (src.width + APART)).flatMap((far) => SIDES.map((side): Stood => ({ ...own, x: own.x + right.x * side * far, y: own.y + right.y * side * far })));
    const copy = { ...src, id };
    return (under && fitted(config, under, copy, line)) ?? fitted(config, null, copy, line) ?? undefined;
  }
  const followed = followedOn(config, under);
  const by = [stoodAs(src), ...(followed ? [followed] : []), ...othersOn(config, models, under).map(({ item }) => stoodAs(item)).filter((at) => at.x !== middleOf(src).x || at.y !== middleOf(src).y)];
  return fitted(config, under, { ...src, id }, by.flatMap((at) => SIDES.map((side) => beside(at, side, src.width))));
}
