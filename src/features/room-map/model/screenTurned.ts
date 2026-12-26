// The followed screen turned and hung: by itself, with the desk it stands on, and from wall to wall.
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { wallBehind } from "@/features/room-view/model/deskWall";
import { classifyFurniture, type FurnitureModel, monitorOnDesk, topUnderScreen, WALL_REACH } from "@/features/room-view/model/furnitureModel";
import { middleOf } from "@/features/room-view/model/screenFrame";
import { screenHold } from "@/features/room-view/model/screenHold";
import { type FurniturePlacement, resolveRoomFootprint, resolveScreenRotation, type RoomCorner, type RoomMapConfig, SCREEN_KINDS, type ScreenKind, type TvAnchorPlacement, withScreenRotation } from "@/shared/contracts/roomMap";

import { anotherScreen, tvEdited } from "./backlight";
import { dropRect } from "./libraryDrop";
import { furnitureObjectId } from "./objectId";
import { boxAround } from "./roomGroups";
import { anchorWallItem, type WallAnchor, wallFacing } from "./roomStructures";

/** A piece this near the TV wall stands at it. */
export const AT_WALL = 0.15;

const askew = (desk: FurniturePlacement | undefined) => (desk?.rotation ?? 0) % 180 !== 0;
const saysNoAngle = ({ rotation }: TvAnchorPlacement) => typeof rotation !== "number" || !Number.isFinite(rotation);

/** Where a screen faces once it has turned by `degrees`, with `desk` where that one turned under it. A desk an older
 *  build turned left its monitor facing the room: the first turn sets that one to who sits there, or a desk put
 *  straight again would have left it at the wall. */
export function facesAfter(tv: TvAnchorPlacement, degrees: number, desk?: FurniturePlacement): number {
  const left = degrees !== 0 && saysNoAngle(tv) && askew(desk);
  return (left ? (desk?.rotation ?? 0) + 180 : resolveScreenRotation(tv)) + degrees;
}

/** The room an edit of `from` ends as. No angle over a desk that is not square to the room is what an older build
 *  left, and `facesAfter` sets it right: a screen that came to face the room there since says 180. */
export function facingSaid(from: RoomMapConfig, to: RoomMapConfig): RoomMapConfig {
  const { tvAnchor: tv } = to;
  if (!tv || !saysNoAngle(tv) || (tv === from.tvAnchor && to.furniture === from.furniture) || !to.furniture.some(askew)) return to;
  const left = (config: RoomMapConfig) => config.tvAnchor !== undefined && saysNoAngle(config.tvAnchor) && askew(monitorOnDesk(config)?.desk);
  return !left(to) || (left(from) && !anotherScreen(from, to)) ? to : { ...to, tvAnchor: { ...tv, rotation: 180 } };
}

/** The desk among `members` that the followed screen stands on, which takes it round. */
export function deskUnderScreen(config: RoomMapConfig, members: Pick<ReadonlySet<string>, "has">, models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config)): FurniturePlacement | undefined {
  const desk = monitorOnDesk(config, models)?.desk;
  return desk && members.has(furnitureObjectId(desk.id)) ? desk : undefined;
}

/** A TV that hangs has its wall's angle and none of its own: its back would go through the wall. */
export function hangsAsTv(config: RoomMapConfig): boolean {
  const hold = screenHold(config);
  return hold?.kind === SCREEN_KINDS.TV && hold.by === "wall";
}

/** Whether it takes an angle of its own: one that hangs has none once it is square to its wall, which it may still be
 *  typed or turned to. */
export const ownsItsAngle = (config: RoomMapConfig): boolean => !hangsAsTv(config) || resolveScreenRotation(config.tvAnchor!) % 90 !== 0;

/** Whether R leaves it where it is: a TV that hangs over a piece would go away from that. The menu says where it goes. */
export const staysOnKey = (config: RoomMapConfig): boolean => hangsAsTv(config) && topUnderScreen(config, classifyFurniture(config)) > 0;

/** What hangs on a wall is turned as a picture there is, whose front is the other side of a piece's. */
const facesFrom = (wall: Parameters<typeof wallFacing>[0]): number => Math.round((wallFacing(wall) * 180) / Math.PI) + 180;

const middled = (tv: TvAnchorPlacement, { x, y }: RoomCorner) => ({ x: x - tv.width / 2, y: y - tv.height / 2 });

/** Where the screen faces carried to there, turned `degrees` on the way. A TV that would hang on the wall it comes near
 *  faces out of that one, and past where it still hangs it stands in the room as it faced. */
export function facesCarriedTo(config: RoomMapConfig, to: RoomCorner, degrees: number): number {
  const tv = config.tvAnchor!;
  const wall = anchorWallItem({ ...to, width: 0.01 }, config);
  const off = wall && Math.hypot((wall.alongX ? to.y : to.x) - wall.at, (wall.alongX ? to.x : to.y) - wall.centre);
  if (wall && off! <= WALL_REACH) {
    const hung = withScreenRotation({ ...tv, ...middled(tv, to) }, facesFrom(wall));
    if (hangsAsTv({ ...config, tvAnchor: hung })) return resolveScreenRotation(hung);
  }
  return resolveScreenRotation(tv) + degrees;
}

/** How far off square to its wall a TV may be stored and still be drawn hanging on it, and a little more. */
const OFF_SQUARE_DEG = 2;

/** The TV on the next wall round that it hangs on, as far along that as it hung along its own and as far off it: not on
 *  one too short for it, nor over a piece it would stand on. Null where there is none. */
function onNextWall(config: RoomMapConfig, walls: number): Partial<RoomMapConfig> | null {
  const tv = config.tvAnchor!;
  const corners = resolveRoomFootprint(config);
  const n = corners.length;
  const middle = middleOf(tv);
  const own = corners
    .flatMap((_, edge) => wallAt(config, edge) ?? [])
    .filter((wall) => Math.abs(((facesFrom(wall) - resolveScreenRotation(tv) + 540) % 360) - 180) <= OFF_SQUARE_DEG)
    .sort((a, b) => offWall(a, middle) - offWall(b, middle))[0];
  if (!own) return null;
  const start = corners[own.edge]!;
  const share = Math.abs(own.alongX ? middle.x - start.x : middle.y - start.y) / (own.hi - own.lo);
  const off = offWall(own, middle);
  const hungOn = (edge: number): Partial<RoomMapConfig> | null => {
    const wall = wallAt(config, edge);
    const half = wall ? tv.width / 2 / (wall.hi - wall.lo) : 1;
    if (!wall || half > 0.5) return null;
    const [from, to] = [corners[edge]!, corners[(edge + 1) % n]!];
    const at = Math.min(Math.max(share, half), 1 - half);
    const x = from.x + (to.x - from.x) * at + (wall.alongX ? 0 : wall.inward * off);
    const y = from.y + (to.y - from.y) * at + (wall.alongX ? wall.inward * off : 0);
    const there = tvEdited(config, { ...middled(tv, { x, y }), rotation: facesFrom(wall) });
    return hangsAsTv({ ...config, ...there }) ? there : null;
  };
  const others = Array.from({ length: n - 1 }, (_, i) => hungOn((((own.edge + Math.sign(walls) * (i + 1)) % n) + n) % n)).filter((there) => there !== null);
  // Its own is the one after the last.
  return others[(Math.abs(walls) % (others.length + 1)) - 1] ?? null;
}

const offWall = (wall: Pick<WallAnchor, "alongX" | "at">, { x, y }: RoomCorner) => Math.abs((wall.alongX ? y : x) - wall.at);

/** Wall `edge` of the room, by its middle. */
function wallAt(config: RoomMapConfig, edge: number): WallAnchor | null {
  const corners = resolveRoomFootprint(config);
  const [a, b] = [corners[edge]!, corners[(edge + 1) % corners.length]!];
  const wall = anchorWallItem({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: 0.01 }, config);
  return wall?.edge === edge ? wall : null;
}

/** The screen turned on its spot; a TV that hangs goes to the next wall, by one for every quarter begun. */
export function screenTurnedBy(config: RoomMapConfig, degrees: number): Partial<RoomMapConfig> {
  const { tvAnchor: tv } = config;
  if (!tv || degrees === 0) return {};
  if (hangsAsTv(config)) return onNextWall(config, Math.sign(degrees) * Math.ceil(Math.abs(degrees) / 90 - 1e-6)) ?? {};
  return tvEdited(config, { rotation: resolveScreenRotation(tv) + degrees });
}

/** Whether a piece stands along the TV wall: a screen there faces the room, whichever way round the piece was put. */
export const atTvWall = (piece: Parameters<typeof boxAround>[0]) => (piece.rotation ?? 0) % 180 === 0 && boxAround(piece).y0 <= AT_WALL;

/** The piece as a screen on it has it, with `back` how far its back is from where one at 0 has its own: put with its
 *  front to a wall and its back to none it is the wrong way round, since nobody sees the screen from in between. */
export function rightWayRound<T extends Omit<FurniturePlacement, "id" | "type">>(piece: T, back: 0 | 180, config: RoomMapConfig): T {
  const atWall = (turn: number) => wallBehind({ ...piece, id: "", type: "other", rotation: (piece.rotation ?? 0) + turn }, config) <= piece.height / 2 + AT_WALL;
  return atWall(back + 180) && !atWall(back) ? { ...piece, rotation: ((piece.rotation ?? 0) + 180) % 360 } : piece;
}

/** A new screen let go with its middle there: a monitor faces who sits at the desk it is on, a TV out of the wall it
 *  hangs on, any other into the room. */
export function screenDropped(config: RoomMapConfig, kind: ScreenKind, at: RoomCorner): TvAnchorPlacement {
  const { widthMeters, depthMeters } = config.dimensions;
  const { x, y, width, depth } = dropRect({ kind }, at, { width: widthMeters, depth: depthMeters });
  const placed: TvAnchorPlacement = { x, y, width, height: depth, screenKind: kind };
  const there = { ...config, tvAnchor: { ...placed, ...middled(placed, at) } };
  const desk = kind === SCREEN_KINDS.MONITOR ? monitorOnDesk(there)?.desk : undefined;
  const run = desk && coveredPieces(desk)[0]!;
  const faces = kind === SCREEN_KINDS.TV ? facesCarriedTo(there, at, 0) : run && !atTvWall(run) ? (rightWayRound(run, 180, config).rotation ?? 0) + 180 : 180;
  return faces % 360 === 180 ? placed : (tvEdited(there, { rotation: faces }).tvAnchor ?? placed);
}
