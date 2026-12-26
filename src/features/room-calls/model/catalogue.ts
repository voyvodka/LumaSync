import { REMOVED_ROOMS_MAX } from "@/shared/contracts/roomCopies";
import { ROOM_LAYOUTS_MAX } from "@/shared/contracts/roomLayouts";
import { CURTAIN_TONES, FLOOR_FINISHES, PICTURE_TONES, SCREEN_ASPECTS, SCREEN_STYLES_OF, STRUCTURE_KINDS, WALL_COLORS } from "@/shared/contracts/roomMap";

import { BEAM, BUILD_SIZES, COLUMN, COLUMN_SHAPES, coloursOf, legColoursOf, legsOf, PIECE_KINDS, shapesOf, sizesOf, standsOf } from "./kinds";
import { HOUSE_LIGHT_WORDS, LAMP_WORDS } from "./lampWords";
import { CHANGES_MAX, THINGS_MAX } from "./limits";
import type { Size } from "./wire";

export const OPENING_KINDS = [STRUCTURE_KINDS.WINDOW, STRUCTURE_KINDS.DOOR, STRUCTURE_KINDS.PICTURE, STRUCTURE_KINDS.NICHE] as const;

export interface CalledKind {
  kind: string;
  name: string;
  size: { usual: Size; least: Size; most: Size };
  colours: readonly string[];
  stands: readonly string[];
  back: boolean;
  shapes?: readonly string[];
  legs?: readonly string[];
  legs_colours?: readonly string[];
}

const sized = ({ usual, least, most }: { usual: Readonly<Size>; least: Readonly<Size>; most: Readonly<Size> }) => ({ usual: [...usual] as Size, least: [...least] as Size, most: [...most] as Size });

/** All there is to put in a room, and between what. */
export function catalogue() {
  const kinds = PIECE_KINDS.map((piece): CalledKind => {
    const [shapes, legs, legColours] = [shapesOf(piece), legsOf(piece), legColoursOf(piece)];
    return {
      kind: piece.kind,
      name: piece.name,
      size: sized(sizesOf(piece)),
      colours: coloursOf(piece),
      stands: standsOf(piece),
      back: piece.back,
      ...(shapes && { shapes }),
      ...(legs && { legs }),
      ...(legColours && { legs_colours: legColours }),
    };
  });
  const built = (kind: typeof COLUMN | typeof BEAM, name: string): CalledKind => ({ kind, name, size: sized(BUILD_SIZES[kind]), colours: [], stands: ["floor"], back: false });
  return {
    kinds: [...kinds, { ...built(COLUMN, "Column"), shapes: COLUMN_SHAPES }, built(BEAM, "Beam")],
    openings: OPENING_KINDS,
    floors: Object.values(FLOOR_FINISHES),
    walls: Object.values(WALL_COLORS),
    lamps: LAMP_WORDS,
    house_lights: HOUSE_LIGHT_WORDS,
    screens: SCREEN_STYLES_OF,
    aspects: Object.values(SCREEN_ASPECTS),
    curtain_colours: CURTAIN_TONES,
    picture_colours: PICTURE_TONES,
    limits: { rooms: ROOM_LAYOUTS_MAX, removed: REMOVED_ROOMS_MAX, changes: CHANGES_MAX, things: THINGS_MAX },
  };
}
