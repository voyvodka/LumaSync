import { deskPlan } from "@/features/room-view/model/deskPlan";
import {
  FURNITURE_CATALOGUE,
  type FurniturePlacement,
  FURNITURE_TYPES,
  type FurnitureType,
  FURNITURE_VARIANTS,
  type FurnitureVariant,
  resolveDeskStyle,
  resolveFurnitureVariant,
} from "@/shared/contracts/roomMap";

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
} satisfies Record<FurnitureType, { width: number; depth: number }>;

/** The two of `other` that are something: each a card of its own in the library. */
export const EXTRAS = [FURNITURE_VARIANTS.COMPUTER, FURNITURE_VARIANTS.SPEAKER] as const;
export type Extra = (typeof EXTRAS)[number];

export const EXTRA_SIZE = {
  computer: { width: 0.22, depth: 0.45 },
  speaker: { width: 0.17, depth: 0.2 },
} satisfies Record<Extra, { width: number; depth: number }>;

export type NewPiece = Omit<FurniturePlacement, "id">;

/** One put down by hand: facing the room from the TV wall, as beside a screen. */
export const extraAt = (variant: Extra, at: { x: number; y: number }): NewPiece => ({
  type: "other",
  variant,
  x: at.x,
  y: at.y,
  width: EXTRA_SIZE[variant].width,
  height: EXTRA_SIZE[variant].depth,
  rotation: 180,
});

export const isExtra = (variant: FurnitureVariant | undefined): variant is Extra => (EXTRAS as readonly (string | undefined)[]).includes(variant);

/** The patch that gives a piece another model. A box and a speaker share a type and nothing of a size, so
 *  between those the piece takes the new one's footprint about the same middle, and its own height. */
export function remodelFurniture(item: FurniturePlacement, variant: FurnitureVariant | undefined): Partial<FurniturePlacement> {
  if (item.type === "table" && (variant ?? FURNITURE_VARIANTS.DESK) !== FURNITURE_VARIANTS.DESK) return { variant, ...notDesk(item) };
  if (item.type !== "other" || variant === resolveFurnitureVariant(item)) return { variant };
  const { width, depth } = isExtra(variant) ? EXTRA_SIZE[variant] : FURNITURE_DEFAULT_SIZE.other;
  return {
    variant,
    width,
    height: depth,
    x: mm(item.x + (item.width - width) / 2),
    y: mm(item.y + (item.height - depth) / 2),
    topMeters: undefined,
    // A plain box has no front; these do, and unturned it faces the TV wall.
    ...(isExtra(variant) && !isExtra(item.variant) && !item.rotation ? { rotation: 180 } : {}),
  };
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
    ...(type === FURNITURE_TYPES.TABLE ? {} : notDesk(item)),
  };
}
