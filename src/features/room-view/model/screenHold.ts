// How the captured screen is held: on the wall, on what stands under it, or by its desk's edge. Free of
// three.js, since the room builds it, the plan draws it and the card says when a picked style cannot show.
import {
  type FurniturePlacement,
  type RoomMapConfig,
  resolveFurnitureTop,
  resolveScreenAspect,
  resolveScreenKind,
  resolveScreenStyle,
  SCREEN_KINDS,
  SCREEN_STYLES,
  SCREEN_STYLES_OF,
  type ScreenKind,
  type ScreenStyle,
  screenHeightPerWidth,
} from "@/shared/contracts/roomMap";

import { classifyFurniture, type FurnitureModel, monitorOnDesk, placedSurfaceTop } from "./furnitureModel";
import { tvMountHeight } from "./roomSpace";

/** A screen this close to the TV wall hangs on it; further out it stands in the room. */
const WALL_REACH = 0.4;
export const TV_UNIT_HEIGHT = 0.46;
export const TV_UNIT_DEPTH = 0.42;
/** A monitor's panel stands this far in from its desk's back. */
const MONITOR_SETBACK = 0.14;
/** Below this over what it stands on a TV keeps its feet; higher, by a wall, it hangs there. */
const FEET_MAX = 0.12;
/** How far a monitor's own stand reaches up, and a TV's when it was given a plate: a TV over its unit is
 *  mostly higher than its feet reach, and a plate picked for it would never have shown. */
const STAND_MAX = 0.35;

/** `none`: hung lower than the top under it, it has nothing to stand on. */
export type ScreenHeldBy = "wall" | "feet" | "plate" | "column" | "disc" | "arm" | "none";

export interface ScreenHold {
  kind: ScreenKind;
  style: ScreenStyle;
  by: ScreenHeldBy;
  /** Where its middle is drawn: on the plan, and over the floor. */
  x: number;
  y: number;
  mount: number;
  width: number;
  height: number;
  /** The desk a monitor stands on. */
  desk: FurniturePlacement | null;
  /** The unit drawn for a TV with nothing under it, on the plan. */
  unit: { x: number; y: number; width: number; depth: number } | null;
  /** The top under it, and how far over that its lower edge is. */
  support: number;
  gap: number;
  /** From its middle to the TV wall. */
  toWall: number;
}

/** `plain` reads the screen as if it named no style. Null in a room with no screen. */
export function screenHold(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config), plain = false): ScreenHold | null {
  const tv = config.tvAnchor;
  if (!tv) return null;
  const dims = config.dimensions;
  const width = tv.width;
  const height = width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect));
  const onDesk = monitorOnDesk(config, models);
  // The user's pick wins; absent, a desk under the screen makes it a monitor.
  const kind = resolveScreenKind(tv.screenKind) ?? (onDesk ? SCREEN_KINDS.MONITOR : SCREEN_KINDS.TV);
  const monitor = kind === SCREEN_KINDS.MONITOR;
  const style = plain ? SCREEN_STYLES_OF[kind][0] : resolveScreenStyle(tv.screenStyle, kind);
  const x = tv.x + width / 2;
  const at = tv.y + tv.height / 2;
  let y = at;
  let mount = tvMountHeight(tv, dims);
  if (onDesk) {
    const { desk, resting, lowest } = onDesk;
    // The room's 40% default sank a wide monitor into the desk and floated a small one on a pole:
    // with no height of its own it stands on the desk, and a set height never goes through the top.
    mount = tv.mountHeightMeters == null ? resting : Math.max(mount, lowest);
    // On the top, near its back, where a desk's monitor stands; a turned desk keeps the plan's spot.
    if ((desk.rotation ?? 0) % 180 === 0 && desk.height > MONITOR_SETBACK * 2) {
      y = Math.min(Math.max(y, desk.y + MONITOR_SETBACK), desk.y + desk.height - MONITOR_SETBACK);
    }
  }
  const bottom = mount - height / 2;
  const onWall = y <= WALL_REACH;

  // What is under it: the desk, the piece it stands over, a unit of its own, or the floor.
  const under = config.furniture.reduce((top, f) => {
    const model = models.get(f.id);
    if (!model || x < f.x || x > f.x + f.width || at < f.y - 0.3 || at > f.y + f.height) return top;
    return Math.max(top, placedSurfaceTop(model, resolveFurnitureTop(f)));
  }, 0);
  let support = onDesk?.top ?? under;
  let unit: ScreenHold["unit"] = null;
  if (!monitor && under === 0 && bottom >= TV_UNIT_HEIGHT + 0.02) {
    const unitW = Math.min(Math.max(width * 1.15, 0.9), dims.widthMeters - 0.1);
    unit = { x: x - unitW / 2, y: onWall ? 0.02 : y - 0.16, width: unitW, depth: TV_UNIT_DEPTH };
    support = TV_UNIT_HEIGHT;
  }
  const gap = bottom - support;
  // Hung lower than the top of what is under it, the screen has nothing to stand on: feet or a stand
  // came out of the glass.
  const sunk = gap < -0.005;

  let by: ScreenHeldBy;
  const plate = style === SCREEN_STYLES.PLATE;
  if (style === SCREEN_STYLES.ARM && onDesk) by = "arm";
  // A framed TV is hung as a picture is.
  else if (onWall && (sunk || style === SCREEN_STYLES.FRAME || gap > (monitor || plate ? STAND_MAX : FEET_MAX))) by = "wall";
  else if (sunk) by = "none";
  else if (plate && gap <= STAND_MAX) by = "plate";
  else if (monitor) by = style === SCREEN_STYLES.DISC ? "disc" : "column";
  else by = gap > 0.3 ? "column" : "feet";
  return { kind, style, by, x, y, mount, width, height, desk: onDesk?.desk ?? null, unit, support, gap, toWall: y };
}

const ARM_SPAN = 0.5;
const ARM_IN = 0.03;

/** Where a desk arm's post stands, from the screen's middle on the plan: clamped to the edge behind the
 *  screen, a quarter of its width to the right as seen from the front, else to the left or the middle where
 *  the desk ends sooner. `turn` is the edge's, in degrees; further than an arm reaches it goes through the
 *  top instead (`clamped` false). */
export function armPost({ desk, x, y, width }: Pick<ScreenHold, "desk" | "x" | "y" | "width">): { dx: number; dy: number; turn: number; clamped: boolean } | null {
  if (!desk) return null;
  const a = ((desk.rotation ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  const [hw, hd] = [desk.width / 2, desk.height / 2];
  const [ox, oy] = [x - desk.x - hw, y - desk.y - hd];
  const side = Math.min(width * 0.28, 0.24);
  for (const dx of [side, -side, 0]) {
    // The point beside the screen in the desk's own frame, and from there toward the TV wall to its edge.
    const px = (ox + dx) * cos + oy * sin;
    const py = -(ox + dx) * sin + oy * cos;
    if (dx !== 0 && (Math.abs(px) > hw - 0.05 || Math.abs(py) > hd)) continue;
    const toX = Math.abs(sin) < 1e-6 ? Number.POSITIVE_INFINITY : ((sin < 0 ? hw : -hw) - px) / -sin;
    const toY = Math.abs(cos) < 1e-6 ? Number.POSITIVE_INFINITY : ((cos > 0 ? -hd : hd) - py) / -cos;
    const back = Math.max(Math.min(toX, toY), 0) - ARM_IN;
    const reach = Math.sqrt(ARM_SPAN ** 2 - dx * dx);
    if (back > reach) return { dx, dy: -reach, turn: 0, clamped: false };
    const edge = toX < toY ? (sin < 0 ? 90 : -90) : cos > 0 ? 0 : 180;
    return { dx, dy: -back, turn: (desk.rotation ?? 0) + edge, clamped: true };
  }
  return null;
}

/** Whether a style other than the kind's own was picked and nothing of it is drawn. */
export function screenStyleUnseen({ kind, style, by }: ScreenHold): boolean {
  return style !== SCREEN_STYLES_OF[kind][0] && style !== SCREEN_STYLES.FRAME && by !== style;
}
