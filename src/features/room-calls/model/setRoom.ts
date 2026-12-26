// The room itself: its size and outline, its finish, and what is taken out of it.
import { PLAN_PX_PER_METRE } from "@/features/room-map/model/floorPlan";
import { takenOver } from "@/features/room-map/model/followedScreen";
import { boxInside } from "@/features/room-map/model/insideWalls";
import { insideRoom, nearestInside } from "@/features/room-map/model/roomFootprint";
import { ROOM_OBJECT_KINDS } from "@/features/room-map/model/roomObjectKinds";
import { reshaped, resizeRoom, ROOM_HEIGHT_MAX_M, ROOM_HEIGHT_MIN_M, ROOM_SIDE_MAX_M, ROOM_SIDE_MIN_M, withLightsInside } from "@/features/room-map/model/roomResize";
import { editStructure } from "@/features/room-map/model/storedStructures";
import { FLOOR_FINISHES, resolveRoomFootprint, resolveRoomSurfaces, type RoomCorner, type RoomStructure, STRUCTURE_KINDS, WALL_COLORS } from "@/shared/contracts/roomMap";

import type { ChangeOf } from "./changes";
import { mm } from "./describe";
import { boxesOf, type Hands } from "./hands";
import type { Pace } from "./pace";
import { buildInside } from "./putBuild";
import { known } from "./putPiece";
import { isLocked } from "./things";
import { refuse } from "./wire";

const HAIR = 0.0015;
/** Off a wall, for a lamp that an outline drawn in leaves outside. */
const LAMP_REACH = 0.05;

const same = (a: RoomCorner, b: RoomCorner) => Math.abs(a.x - b.x) < HAIR && Math.abs(a.y - b.y) < HAIR;

export async function setSize(h: Hands, { corners, height }: ChangeOf<"size">, pace: Pace): Promise<void> {
  const asked = corners.map(([x, y]) => ({ x: mm(x), y: mm(y) }));
  const [widthMeters, depthMeters] = [Math.max(...asked.map(({ x }) => x)), Math.max(...asked.map(({ y }) => y))];
  if (widthMeters > ROOM_SIDE_MAX_M || depthMeters > ROOM_SIDE_MAX_M) refuse("does_not_fit", { most: ROOM_SIDE_MAX_M });
  if (height > ROOM_HEIGHT_MAX_M) refuse("does_not_fit", { most: ROOM_HEIGHT_MAX_M });
  if (widthMeters < ROOM_SIDE_MIN_M || depthMeters < ROOM_SIDE_MIN_M || height < ROOM_HEIGHT_MIN_M) refuse("does_not_fit");
  const dimensions = { widthMeters, depthMeters, heightMeters: mm(height) };
  const outline = resolveRoomFootprint({ dimensions, footprint: asked });
  // What the room could not be drawn with reads as the plain rectangle.
  const isDrawn = outline.length === asked.length && outline.every((corner) => asked.some((one) => same(corner, one)));
  if (!isDrawn) refuse("does_not_fit");

  const was = h.room.dimensions;
  if (was.widthMeters !== widthMeters || was.depthMeters !== depthMeters || was.heightMeters !== dimensions.heightMeters) h.apply(resizeRoom(h.room, dimensions, PLAN_PX_PER_METRE));
  const now = resolveRoomFootprint(h.room);
  if (now.length !== outline.length || !now.every((corner, i) => same(corner, outline[i]!))) h.apply(reshaped(h.room, outline.length === 4 ? undefined : outline));
  await broughtIn(h, pace);
}

/** Everything that the walls went past, back into the room with what stands on it. The editor leaves it outside and
 *  says so on its card. */
async function broughtIn(h: Hands, pace: Pace): Promise<void> {
  // Once the room is as it was asked for: on the way there it has another outline, which no lamp has to stand clear of.
  h.apply(withLightsInside(h.room, {}));
  const corners = resolveRoomFootprint(h.room);
  const isIn = (piece: Parameters<typeof boxesOf>[0]) => boxesOf(piece).every((box) => boxInside(box, corners));
  for (const { id } of h.room.furniture) {
    await pace.rest();
    const piece = h.room.furniture.find((f) => f.id === id)!;
    if (!isIn(piece)) h.move(h.inside(piece), 0);
  }
  const { tvAnchor: tv } = h.room;
  if (tv && !isIn(tv)) h.moveScreen(h.inside(tv), 0);

  const ceiling = h.room.dimensions.heightMeters;
  const change = ({ id, kind }: RoomStructure, next: object) => h.apply(editStructure(h.room, id, kind, (was) => ({ ...was, ...next }) as RoomStructure) ?? {});
  for (const thing of h.things()) {
    if (thing.sort === "build") {
      const next = buildInside(h, thing.item);
      if (next !== thing.item) change(thing.item, next);
    } else if (thing.sort === "house") {
      if (!insideRoom([thing.item], h.room)) change(thing.item, nearestInside(thing.item, LAMP_REACH, h.room));
    } else if (thing.sort === "opening") {
      const { item } = thing;
      const low = item.kind === STRUCTURE_KINDS.WINDOW ? item.sillMeters : item.kind === STRUCTURE_KINDS.DOOR ? 0 : item.bottomMeters;
      if (low + item.heightMeters <= ceiling + HAIR) continue;
      const heightMeters = mm(Math.min(item.heightMeters, ceiling));
      const under = mm(ceiling - heightMeters);
      change(item, { heightMeters, ...(item.kind === STRUCTURE_KINDS.WINDOW ? { sillMeters: under } : item.kind === STRUCTURE_KINDS.DOOR ? {} : { bottomMeters: under }) });
    }
  }
}

export function setFinish(h: Hands, change: ChangeOf<"finish">): void {
  const floor = known(change.floor, Object.values(FLOOR_FINISHES));
  const walls = known(change.walls, Object.values(WALL_COLORS));
  const is = resolveRoomSurfaces(h.room);
  const other = { ...(floor && floor !== is.floor && { floor }), ...(walls && (walls !== is.walls || h.room.surfaces?.wallsOwn) && { walls, wallsOwn: undefined }) };
  if (Object.keys(other).length > 0) h.apply({ surfaces: { ...h.room.surfaces, ...other } });
}

/** All that is not locked, but for the screen, the lights of LumaSync and what this build cannot read. */
export function clearRoom(h: Hands): void {
  const gone = new Set<string>();
  for (const thing of h.things()) {
    if (isLocked(thing)) continue;
    if (thing.sort === "screen" || thing.sort === "lamp" || thing.sort === "strip") continue;
    if (thing.sort !== "piece") gone.add(thing.item.id);
    h.out.add(thing.id);
  }
  const { furniture, structures } = h.room;
  h.apply({ furniture: furniture.filter((f) => f.locked), ...(Array.isArray(structures) && { structures: structures.filter((s) => !gone.has(s?.id)) }) });
}

export function takeOut(h: Hands, { id }: ChangeOf<"take_out">): void {
  const thing = h.take(id);
  h.out.add(thing.id);
  switch (thing.sort) {
    case "piece":
      return h.apply({ furniture: h.room.furniture.filter((f) => f.id !== thing.item.id) });
    case "opening":
    case "build":
    case "house":
      return h.apply(editStructure(h.room, thing.item.id, thing.item.kind, () => null) ?? {});
    case "screen":
      // The nearest monitor that is left is followed then.
      return h.apply(takenOver(h.room, { tvAnchor: undefined }));
    case "strip":
      return h.apply(ROOM_OBJECT_KINDS.usb.remove(h.room, { kind: "usb", stripId: thing.item.stripId }));
    case "lamp":
      // It is the bridge's: a room has every lamp of the area, and it would be back with the next read.
      return refuse("does_not_fit", { about: id });
  }
}
