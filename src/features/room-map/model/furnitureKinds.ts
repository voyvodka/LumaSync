import { deskPlan } from "@/features/room-view/model/deskPlan";
import {
  FURNITURE_CATALOGUE,
  type FurniturePlacement,
  FURNITURE_TYPES,
  type FurnitureType,
  FURNITURE_VARIANTS,
  type FurnitureVariant,
  resolveDeskStyle,
  resolveFurnitureType,
  resolveFurnitureVariant,
  resolveRoomFootprint,
  type RoomMapConfig,
  SCREEN_ASPECTS,
  screenHeightPerWidth,
} from "@/shared/contracts/roomMap";

import { boxInside } from "./insideWalls";
import { coveredHalf } from "./pieceGeometry";
import { boxAround, TOUCH_M, wallBeside } from "./roomGroups";
import { widthForDiagonal } from "./screenSize";

interface FootprintSize {
  width: number;
  depth: number;
}

/** What a new piece of each kind starts as, in metres: a real one's footprint, so a sofa added from
 *  the toolbar is a sofa and not a 0.6 m square. */
export const FURNITURE_DEFAULT_SIZE = {
  sofa: { width: 2.0, depth: 0.9 },
  table: { width: 1.2, depth: 0.7 },
  chair: { width: 0.55, depth: 0.55 },
  bed: { width: 1.6, depth: 2.05 },
  storage: { width: 1.2, depth: 0.45 },
  plant: { width: 0.5, depth: 0.5 },
  rug: { width: 2.0, depth: 1.4 },
  kitchen: { width: 2.4, depth: 0.62 },
  other: { width: 0.6, depth: 0.6 },
} satisfies Record<FurnitureType, FootprintSize>;

/** A model's own size where it is not its type's: a fridge picked from a counter was 2.4 m wide. */
const MODEL_SIZE: { readonly [T in FurnitureType]?: Partial<Record<FurnitureVariant, FootprintSize>> } = {
  sofa: { cornerLeft: { width: 2.6, depth: 1.6 }, cornerRight: { width: 2.6, depth: 1.6 } },
  table: { desk: { width: 1.4, depth: 0.7 }, dining: { width: 1.6, depth: 0.9 }, coffee: { width: 1.1, depth: 0.6 }, side: { width: 0.5, depth: 0.5 } },
  chair: {
    dining: { width: 0.5, depth: 0.5 },
    office: { width: 0.6, depth: 0.6 },
    armchair: { width: 0.85, depth: 0.85 },
    bench: { width: 1.2, depth: 0.4 },
    stool: { width: 0.4, depth: 0.4 },
    beanbag: { width: 0.9, depth: 0.9 },
  },
  storage: {
    sideboard: { width: 1.6, depth: 0.45 },
    bookshelf: { width: 0.9, depth: 0.32 },
    wardrobe: { width: 1.5, depth: 0.6 },
    nightstand: { width: 0.45, depth: 0.4 },
    tvUnit: { width: 1.8, depth: 0.42 },
    dresser: { width: 1.1, depth: 0.5 },
  },
  plant: { leafy: { width: 0.6, depth: 0.6 }, palm: { width: 0.7, depth: 0.7 } },
  rug: { round: { width: 1.6, depth: 1.6 } },
  kitchen: { island: { width: 1.8, depth: 0.9 }, fridge: { width: 0.7, depth: 0.68 } },
};

/** What `other` has that is something: each a card of its own in the library. */
export const EXTRAS = [FURNITURE_VARIANTS.COMPUTER, FURNITURE_VARIANTS.LAPTOP, FURNITURE_VARIANTS.SPEAKER, FURNITURE_VARIANTS.MIRROR, FURNITURE_VARIANTS.WALL_SHELF, FURNITURE_VARIANTS.RADIATOR] as const;
export type Extra = (typeof EXTRAS)[number];

export const EXTRA_SIZE = {
  computer: { width: 0.22, depth: 0.45 },
  speaker: { width: 0.17, depth: 0.2 },
  laptop: { width: 0.33, depth: 0.3 },
  mirror: { width: 0.6, depth: 0.05 },
  wallShelf: { width: 0.8, depth: 0.22 },
  radiator: { width: 1, depth: 0.1 },
} satisfies Record<Extra, FootprintSize>;

/** The one that stands on a desk with no card of its own beside the others: the library's Monitor card adds it once
 *  the room has a screen. Its footprint is its panel's width over the depth of its foot. */
export const MONITOR_SIZE: FootprintSize = { width: Math.round(widthForDiagonal(27, screenHeightPerWidth(SCREEN_ASPECTS.R16_9), "inch") * 1000) / 1000, depth: 0.2 };

/** How a piece is turned with its back to the TV wall. A desk is sat at from its front, which its own turn has away from
 *  that wall; everything else is built the other way round. */
export const backTurn = (type: FurnitureType) => (type === FURNITURE_TYPES.TABLE ? 0 : 180);

/** What has a front of its own, which is put toward the room. */
export const facesRoom = (variant: FurnitureVariant | undefined): variant is Extra | "monitor" => isExtra(variant) || variant === FURNITURE_VARIANTS.MONITOR;

const ON_THE_FLOOR = new Set<FurnitureVariant>([FURNITURE_VARIANTS.MIRROR, FURNITURE_VARIANTS.RADIATOR]);
/** What stands on another piece, or hangs over it, and is in no one's way on the floor round it. */
export const standsOnTop = (variant: FurnitureVariant | undefined): boolean => facesRoom(variant) && !ON_THE_FLOOR.has(variant);

/** The size a model comes in; with none named, or one with no size of its own, its type's. */
export const modelSize = (type: FurnitureType, variant?: FurnitureVariant): FootprintSize =>
  (type === FURNITURE_TYPES.OTHER ? (isExtra(variant) ? EXTRA_SIZE[variant] : variant === FURNITURE_VARIANTS.MONITOR && MONITOR_SIZE) : variant && MODEL_SIZE[type]?.[variant]) || FURNITURE_DEFAULT_SIZE[type];

export type NewPiece = Omit<FurniturePlacement, "id">;

/** One put down by hand: facing the room from the TV wall, as beside a screen. */
export const extraAt = (variant: Extra | "monitor", at: { x: number; y: number }): NewPiece => {
  const { width, depth } = modelSize(FURNITURE_TYPES.OTHER, variant);
  return { type: "other", variant, x: at.x, y: at.y, width, height: depth, rotation: 180 };
};

export const isExtra = (variant: FurnitureVariant | undefined): variant is Extra => (EXTRAS as readonly (string | undefined)[]).includes(variant);

/** A piece at a height of its own over what is under it, raised and lowered as the screen is. */
export const isRaisedPiece = (item: Pick<FurniturePlacement, "type" | "variant">): boolean => {
  const variant = resolveFurnitureVariant(item);
  return variant === FURNITURE_VARIANTS.MONITOR || variant === FURNITURE_VARIANTS.WALL_SHELF;
};

/** A size within this of its model's own is one nobody has set. */
const OWN_SIZE_M = 0.01;

/**
 * The patch that gives a piece another model. It takes the new model's size while it still has the old one's own;
 * a size the user set stays. A box and a speaker share a type and nothing of a size, so between those the piece
 * takes the new one's footprint whatever it had, and its own height.
 */
export function remodelFurniture(item: FurniturePlacement, variant: FurnitureVariant | undefined, room: Walls): Partial<FurniturePlacement> {
  const type = resolveFurnitureType(item.type);
  const was = resolveFurnitureVariant(item);
  const { width, depth } = modelSize(type, variant);
  if (type !== FURNITURE_TYPES.OTHER) {
    const stopsBeingDesk = type === FURNITURE_TYPES.TABLE && (variant ?? FURNITURE_VARIANTS.DESK) !== FURNITURE_VARIANTS.DESK;
    const patch = { variant, ...(stopsBeingDesk ? notDesk(item) : {}) };
    const own = modelSize(type, was);
    const untouched = Math.abs(item.width - own.width) <= OWN_SIZE_M + 1e-9 && Math.abs(item.height - own.depth) <= OWN_SIZE_M + 1e-9;
    return untouched && (own.width !== width || own.depth !== depth) ? { ...patch, ...sizedInPlace(item, width, depth, room) } : patch;
  }
  if (variant === was) return { variant };
  return {
    variant,
    width,
    height: depth,
    x: mm(item.x + (item.width - width) / 2),
    y: mm(item.y + (item.height - depth) / 2),
    topMeters: undefined,
    ...notScreen(item),
    // A plain box has no front; these do, and unturned it faces the TV wall.
    ...(facesRoom(variant) && !facesRoom(item.variant) && !item.rotation ? { rotation: 180 } : {}),
  };
}

type Walls = Pick<RoomMapConfig, "dimensions" | "footprint">;

/**
 * The piece at another size, where it stands: a side against a wall stays on it, and with none its middle stays.
 * One that would go through a wall that way keeps the side toward it instead.
 */
function sizedInPlace(item: FurniturePlacement, width: number, depth: number, room: Walls): Pick<FurniturePlacement, "x" | "y" | "width" | "height"> {
  const corners = resolveRoomFootprint(room);
  const before = boxAround(item);
  const square = (item.rotation ?? 0) % 90 === 0;
  const { hx, hy } = coveredHalf({ w: width, h: depth, r: item.rotation ?? 0 });
  const against = (side: "x0" | "x1" | "y0" | "y1") => {
    const wall = square ? wallBeside(before, side, corners) : -1;
    return wall >= 0 && Math.abs(before[side] - corners[wall]![side[0] as "x" | "y"]) < TOUCH_M;
  };
  const middles = (near: "x0" | "y0", far: "x1" | "y1", half: number) => {
    const [toNear, middle, toFar] = [before[near] + half, (before[near] + before[far]) / 2, before[far] - half];
    return against(near) ? [toNear, middle, toFar] : against(far) ? [toFar, middle, toNear] : [middle, toNear, toFar];
  };
  const places = middles("x0", "x1", hx).flatMap((x) => middles("y0", "y1", hy).map((y) => ({ x, y })));
  const { x, y } = places.find((at) => boxInside({ x0: at.x - hx, x1: at.x + hx, y0: at.y - hy, y1: at.y + hy }, corners)) ?? places[0]!;
  return { x: mm(x - width / 2), y: mm(y - depth / 2), width, height: depth };
}

/** A piece's box at another size, its back edge where it was and its middle moved `along` that edge. */
export function fromBack(item: FurniturePlacement, along: number, width: number, height: number): Pick<FurniturePlacement, "x" | "y" | "width" | "height"> {
  const a = ((item.rotation ?? 0) * Math.PI) / 180;
  const grown = (height - item.height) / 2;
  const cx = item.x + item.width / 2 + Math.cos(a) * along - Math.sin(a) * grown;
  const cy = item.y + item.height / 2 + Math.sin(a) * along + Math.cos(a) * grown;
  return { x: mm(cx - width / 2), y: mm(cy - height / 2), width: mm(width), height: mm(height) };
}

/** A corner desk's run alone: made something else at the size of the box round both its arms, it was a slab over
 *  the chair in its open corner. */
export function withoutWing(item: FurniturePlacement): Partial<FurniturePlacement> {
  const { runD, wing } = deskPlan(item.width, item.height, resolveDeskStyle(item)?.shape);
  return wing === 0 ? {} : fromBack(item, 0, item.width, runD);
}

/** What a table gives up when it stops being a desk: its wing, and the choices only a desk has. */
function notDesk(item: FurniturePlacement): Partial<FurniturePlacement> {
  const own = (["deskShape", "deskLegs", "deskLegTone"] as const).filter((key) => item[key] !== undefined);
  return { ...withoutWing(item), ...Object.fromEntries(own.map((key) => [key, undefined])) };
}

/** What a monitor gives up when it stops being one: made one again at a monitor's width, an upright shape kept from
 *  before drew a panel over a metre tall. */
function notScreen(item: FurniturePlacement): Partial<FurniturePlacement> {
  const own = (["screenAspect", "screenStyle", "screenCurve", "screenTilt"] as const).filter((key) => item[key] !== undefined);
  return Object.fromEntries(own.map((key) => [key, undefined]));
}

const mm = (v: number) => Math.round(v * 1000) / 1000;

/** The patch that turns a piece into another type. A variant or tone the new type does not take is
 *  cleared — `dining` means a table and a chair alike, and a spread would carry it across silently —
 *  and so is the height: a 2.2 m bookshelf retyped is not a 2.2 m chair. */
export function retypeFurniture(item: FurniturePlacement, type: FurnitureType): Partial<FurniturePlacement> {
  const spec = FURNITURE_CATALOGUE[type];
  const keepsVariant = item.variant !== undefined && (spec.variants as readonly string[]).includes(item.variant);
  const keepsTone = item.tone !== undefined && (spec.tones as readonly string[]).includes(item.tone);
  return {
    type,
    variant: keepsVariant ? item.variant : undefined,
    tone: keepsTone ? item.tone : undefined,
    topMeters: undefined,
    ...notScreen(item),
    ...(type === FURNITURE_TYPES.TABLE ? {} : notDesk(item)),
  };
}
