import {
  FURNITURE_CATALOGUE,
  type FurniturePlacement,
  type FurnitureType,
  FURNITURE_VARIANTS,
  type FurnitureVariant,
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
  };
}
