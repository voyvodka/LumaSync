// Where the library puts a computer and speakers, which belong by a screen rather than in the middle of a
// room, and a picture, which belongs on a wall. In the library's own chunk: nothing else asks.
import { coveredPieces, deskPlan, deskStand } from "@/features/room-view/model/deskPlan";
import { baseOf, classifyFurniture, modelTop, SPEAKER_HEIGHT } from "@/features/room-view/model/furnitureModel";
import { screenHold } from "@/features/room-view/model/screenHold";
import { DESK_LEGS, type FurniturePlacement, resolveDeskStyle, resolveFurnitureTop, resolveFurnitureType, resolveRoomFootprint, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { type Extra, EXTRA_SIZE, extraAt, type NewPiece } from "./furnitureKinds";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { lightHeightMetres } from "./lightSeat";
import { furnitureObjectId } from "./objectId";
import { coveredHalf, freeSpotFor } from "./pieceGeometry";
import { outsideOutline } from "./roomFootprint";
import type { NewPicture } from "./wallItems";
import { freeWallSpot } from "./wallSpace";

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
  if (!("base" in model)) return null;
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
    if (!beside && floor < top - 0.01 && floor + (resolveFurnitureTop(f) ?? modelTop(other)) > model.base + 0.01) return null;
  }
  return { base: model.base, on: model.on, under };
}

function clearOfLamps(config: RoomMapConfig, x: number, y: number, base: number): boolean {
  const { widthMeters, depthMeters } = config.dimensions;
  const { width, depth } = EXTRA_SIZE.speaker;
  return config.hueChannels.every((channel) => {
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
  const { widthMeters, depthMeters } = config.dimensions;
  const outline = resolveRoomFootprint(config);
  const around = [...config.furniture.filter((f) => resolveFurnitureType(f.type) !== "rug").flatMap(coveredPieces), ...(config.tvAnchor ? [config.tvAnchor] : [])];
  const spot = freeSpotFor(width, depth, { width: widthMeters, depth: depthMeters }, around, (x, y) => !outsideOutline(x, y, outline));
  return extraAt(variant, spot ?? { x: (widthMeters - width) / 2, y: (depthMeters - depth) / 2 });
}

/** One on each side of the screen, alike where two places match, on the top the screen stands over; where that
 *  has room for neither, on what is beside it. With no screen, one on the floor. */
export function placeSpeakers(config: RoomMapConfig): NewPiece[] {
  const hold = screenHold(config);
  if (hold) {
    const { width, depth } = EXTRA_SIZE.speaker;
    const from = hold.width / 2 + BESIDE + width / 2;
    const back = Math.max(hold.y, OFF_WALL);
    // Beside the screen, or before a light that leaves no room there.
    const rows = [back, back + depth / 2 + LAMP_REACH + STEP, back + depth + STEP];
    const outs = Array.from({ length: Math.round(FURTHEST / STEP) + 1 }, (_, i) => from + i * STEP);
    const stand = (side: number, out: number, y: number, onItsTop: boolean): NewPiece | null => {
      const x = hold.x + side * out;
      const piece = middled("speaker", x, y);
      const stands = standing(config, piece);
      if (!stands || (onItsTop && Math.abs(stands.base - hold.support) > 0.05) || !clearOfLamps(config, x, y, stands.base)) return null;
      // All of it on that top, not over its edge.
      const whole = [-1, 1].every((sx) => [-1, 1].every((sy) => seatAt(config, x + (sx * width) / 2, y + (sy * depth) / 2) === stands.on));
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
    for (const onItsTop of [true, false]) {
      // Nearest first, and a row forward sooner than a step further out.
      for (const out of outs) {
        for (const y of rows) {
          const left = stand(-1, out, y, onItsTop);
          const right = left && stand(1, out, y, onItsTop);
          if (right) return [left, right];
        }
      }
      const placed = [...alone(-1, onItsTop), ...alone(1, onItsTop)];
      if (placed.length > 0) return placed;
    }
  }
  return [onFloor(config, "speaker")];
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

const PICTURE = { kind: "picture", width: 0.8, heightMeters: 0.6, bottomMeters: 1.2 } as const;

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
  return { ...PICTURE, ...(freeWallSpot(config, PICTURE, from, true) ?? { x, y }) };
}
