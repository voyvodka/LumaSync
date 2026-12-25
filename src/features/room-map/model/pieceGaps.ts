// How far a piece stands from what is beside it: the wall, or the next piece on the way there.
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { ridersOf } from "@/features/room-view/model/riders";
import { resolveFurnitureType, resolveRoomFootprint, type RoomCorner, type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "./objectId";
import { coveredHalf, type PieceBox } from "./pieceGeometry";
import { type Box, boxAround } from "./roomGroups";

export type GapSide = "left" | "right" | "top" | "bottom";

export interface PieceGap {
  side: GapSide;
  metres: number;
  /** The object it is measured to; null for a wall or a column. */
  to: string | null;
  /** Where it is drawn: from the piece's side straight across to the other. */
  from: RoomCorner;
  until: RoomCorner;
}

/** Under this two sides touch, and there is nothing to say. */
const TOUCHING_M = 0.005;
/** Sides that pass each other by less than this do not face each other. */
const FACING_M = 0.01;

const SCREEN_BACK_M = 0.4;

interface Obstacle extends Box {
  id: string | null;
}

const SIDES: readonly { side: GapSide; alongX: boolean; way: 1 | -1 }[] = [
  { side: "left", alongX: true, way: -1 },
  { side: "right", alongX: true, way: 1 },
  { side: "top", alongX: false, way: -1 },
  { side: "bottom", alongX: false, way: 1 },
];

/** A box as it runs one way: from near to far that way, and what it covers across it. */
function seen(box: Box, alongX: boolean, way: 1 | -1) {
  const [lo, hi, from, to] = alongX ? [box.x0, box.x1, box.y0, box.y1] : [box.y0, box.y1, box.x0, box.x1];
  return way > 0 ? { near: lo, far: hi, from, to } : { near: -hi, far: -lo, from, to };
}

/**
 * The gaps on each side of `objectId` where `box` has it. What it lies over, under or in is not beside it, nor
 * what stands on it, and a rug is beside nothing. In a shaped room the wall is the one the piece faces, an inner one too.
 */
export function pieceGaps(config: RoomMapConfig, objectId: string, box: PieceBox): PieceGap[] {
  const { hx, hy } = coveredHalf(box);
  const [cx, cy] = [box.x + box.w / 2, box.y + box.h / 2];
  const own: Box = { x0: cx - hx, x1: cx + hx, y0: cy - hy, y1: cy + hy };
  const inIt = (b: Box) => own.x0 < b.x1 - FACING_M && own.x1 > b.x0 + FACING_M && own.y0 < b.y1 - FACING_M && own.y1 > b.y0 + FACING_M;
  const riders = new Set(ridersOf(config, new Set([objectId])));
  const rug = config.furniture.some((f) => furnitureObjectId(f.id) === objectId && resolveFurnitureType(f.type) === "rug");
  const pieces: Obstacle[] = rug
    ? []
    : [
        ...config.furniture.flatMap((f): Obstacle[] => {
          const id = furnitureObjectId(f.id);
          return id === objectId || resolveFurnitureType(f.type) === "rug" ? [] : coveredPieces(f).map((part) => ({ id, ...boxAround(part) }));
        }),
        ...(config.tvAnchor && objectId !== TV_ANCHOR_OBJECT_ID ? [{ id: TV_ANCHOR_OBJECT_ID, ...boxAround(config.tvAnchor) }] : []),
        ...resolveRoomStructures(config).flatMap((s): Obstacle[] =>
          s.kind === STRUCTURE_KINDS.COLUMN ? [{ id: null, ...boxAround({ x: s.x - s.width / 2, y: s.y - s.depth / 2, width: s.width, height: s.depth, rotation: s.rotation }) }] : [],
        ),
      ].filter((piece) => !inIt(piece) && !(piece.id !== null && riders.has(piece.id)));
  const corners = resolveRoomFootprint(config);
  const walls = corners.map((a, i): Obstacle & { alongX: boolean } => {
    const b = corners[(i + 1) % corners.length]!;
    return { id: null, alongX: a.y === b.y, x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) };
  });

  return SIDES.flatMap(({ side, alongX, way }): PieceGap[] => {
    // A screen's back is to its wall: how it hangs there is its style's, and the few centimetres say nothing.
    if (side === "top" && objectId === TV_ANCHOR_OBJECT_ID && own.y0 <= SCREEN_BACK_M) return [];
    const me = seen(own, alongX, way);
    let best: { metres: number; to: string | null; across: number } | null = null;
    for (const other of [...pieces, ...walls.filter((wall) => wall.alongX !== alongX)]) {
      const it = seen(other, alongX, way);
      const [from, to] = [Math.max(me.from, it.from), Math.min(me.to, it.to)];
      const metres = it.near - me.far;
      if (to - from < FACING_M || metres < -FACING_M || metres >= (best?.metres ?? Number.POSITIVE_INFINITY)) continue;
      // Off the middle, where the handles and the knob are.
      best = { metres, to: other.id, across: from + (to - from) / 4 };
    }
    if (!best || best.metres < TOUCHING_M) return [];
    const at = (along: number): RoomCorner => (alongX ? { x: along * way, y: best.across } : { x: best.across, y: along * way });
    return [{ side, metres: best.metres, to: best.to, from: at(me.far), until: at(me.far + best.metres) }];
  });
}

/** Where the piece's own corner goes for that gap to be `metres`: across the room, never along it. */
export function atGap({ x, y }: { x: number; y: number }, { side, metres: was }: PieceGap, metres: number): { x: number; y: number } {
  const by = Math.round((was - metres) * 1000) / 1000;
  switch (side) {
    case "left":
      return { x: x - by, y };
    case "right":
      return { x: x + by, y };
    case "top":
      return { x, y: y - by };
    case "bottom":
      return { x, y: y + by };
  }
}
