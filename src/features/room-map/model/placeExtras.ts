// Where the library puts a computer and speakers, which belong by a screen rather than in the middle of a
// room, and a picture, which belongs on a wall. In the library's own chunk: nothing else asks.
import { coveredPieces, deskPlan, deskStand } from "@/features/room-view/model/deskPlan";
import { baseOf, classifyFurniture, drawnTop, modelTop, SPEAKER_HEIGHT } from "@/features/room-view/model/furnitureModel";
import { turnedAbout } from "@/features/room-view/model/screenFrame";
import { type ScreenHold, screenHold } from "@/features/room-view/model/screenHold";
import { DESK_LEGS, type FurniturePlacement, type RoomCorner, resolveDeskStyle, resolveFurnitureType, resolveRoomFootprint, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { type Extra, EXTRA_SIZE, extraAt, type NewPiece } from "./furnitureKinds";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { everySegment } from "./hueLamps";
import { lightHeightMetres } from "./lightSeat";
import { furnitureObjectId } from "./objectId";
import { floorSpot } from "./floorSpot";
import { openingPlaced } from "./makeWay";
import { coveredHalf } from "./pieceGeometry";
import { outsideOutline } from "./roomFootprint";
import { pointOn } from "./roomStructures";
import { freeParts, LEAST_OPENING_M, type Opening, type Unplaced, wallOf } from "./openings";
import type { NewPicture, NewWallItem } from "./wallItems";
import { freeWallSpot, openingHanging } from "./wallSpace";

/** Between the screen's edge and a speaker, and how far out one is moved to clear what stands there. */
const BESIDE = 0.06;
const STEP = 0.02;
const FURTHEST = 0.7;
/** A speaker's middle off the TV wall. */
const OFF_WALL = 0.12;
/** What a small lamp takes up around its middle. */
const LAMP_REACH = 0.07;
/** From a desk's end to the middle of a computer beside its leg. */
const FROM_END = 0.25;
const SHORTEST_DESK = 0.8;
/** At a wing it stands by that one's inner edge: right in the corner it was out of sight and of reach. */
const IN_WING = 0.08;
/** Off the board that closes the back of a desk with a chest or one on the wall. */
const OFF_BOARD = 0.06;

const TRIAL = "trial";

const readWith = (config: RoomMapConfig, piece: NewPiece) => {
  const trial: FurniturePlacement = { ...piece, id: TRIAL };
  return classifyFurniture({ ...config, furniture: [...config.furniture, trial] });
};

/** What a speaker with its middle there stands on. */
const seatAt = (config: RoomMapConfig, x: number, y: number): string | null => {
  const model = readWith(config, middled("speaker", x, y)).get(TRIAL);
  return model?.kind === "speaker" ? model.on : null;
};

/** How `piece` would stand there, or null where something else already does. */
function standing(config: RoomMapConfig, piece: NewPiece): { base: number; on: string | null; under: string | null } | null {
  const models = readWith(config, piece);
  const model = models.get(TRIAL)!;
  if (!("base" in model) || model.kind === "box" || model.kind === "plant" || model.kind === "mirror") return null;
  const { hx, hy } = coveredHalf({ w: piece.width, h: piece.height, r: piece.rotation ?? 0 });
  const [cx, cy] = [piece.x + piece.width / 2, piece.y + piece.height / 2];
  const outline = resolveRoomFootprint(config);
  if ([-hx, hx].some((dx) => [-hy, hy].some((dy) => cx + dx < 0 || cy + dy < 0 || outsideOutline(cx + dx, cy + dy, outline)))) return null;
  const under = model.kind === "computer" ? model.under : null;
  const top = model.base + modelTop(model);
  for (const f of config.furniture.flatMap(coveredPieces)) {
    const other = models.get(f.id);
    if (!other || other.kind === "rug" || furnitureObjectId(f.id) === model.on || furnitureObjectId(f.id) === under) continue;
    const half = coveredHalf({ w: f.width, h: f.height, r: f.rotation ?? 0 });
    const beside = Math.abs(f.x + f.width / 2 - cx) >= half.hx + hx || Math.abs(f.y + f.height / 2 - cy) >= half.hy + hy;
    const floor = baseOf(other);
    if (!beside && floor < top - 0.01 && floor + drawnTop(f, other) > model.base + 0.01) return null;
  }
  return { base: model.base, on: model.on, under };
}

function clearOfLamps(config: RoomMapConfig, x: number, y: number, base: number): boolean {
  const { widthMeters, depthMeters } = config.dimensions;
  const { width, depth } = EXTRA_SIZE.speaker;
  return everySegment(config).every((channel) => {
    const at = hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters);
    const height = lightHeightMetres(channel, config);
    const beside = Math.abs(at.x - x) >= width / 2 + LAMP_REACH || Math.abs(at.y - y) >= depth / 2 + LAMP_REACH;
    return beside || height < base - LAMP_REACH || height > base + SPEAKER_HEIGHT + LAMP_REACH;
  });
}

const middled = (variant: Extra, x: number, y: number): NewPiece => {
  const { width, depth } = EXTRA_SIZE[variant];
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  return extraAt(variant, { x: mm(x - width / 2), y: mm(y - depth / 2) });
};

/** The free floor nearest the room's middle, as any other new piece. */
function onFloor(config: RoomMapConfig, variant: Extra): NewPiece {
  const { width, depth } = EXTRA_SIZE[variant];
  const around = [...config.furniture.filter((f) => resolveFurnitureType(f.type) !== "rug").flatMap(coveredPieces), ...(config.tvAnchor ? [config.tvAnchor] : [])];
  return extraAt(variant, floorSpot(config, width, depth, around));
}

/** How far the screens on the followed one's top reach, past a second monitor beside it, as the screen has it. */
function screensReach(config: RoomMapConfig, hold: ScreenHold): { left: number; right: number; more: boolean } {
  const reach = { left: hold.x - hold.width / 2, right: hold.x + hold.width / 2, more: false };
  const models = classifyFurniture(config);
  for (const f of config.furniture) {
    const model = models.get(f.id);
    if (model?.kind !== "monitor" || Math.abs(model.base - hold.support) > 0.05 || (hold.desk && model.on !== furnitureObjectId(hold.desk.id))) continue;
    const half = Math.abs(Math.cos((((f.rotation ?? 0) - (hold.turn ?? 0)) * Math.PI) / 180) * f.width) / 2;
    const { x } = turnedAbout({ x: hold.x, y: hold.y }, -(hold.turn ?? 0))({ x: f.x + f.width / 2, y: f.y + f.height / 2 });
    Object.assign(reach, { left: Math.min(reach.left, x - half), right: Math.max(reach.right, x + half), more: true });
  }
  return reach;
}

/** One on each side of the screen, alike where two places match, on the top the screen stands over; where that
 *  has room for neither, on what is beside it. With another monitor there each is past the last on its side, and both
 *  are beside the desk where one has no place on it. With no screen, one on the floor. */
export function placeSpeakers(config: RoomMapConfig): NewPiece[] {
  const hold = screenHold(config);
  if (hold) {
    const { width, depth } = EXTRA_SIZE.speaker;
    const { left: first, right: last, more } = screensReach(config, hold);
    const from = BESIDE + width / 2;
    // Left and right are the screen's own, and before it is where it faces.
    const { turn = 0 } = hold;
    const onPlan = turnedAbout({ x: hold.x, y: hold.y }, turn);
    const back = turn === 0 ? Math.max(hold.y, OFF_WALL) : hold.y + Math.max(OFF_WALL - hold.toWall, 0);
    // Beside the screen, or before a light that leaves no room there.
    const rows = [back, back + depth / 2 + LAMP_REACH + STEP, back + depth + STEP];
    const outs = Array.from({ length: Math.round(FURTHEST / STEP) + 1 }, (_, i) => from + i * STEP);
    const stand = (side: number, out: number, y: number, onItsTop: boolean): NewPiece | null => {
      const at = onPlan({ x: (side < 0 ? first : last) + side * out, y });
      const piece = turn === 0 ? middled("speaker", at.x, at.y) : { ...middled("speaker", at.x, at.y), rotation: (180 + turn + 360) % 360 };
      const stands = standing(config, piece);
      if (!stands || (onItsTop && Math.abs(stands.base - hold.support) > 0.05) || !clearOfLamps(config, at.x, at.y, stands.base)) return null;
      // All of it on that top, not over its edge.
      const whole = [-1, 1].every((sx) => [-1, 1].every((sy) => {
        const corner = turnedAbout(at, turn)({ x: at.x + (sx * width) / 2, y: at.y + (sy * depth) / 2 });
        return seatAt(config, corner.x, corner.y) === stands.on;
      }));
      return whole ? piece : null;
    };
    const alone = (side: number, onItsTop: boolean) => {
      for (const y of rows) {
        for (const out of outs) {
          const piece = stand(side, out, y, onItsTop);
          if (piece) return [piece];
        }
      }
      return [];
    };
    const pair = (onItsTop: boolean, level = false) => {
      // Nearest first, and a row forward sooner than a step further out.
      for (const out of outs) {
        for (const y of rows) {
          const left = stand(-1, out, y, onItsTop);
          const right = left && stand(1, out, y, onItsTop);
          if (right && (!level || standing(config, left)?.base === standing(config, right)?.base)) return [left, right];
        }
      }
      return [];
    };
    for (const onItsTop of [true, false]) {
      const both = pair(onItsTop);
      if (both.length > 0) return both;
      const beside = onItsTop && more ? pair(false, true) : [];
      if (beside.length > 0) return beside;
      const placed = [...alone(-1, onItsTop), ...alone(1, onItsTop)];
      if (placed.length > 0) return placed;
    }
  }
  return [onFloor(config, "speaker")];
}

/** On a desk or a table before who sits there, beside its screen where that leaves room; else on the floor. */
export function placeLaptop(config: RoomMapConfig): NewPiece {
  const hold = screenHold(config);
  const { width, depth } = EXTRA_SIZE.laptop;
  const models = classifyFurniture(config);
  const tops = config.furniture.filter((f) => models.get(f.id)?.kind === "desk" || models.get(f.id)?.kind === "diningTable" || models.get(f.id)?.kind === "coffeeTable");
  tops.sort((a, b) => Number(b === hold?.desk) - Number(a === hold?.desk));
  for (const top of tops) {
    const turn = top.rotation ?? 0;
    const a = (turn * Math.PI) / 180;
    const { runD } = deskPlan(top.width, top.height, resolveDeskStyle(top)?.shape);
    // On the run along the back of an L, not over its open corner.
    const run = models.get(top.id)?.kind === "desk" ? runD : top.height;
    const half = top.width / 2 - width / 2 - BESIDE;
    const outs = Array.from({ length: Math.max(Math.floor(half / 0.05), 0) + 1 }, (_, i) => i * 0.05).flatMap((out) => (out === 0 ? [0] : [out, -out]));
    for (const out of outs) {
      const deep = run / 2 - top.height / 2;
      const [x, y] = [top.x + top.width / 2 + out * Math.cos(a) - deep * Math.sin(a), top.y + top.height / 2 + out * Math.sin(a) + deep * Math.cos(a)];
      if (hold?.desk === top && Math.hypot(x - hold.x, y - hold.y) < (hold.width + width) / 2 + BESIDE) continue;
      const piece = { ...middled("laptop", x, y), rotation: (turn + 180) % 360 };
      if (standing(config, piece)?.on === furnitureObjectId(top.id) && clearOfLamps(config, x, y, models.get(top.id) ? drawnTop(top, models.get(top.id)!) : 0)) return piece;
    }
  }
  return extraAt("laptop", floorSpot(config, width, depth, config.furniture));
}

/** Under the end of the screen's desk that is free, the right one first as the sitter has it; else on the floor. */
export function placeComputer(config: RoomMapConfig): NewPiece {
  const desk = screenHold(config)?.desk;
  if (desk && desk.width >= SHORTEST_DESK) {
    const plan = deskPlan(desk.width, desk.height, resolveDeskStyle(desk)?.shape);
    const legs = resolveDeskStyle(desk)?.legs;
    // Beneath the run along the back, not in the open corner of an L.
    const boarded = legs === DESK_LEGS.DRAWERS || legs === DESK_LEGS.WALL;
    const deep = Math.max(plan.runD / 2, boarded ? EXTRA_SIZE.computer.depth / 2 + OFF_BOARD : 0) - desk.height / 2;
    const chest = legs && deskStand(desk.width, desk.height, plan, legs).chest;
    const turn = desk.rotation ?? 0;
    const a = (turn * Math.PI) / 180;
    const right = Math.cos(a) >= 0 ? 1 : -1;
    for (const end of [right, -right]) {
      if (chest?.at === "run" && chest.side === end) continue;
      const along = end * (desk.width / 2 - (end === plan.wing ? plan.wingW - IN_WING : FROM_END));
      const at = middled("computer", desk.x + desk.width / 2 + along * Math.cos(a) - deep * Math.sin(a), desk.y + desk.height / 2 + along * Math.sin(a) + deep * Math.cos(a));
      const piece = { ...at, rotation: right > 0 ? (turn + 180) % 360 : turn };
      if (standing(config, piece)?.under === furnitureObjectId(desk.id)) return piece;
    }
  }
  return onFloor(config, "computer");
}

export const PICTURE = { kind: "picture", width: 0.8, heightMeters: 0.6, bottomMeters: 1.2 } as const;

/** In the free wall beside the screen, or on the longest wall in a room with none; on the next wall round where that
 *  one is full, and in the middle of the longest where they all are. */
export function placePicture(config: RoomMapConfig): NewPicture {
  const corners = resolveRoomFootprint(config);
  const walls = corners.map((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, long: Math.hypot(b.x - a.x, b.y - a.y) };
  });
  const { x, y } = walls.reduce((best, wall) => (wall.long > best.long ? wall : best));
  const tv = config.tvAnchor;
  const from = tv ? { x: tv.x + tv.width / 2, y: tv.y + tv.height / 2 } : { x, y };
  return { ...PICTURE, ...(freeWallSpot(config, PICTURE, from, { centred: true }) ?? { x, y }) };
}

type NewOpening = Unplaced<Opening>;
export const WINDOW = { kind: "window", width: 1.2, sillMeters: 0.9, heightMeters: 1.3 } satisfies NewOpening;
export const DOOR = { kind: "door", width: 0.85, heightMeters: 2.05, hinge: "left", swing: "in" } satisfies NewOpening;

/** Where a new one goes: the free stretch nearest `from`, or on the next walls round. With none free of furniture it goes
 *  in the middle of the longest there is, as wide as that lets it be, the pictures it covers sent aside or, with nowhere
 *  to go, beside them; null where every wall is full of others. */
function placeOpening(config: RoomMapConfig, item: NewOpening, from: RoomCorner): NewWallItem | null {
  const free = freeWallSpot(config, openingHanging(item), from, { centred: true });
  if (free) return { ...item, ...free };
  const parts = resolveRoomFootprint(config).flatMap((_, edge) => {
    const wall = wallOf(config, edge);
    return wall ? freeParts(config, wall).map(([lo, hi]) => ({ wall, lo, hi })) : [];
  });
  for (const { wall, lo, hi } of parts.sort((a, b) => b.hi - b.lo - (a.hi - a.lo))) {
    const width = Math.min(item.width, Math.floor((hi - lo) * 100 + 1e-6) / 100);
    if (width < LEAST_OPENING_M) return null;
    const middle = (lo + hi) / 2;
    const at = pointOn({ ...wall, centre: middle });
    const on = openingPlaced(config, { ...item, ...at, width, id: "" }, wall.edge, middle, { within: [lo + width / 2, hi - width / 2] });
    if (on) return { ...item, width, ...pointOn(on) };
  }
  return null;
}

/** On the left wall first, or the next ones round: the room is seen from its other two. */
export function placeWindow(config: RoomMapConfig): NewWallItem | null {
  const heightMeters = Math.max(Math.min(WINDOW.heightMeters, config.dimensions.heightMeters - WINDOW.sillMeters), LEAST_OPENING_M);
  return placeOpening(config, { ...WINDOW, heightMeters }, { x: 0, y: config.dimensions.depthMeters / 2 });
}

/** On the back wall first, across from the screen. */
export function placeDoor(config: RoomMapConfig): NewWallItem | null {
  const { widthMeters, depthMeters, heightMeters } = config.dimensions;
  return placeOpening(config, { ...DOOR, heightMeters: Math.min(DOOR.heightMeters, heightMeters) }, { x: widthMeters / 2, y: depthMeters });
}
