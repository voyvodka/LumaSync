// How high a picture is drawn, which is not always where it is stored: the walls stand lower than the ceiling. The 3D
// room builds it so, and the map goes by the same when a door or a window is put where one hangs.
import type { PictureStructure, RoomMapConfig } from "@/shared/contracts/roomMap";

import type { FurnitureModel } from "./furnitureModel";
import { screenHold } from "./screenHold";

/** Past this much of the ceiling a window's head is cut instead: the walls would no longer read as cut away. */
export const WALL_OPENINGS_SHARE = 0.85;
/** The walls stand this far over a screen on one, however high it is. */
export const OVER_SCREEN = 0.12;
/** What hangs on a wall ends this far under its top. */
export const UNDER_WALL_TOP = 0.03;

type Hung = Pick<PictureStructure, "bottomMeters" | "heightMeters">;

/** Whole under the top of walls `standing` high, hung lower or drawn smaller, where it was stored over it. */
export function pictureUnder({ bottomMeters, heightMeters }: Hung, standing: number): Hung {
  const top = standing - UNDER_WALL_TOP;
  const tall = Math.min(heightMeters, top - 0.1);
  return { bottomMeters: Math.min(bottomMeters, top - tall), heightMeters: tall };
}

/** `picture` as high as the room draws it. */
export function pictureDrawn<T extends Hung>(config: RoomMapConfig, picture: T, models?: ReadonlyMap<string, FurnitureModel>): T {
  const ceiling = config.dimensions.heightMeters;
  const standing = ceiling * WALL_OPENINGS_SHARE;
  if (picture.bottomMeters + picture.heightMeters <= standing - UNDER_WALL_TOP) return picture;
  const screen = screenHold(config, models);
  const over = screen ? screen.mount + screen.height / 2 + OVER_SCREEN : 0;
  return { ...picture, ...pictureUnder(picture, Math.min(Math.max(standing, over), ceiling)) };
}
