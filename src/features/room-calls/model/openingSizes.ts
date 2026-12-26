// What is set in a wall or hangs on one: how large each is, by the editor's own numbers.
import { LEAST_OPENING_M } from "@/features/room-map/model/openings";
import { DOOR, PICTURE, WINDOW } from "@/features/room-map/model/placeExtras";
import { ROOM_HEIGHT_MAX_M, ROOM_SIDE_MAX_M } from "@/features/room-map/model/roomResize";
import { PICTURE_SIDE_M, picturesUpTo } from "@/features/room-map/model/wallItems";
import { STRUCTURE_KINDS } from "@/shared/contracts/roomMap";

export const OPENING_KINDS = [STRUCTURE_KINDS.WINDOW, STRUCTURE_KINDS.DOOR, STRUCTURE_KINDS.PICTURE, STRUCTURE_KINDS.NICHE] as const;
export type OpeningKind = (typeof OPENING_KINDS)[number];

/** Not in the library: one as deep as a shelf, at a height to see into. */
export const NICHE = { kind: "niche", width: 1, bottomMeters: 0.9, heightMeters: 0.8, depth: 0.2 } as const;

type Sides = readonly [width: number, height: number];
export interface OpeningSizes {
  usual: Sides;
  least: Sides;
  /** In the largest room there can be; in a smaller one its wall and its ceiling are the end. */
  most: Sides;
  /** Where its lower edge is when nobody says. */
  bottom: number;
}

const [LEAST, LARGEST] = [PICTURE_SIDE_M[0], [ROOM_SIDE_MAX_M, ROOM_HEIGHT_MAX_M] as const];

export const OPENING_SIZES: { readonly [K in OpeningKind]: OpeningSizes } = {
  window: { usual: [WINDOW.width, WINDOW.heightMeters], least: [LEAST_OPENING_M, LEAST_OPENING_M], most: LARGEST, bottom: WINDOW.sillMeters },
  door: { usual: [DOOR.width, DOOR.heightMeters], least: [LEAST_OPENING_M, LEAST_OPENING_M], most: LARGEST, bottom: 0 },
  picture: { usual: [PICTURE.width, PICTURE.heightMeters], least: [LEAST, LEAST], most: [PICTURE_SIDE_M[1], picturesUpTo(ROOM_HEIGHT_MAX_M)], bottom: PICTURE.bottomMeters },
  niche: { usual: [NICHE.width, NICHE.heightMeters], least: [LEAST, LEAST], most: LARGEST, bottom: NICHE.bottomMeters },
};
