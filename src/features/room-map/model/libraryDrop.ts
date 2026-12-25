import { type FurnitureType, type FurnitureVariant, SCREEN_ASPECTS, type ScreenKind, screenHeightPerWidth } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

import { modelSize } from "./furnitureKinds";
import { widthForDiagonal } from "./screenSize";

export type LibraryCard = { kind: "furniture"; type: FurnitureType; variant?: FurnitureVariant } | { kind: ScreenKind };

export const TV_DEFAULT_FOOTPRINT = { width: 1.0, depth: 0.1 } as const;

/** What a new screen of each kind covers; a monitor is a 27" one. */
export const SCREEN_FOOTPRINT = {
  tv: TV_DEFAULT_FOOTPRINT,
  monitor: { width: Math.round(widthForDiagonal(27, screenHeightPerWidth(SCREEN_ASPECTS.R16_9), "inch") * 1000) / 1000, depth: 0.05 },
} as const satisfies Record<ScreenKind, { width: number; depth: number }>;

export interface DropRect {
  /** Top-left, in plan metres. */
  x: number;
  y: number;
  width: number;
  depth: number;
}

export function cardFootprint(card: LibraryCard): { width: number; depth: number } {
  return card.kind === "furniture" ? modelSize(card.type, card.variant) : SCREEN_FOOTPRINT[card.kind];
}

/** The card's piece centred on `centre`, held inside the room's box as a carried piece lands. */
export function dropRect(card: LibraryCard, centre: { x: number; y: number }, room: { width: number; depth: number }): DropRect {
  const { width, depth } = cardFootprint(card);
  return {
    x: clamp(centre.x - width / 2, 0, Math.max(0, room.width - width)),
    y: clamp(centre.y - depth / 2, 0, Math.max(0, room.depth - depth)),
    width,
    depth,
  };
}

export interface LibraryDrop {
  /** Shows where the card would land; false where letting go would add nothing. */
  hover(card: LibraryCard, clientX: number, clientY: number): boolean;
  /** Adds the card's piece there; false, and nothing added, off the stage or outside the room. */
  land(card: LibraryCard, clientX: number, clientY: number): boolean;
  cancel(): void;
}
