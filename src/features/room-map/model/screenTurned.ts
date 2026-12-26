// The followed screen turned and hung: by itself, with the desk it stands on, and from wall to wall.
import { classifyFurniture, type FurnitureModel, monitorOnDesk, WALL_REACH } from "@/features/room-view/model/furnitureModel";
import { screenHold } from "@/features/room-view/model/screenHold";
import { type FurniturePlacement, resolveRoomFootprint, resolveScreenRotation, type RoomCorner, type RoomMapConfig, SCREEN_KINDS, screenTurn, type TvAnchorPlacement, withScreenRotation } from "@/shared/contracts/roomMap";

import { tvEdited } from "./backlight";
import { furnitureObjectId } from "./objectId";
import { anchorWallItem, wallFacing } from "./roomStructures";

/** Where a screen faces once it has turned by `degrees`, with `desk` where that one turned under it. A desk an older
 *  build turned left its monitor facing the room: the first turn sets that one to who sits there, or a desk put
 *  straight again would have left it at the wall. */
export function facesAfter(tv: TvAnchorPlacement, degrees: number, desk?: FurniturePlacement): number {
  const stood = desk?.rotation ?? 0;
  const left = degrees !== 0 && screenTurn(tv) === 0 && stood % 180 !== 0;
  return (left ? stood + 180 : resolveScreenRotation(tv)) + degrees;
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

/** The TV on the next wall round that it fits on, as far along that as it hung along its own and as far off it. */
function onNextWall(config: RoomMapConfig, walls: number): Partial<RoomMapConfig> | null {
  const tv = config.tvAnchor!;
  const corners = resolveRoomFootprint(config);
  const n = corners.length;
  const middle = { x: tv.x + tv.width / 2, y: tv.y + tv.height / 2 };
  const own = corners
    .map((_, edge) => wallAt(config, edge))
    .filter((wall) => wall && facesFrom(wall) % 360 === resolveScreenRotation(tv))
    .sort((a, b) => offWall(a!, middle) - offWall(b!, middle))[0];
  if (!own) return null;
  const along = (wall: NonNullable<ReturnType<typeof wallAt>>, at: RoomCorner) => {
    const from = corners[wall.edge]!;
    return wall.alongX ? Math.abs(at.x - from.x) : Math.abs(at.y - from.y);
  };
  const share = along(own, middle) / (own.hi - own.lo);
  const off = offWall(own, middle);
  let [edge, left] = [own.edge, Math.abs(walls)];
  for (let i = 0; left > 0 && i < 4 * n; i++) {
    edge = (edge + Math.sign(walls) + n) % n;
    const next = wallAt(config, edge);
    if (next && next.hi - next.lo >= tv.width) left -= 1;
  }
  const wall = wallAt(config, edge)!;
  const [from, to] = [corners[edge]!, corners[(edge + 1) % n]!];
  const half = tv.width / 2 / (wall.hi - wall.lo);
  const at = Math.min(Math.max(share, half), 1 - half);
  const x = from.x + (to.x - from.x) * at + (wall.alongX ? 0 : wall.inward * off);
  const y = from.y + (to.y - from.y) * at + (wall.alongX ? wall.inward * off : 0);
  return tvEdited(config, { ...middled(tv, { x, y }), rotation: facesFrom(wall) });
}

const offWall = (wall: { alongX: boolean; at: number }, { x, y }: RoomCorner) => Math.abs((wall.alongX ? y : x) - wall.at);

/** Wall `edge` of the room, by its middle. */
function wallAt(config: RoomMapConfig, edge: number) {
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
