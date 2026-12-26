// The library's pieces by one word each. Sizes, tones and what a piece can stand on are the library's own.
import { DESK_MIN, DESK_START } from "@/features/room-view/model/deskPlan";
import { autoVariant, COMPUTER_HEIGHT, CORNER_LEAST, type FurnitureModel, modelTop } from "@/features/room-view/model/furnitureModel";
import { isExtra, modelSize, standsOnTop } from "@/features/room-map/model/furnitureKinds";
import { furnitureTile } from "@/features/room-map/model/paletteTiles";
import { LEAST_TYPED_M, LIFT_TOP_M } from "@/features/room-map/model/pieceSizing";
import { ROOM_SIDE_MAX_M } from "@/features/room-map/model/roomResize";
import { SIZE_UNITS, widthForDiagonal } from "@/features/room-map/model/screenSize";
import {
  DEFAULT_ROOM_DIMENSIONS,
  DESK_LEG_TONES,
  DESK_LEGS,
  DESK_SHAPES,
  type DeskShape,
  FURNITURE_CATALOGUE,
  type FurniturePlacement,
  type FurnitureType,
  type FurnitureVariant,
  MAX_FURNITURE_TOP_METRES,
  resolveFurnitureType,
  resolveFurnitureVariant,
  SCREEN_ASPECTS,
  SCREEN_STYLES_OF,
  screenHeightPerWidth,
} from "@/shared/contracts/roomMap";

import type { Size } from "./wire";

export interface PieceKind {
  kind: string;
  name: string;
  type: FurnitureType;
  variant?: FurnitureVariant;
  /** It has a front and a back, and may stand with that to a wall. */
  back: boolean;
}

/** Every model the library's pieces come in, each once. */
export const PIECE_KINDS: readonly PieceKind[] = [
  { kind: "sofa", name: "Sofa", type: "sofa", variant: "straight", back: true },
  { kind: "corner_sofa_left", name: "Corner sofa, left", type: "sofa", variant: "cornerLeft", back: true },
  { kind: "corner_sofa_right", name: "Corner sofa, right", type: "sofa", variant: "cornerRight", back: true },
  { kind: "armchair", name: "Armchair", type: "chair", variant: "armchair", back: true },
  { kind: "beanbag", name: "Beanbag", type: "chair", variant: "beanbag", back: false },
  { kind: "dining_chair", name: "Dining chair", type: "chair", variant: "dining", back: true },
  { kind: "office_chair", name: "Office chair", type: "chair", variant: "office", back: true },
  { kind: "bench", name: "Bench", type: "chair", variant: "bench", back: false },
  { kind: "bar_stool", name: "Bar stool", type: "chair", variant: "stool", back: false },
  { kind: "desk", name: "Desk", type: "table", variant: "desk", back: true },
  { kind: "dining_table", name: "Dining table", type: "table", variant: "dining", back: false },
  { kind: "coffee_table", name: "Coffee table", type: "table", variant: "coffee", back: false },
  { kind: "side_table", name: "Side table", type: "table", variant: "side", back: false },
  { kind: "bed", name: "Bed", type: "bed", back: true },
  { kind: "nightstand", name: "Nightstand", type: "storage", variant: "nightstand", back: true },
  { kind: "wardrobe", name: "Wardrobe", type: "storage", variant: "wardrobe", back: true },
  { kind: "chest_of_drawers", name: "Chest of drawers", type: "storage", variant: "dresser", back: true },
  { kind: "sideboard", name: "Sideboard", type: "storage", variant: "sideboard", back: true },
  { kind: "bookshelf", name: "Bookshelf", type: "storage", variant: "bookshelf", back: true },
  { kind: "tv_unit", name: "TV unit", type: "storage", variant: "tvUnit", back: true },
  { kind: "kitchen_counter", name: "Kitchen counter", type: "kitchen", variant: "counter", back: true },
  { kind: "kitchen_island", name: "Kitchen island", type: "kitchen", variant: "island", back: false },
  { kind: "fridge", name: "Fridge", type: "kitchen", variant: "fridge", back: true },
  { kind: "rug", name: "Rug", type: "rug", variant: "rectangle", back: false },
  { kind: "round_rug", name: "Round rug", type: "rug", variant: "round", back: false },
  { kind: "plant_round", name: "Round plant", type: "plant", variant: "topiary", back: false },
  { kind: "plant_bushy", name: "Leafy plant", type: "plant", variant: "leafy", back: false },
  { kind: "plant_palm", name: "Palm", type: "plant", variant: "palm", back: false },
  { kind: "computer", name: "Computer", type: "other", variant: "computer", back: true },
  { kind: "speaker", name: "Speaker", type: "other", variant: "speaker", back: true },
  { kind: "laptop", name: "Laptop", type: "other", variant: "laptop", back: true },
  { kind: "mirror", name: "Mirror", type: "other", variant: "mirror", back: true },
  { kind: "wall_shelf", name: "Wall shelf", type: "other", variant: "wallShelf", back: true },
  { kind: "radiator", name: "Radiator", type: "other", variant: "radiator", back: true },
  { kind: "monitor", name: "Monitor", type: "other", variant: "monitor", back: true },
  { kind: "box", name: "Box", type: "other", back: false },
];

const BOX = PIECE_KINDS[PIECE_KINDS.length - 1]!;

/** What a piece is drawn as: one that names no model is what the room reads it as beside the others. */
export function kindOf(item: FurniturePlacement, model: FurnitureModel | undefined): PieceKind {
  const type = resolveFurnitureType(item.type);
  const variant = resolveFurnitureVariant(item) ?? (model && autoVariant(model)) ?? undefined;
  return (
    PIECE_KINDS.find((one) => one.type === type && one.variant === variant) ??
    PIECE_KINDS.find((one) => variant !== undefined && one.variant === variant) ??
    PIECE_KINDS.find((one) => one.type === type && one.variant === undefined) ??
    BOX
  );
}

export interface Sizes {
  usual: Size;
  least: Size;
  most: Size;
}

const mm = (v: number) => Math.round(v * 1000) / 1000;
const inches = (diagonal: number) => mm(widthForDiagonal(diagonal, screenHeightPerWidth(SCREEN_ASPECTS.R16_9), "inch"));

/** What a new one comes in, and between what the editor's own fields take a size. A side that nothing sets is one number
 *  three times: how thick a rug is, and how deep a monitor's foot. */
export function sizesOf({ type, variant, kind }: PieceKind): Sizes {
  const { width, depth } = modelSize(type, variant);
  const top = mm(kind === "computer" ? COMPUTER_HEIGHT : modelTop(furnitureTile(type, variant).model));
  const [least, most] = [LEAST_TYPED_M, ROOM_SIDE_MAX_M];
  if (kind === "monitor") {
    const [from, to] = [inches(SIZE_UNITS.inch.min), inches(SIZE_UNITS.inch.max)];
    return { usual: [width, depth, top], least: [from, depth, LEAST_TYPED_M], most: [to, depth, MAX_FURNITURE_TOP_METRES] };
  }
  // A mirror is thinner than the least of anything else, and comes in that.
  const [wide, deep] = variant === "cornerLeft" || variant === "cornerRight" ? CORNER_LEAST : [Math.min(least, width), Math.min(least, depth)];
  const [low, high] = type === "rug" || kind === "wall_shelf" ? [top, top] : [least, MAX_FURNITURE_TOP_METRES];
  return { usual: [width, depth, top], least: [wide, deep, low], most: [most, most, high] };
}

/** None where the editor offers no colour: a monitor is what its maker made it. */
export const coloursOf = ({ type, kind }: PieceKind): readonly string[] => (kind === "monitor" ? [] : FURNITURE_CATALOGUE[type].tones);

export function standsOf({ variant }: PieceKind): ("floor" | "on" | "under")[] {
  if (!standsOnTop(variant) || variant === "wallShelf") return ["floor"];
  return isExtra(variant) && variant === "computer" ? ["floor", "on", "under"] : ["floor", "on"];
}

/** A desk's top and what holds it up, and in the same two fields a monitor's screen and its stand. */
export const shapesOf = ({ kind }: PieceKind): readonly string[] | undefined => (kind === "desk" ? Object.values(DESK_SHAPES) : kind === "monitor" ? Object.values(SCREEN_ASPECTS) : undefined);
export const legsOf = ({ kind }: PieceKind): readonly string[] | undefined => (kind === "desk" ? Object.values(DESK_LEGS) : kind === "monitor" ? SCREEN_STYLES_OF.monitor : undefined);
export const legColoursOf = ({ kind }: PieceKind): readonly string[] | undefined => (kind === "desk" ? DESK_LEG_TONES : undefined);

type Side = "width" | "depth" | "height";
/** What nothing sets: a size that says it is taken, and the thing keeps its own. */
export const fixedOf = (kind: string): readonly Side[] | undefined => (kind === "monitor" ? ["depth"] : kind === COLUMN || kind === "wall_shelf" || kind === "rug" || kind === "round_rug" ? ["height"] : undefined);

/** The least a desk of each shape is made, along its back and away from it. */
export const leastByShapeOf = ({ kind }: PieceKind): Readonly<Record<string, readonly [number, number]>> | undefined => (kind === "desk" ? DESK_MIN : undefined);

/** What a new desk of each shape comes in when nobody says a size. */
export const DESK_USUAL = Object.fromEntries(
  Object.values(DESK_SHAPES).map((shape) => {
    const { width, depth } = modelSize("table", "desk");
    return [shape, [Math.max(width, DESK_START[shape][0]), Math.max(depth, DESK_START[shape][1])]] as const;
  }),
) as Readonly<Record<DeskShape, readonly [number, number]>>;
export const usualByShapeOf = ({ kind }: PieceKind): Readonly<Record<string, readonly [number, number]>> | undefined => (kind === "desk" ? DESK_USUAL : undefined);

/** Legs that reach only so low and so high, whatever the desk's own least and most are. */
export const heightsByLegsOf = ({ kind }: PieceKind): Readonly<Record<string, readonly [number, number]>> | undefined => (kind === "desk" ? { [DESK_LEGS.LIFT]: LIFT_TOP_M } : undefined);

export const COLUMN = "column";
export const BEAM = "beam";
export const COLUMN_SHAPES = ["square", "round"] as const;

const TALL = DEFAULT_ROOM_DIMENSIONS.heightMeters;
/** What a room is built with, as pieces: a column goes from the floor to the ceiling, whatever that is, and a beam hangs
 *  under it, its length first and as far down as it is high. */
export const BUILD_SIZES = {
  [COLUMN]: { usual: [0.4, 0.4, TALL], least: [LEAST_TYPED_M, LEAST_TYPED_M, TALL], most: [6, 6, TALL] },
  [BEAM]: { usual: [2, 0.3, 0.3], least: [0.2, LEAST_TYPED_M, LEAST_TYPED_M], most: [ROOM_SIDE_MAX_M, 2, 1] },
} as const satisfies Record<string, { usual: Readonly<Size>; least: Readonly<Size>; most: Readonly<Size> }>;
