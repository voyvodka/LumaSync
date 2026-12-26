import { BETWEEN_OPENINGS } from "@/features/room-map/model/openings";
import { ROOM_HEIGHT_MAX_M, ROOM_HEIGHT_MIN_M, ROOM_SIDE_MAX_M, ROOM_SIDE_MIN_M } from "@/features/room-map/model/roomResize";
import { REMOVED_ROOMS_MAX } from "@/shared/contracts/roomCopies";
import { ROOM_LAYOUTS_MAX } from "@/shared/contracts/roomLayouts";
import { CURTAIN_TONES, FLOOR_FINISHES, PICTURE_TONES, SCREEN_ASPECTS, SCREEN_STYLES_OF, WALL_COLORS } from "@/shared/contracts/roomMap";

import { BEAM, BUILD_SIZES, COLUMN, COLUMN_SHAPES, coloursOf, fixedOf, heightsByLegsOf, leastByShapeOf, legColoursOf, legsOf, PIECE_KINDS, shapesOf, sizesOf, standsOf, usualByShapeOf } from "./kinds";
import { HOUSE_LIGHT_WORDS, LAMP_WORDS } from "./lampWords";
import { CHANGES_MAX, ROOM_CORNERS, THINGS_MAX } from "./limits";
import { OPENING_KINDS, OPENING_SIZES } from "./openingSizes";
import type { Size } from "./wire";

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
  /** The least width and depth of each of its shapes, where they differ. */
  shapes_least?: Readonly<Record<string, readonly [number, number]>>;
  /** What each of them comes in when nobody says a size. */
  shapes_usual?: Readonly<Record<string, readonly [number, number]>>;
  /** The least and the most height with these legs, where they set it. */
  legs_heights?: Readonly<Record<string, readonly [number, number]>>;
  /** The sides that nothing sets. */
  fixed?: readonly string[];
}

const sized = ({ usual, least, most }: { usual: Readonly<Size>; least: Readonly<Size>; most: Readonly<Size> }) => ({ usual: [...usual] as Size, least: [...least] as Size, most: [...most] as Size });

/** All there is to put in a room, and between what. */
export function catalogue() {
  const kinds = PIECE_KINDS.map((piece): CalledKind => {
    const [shapes, legs, legColours, least, fixed] = [shapesOf(piece), legsOf(piece), legColoursOf(piece), leastByShapeOf(piece), fixedOf(piece.kind)];
    const [usual, heights] = [usualByShapeOf(piece), heightsByLegsOf(piece)];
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
      ...(heights && { legs_heights: heights }),
      ...(least && { shapes_least: least }),
      ...(usual && { shapes_usual: usual }),
      ...(fixed && { fixed }),
    };
  });
  const built = (kind: typeof COLUMN | typeof BEAM, name: string): CalledKind => ({ kind, name, size: sized(BUILD_SIZES[kind]), colours: [], stands: ["floor"], back: false });
  return {
    kinds: [...kinds, { ...built(COLUMN, "Column"), shapes: COLUMN_SHAPES, fixed: fixedOf(COLUMN) }, built(BEAM, "Beam")],
    openings: OPENING_KINDS,
    opening_sizes: OPENING_SIZES,
    floors: Object.values(FLOOR_FINISHES),
    walls: Object.values(WALL_COLORS),
    lamps: LAMP_WORDS,
    house_lights: HOUSE_LIGHT_WORDS,
    screens: SCREEN_STYLES_OF,
    aspects: Object.values(SCREEN_ASPECTS),
    curtain_colours: CURTAIN_TONES,
    picture_colours: PICTURE_TONES,
    limits: { rooms: ROOM_LAYOUTS_MAX, removed: REMOVED_ROOMS_MAX, changes: CHANGES_MAX, things: THINGS_MAX, between_openings: BETWEEN_OPENINGS, room: { side: [ROOM_SIDE_MIN_M, ROOM_SIDE_MAX_M], height: [ROOM_HEIGHT_MIN_M, ROOM_HEIGHT_MAX_M], corners: ROOM_CORNERS } },
  };
}
