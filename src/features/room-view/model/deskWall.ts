// Whether a desk fixed to the wall has one where it stands, and how far behind a monitor one runs.
import { DESK_SHAPES, type DeskShape, type FurniturePlacement, resolveRoomFootprint, type RoomMapConfig } from "@/shared/contracts/roomMap";

/** As near as this a desk is against the wall. */
const TOUCH = 0.06;

/** Whether a wall runs along the edge of the piece whose way out is (`nx`, `ny`) in its own frame. */
function wallAt(item: FurniturePlacement, nx: number, ny: number, outline: ReturnType<typeof resolveRoomFootprint>): boolean {
  const a = ((item.rotation ?? 0) * Math.PI) / 180;
  const turned = (x: number, y: number) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)] as const;
  const [ex, ey] = turned((nx * item.width) / 2, (ny * item.height) / 2);
  const [ox, oy] = turned(nx, ny);
  const [x, y] = [item.x + item.width / 2 + ex, item.y + item.height / 2 + ey];
  return outline.some((p, i) => {
    const q = outline[(i + 1) % outline.length]!;
    const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const [dx, dy] = [(q.x - p.x) / length, (q.y - p.y) / length];
    const along = (x - p.x) * dx + (y - p.y) * dy;
    const off = Math.abs((x - p.x) * dy - (y - p.y) * dx);
    return Math.abs(dx * ox + dy * oy) < 0.02 && along >= 0 && along <= length && off <= TOUCH;
  });
}

/** How far behind the middle of a piece a wall runs along its back: Infinity with none, and for one it stands
 *  askew to. Its front is what is toward the TV wall while it is not turned. */
export const wallBehind = (item: FurniturePlacement, config: Pick<RoomMapConfig, "dimensions" | "footprint">): number => wallAtBack(item, config)?.off ?? Number.POSITIVE_INFINITY;

/** That wall, and where it ends to the left and to the right of the middle for who the piece faces. */
export function wallAtBack(item: FurniturePlacement, config: Pick<RoomMapConfig, "dimensions" | "footprint">): { off: number; left: number; right: number } | null {
  const a = ((item.rotation ?? 0) * Math.PI) / 180;
  const [bx, by] = [-Math.sin(a), Math.cos(a)];
  const [x, y] = [item.x + item.width / 2, item.y + item.height / 2];
  const outline = resolveRoomFootprint(config);
  const away = outline.flatMap((p, i) => {
    const q = outline[(i + 1) % outline.length]!;
    const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const [dx, dy] = [(q.x - p.x) / length, (q.y - p.y) / length];
    const along = (x - p.x) * dx + (y - p.y) * dy;
    const off = (p.x - x) * bx + (p.y - y) * by;
    if (Math.abs(dx * bx + dy * by) >= 0.02 || along < 0 || along > length || off < 0) return [];
    const ends = [p, q].map((end) => (x - end.x) * by + (end.y - y) * bx);
    return [{ off, left: Math.min(...ends), right: Math.max(...ends) }];
  });
  return away.sort((one, two) => one.off - two.off)[0] ?? null;
}

/** Which of its edges a desk there can hang from: the one behind it, for a corner desk only with a wall along its
 *  wing as well; a straight one from its front too, since nothing tells the two apart but the sitter. */
export function deskHangs(item: FurniturePlacement, shape: DeskShape, config: Pick<RoomMapConfig, "dimensions" | "footprint">): "back" | "front" | null {
  const outline = resolveRoomFootprint(config);
  if (shape === DESK_SHAPES.STRAIGHT && !wallAt(item, 0, -1, outline)) return wallAt(item, 0, 1, outline) ? "front" : null;
  if (!wallAt(item, 0, -1, outline)) return null;
  if (shape === DESK_SHAPES.CORNER_LEFT) return wallAt(item, -1, 0, outline) ? "back" : null;
  if (shape === DESK_SHAPES.CORNER_RIGHT) return wallAt(item, 1, 0, outline) ? "back" : null;
  return "back";
}
