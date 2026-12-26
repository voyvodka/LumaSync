// How the captured screen is held: on the wall, on what stands under it, or by its desk's edge. Free of
// three.js, since the room builds it, the flat picture draws it and the card says when a picked style cannot show.
import {
  type FurniturePlacement,
  type RoomMapConfig,
  resolveScreenAspect,
  resolveScreenKind,
  resolveScreenStyle,
  resolveScreenTilt,
  SCREEN_KINDS,
  SCREEN_STYLES,
  SCREEN_STYLES_OF,
  type ScreenKind,
  type ScreenStyle,
  screenHeightPerWidth,
  screenTurn,
} from "@/shared/contracts/roomMap";

import { classifyFurniture, deskPartUnder, drawnTvUnit, type FurnitureModel, type MonitorModel, monitorOnDesk, type DrawnUnit, screenToWall, topUnderScreen, TV_UNIT_HEIGHT, WALL_REACH } from "./furnitureModel";
import { tvMountHeight } from "./roomSpace";
import { FOLLOWED, sharedStands, sharesStand, type StandPole, withinArms } from "./sharedStand";
import { middleOf, pieceTurnedAbout, turnedAbout } from "./screenFrame";

/** A monitor's panel stands this far in from its desk's back. */
export const MONITOR_SETBACK = 0.14;
/** Below this over what it stands on a TV keeps its feet; higher, by a wall, it hangs there. */
const FEET_MAX = 0.12;
/** How far a monitor's own stand reaches up, and a TV's when it was given a plate: a TV over its unit is
 *  mostly higher than its feet reach, and a plate picked for it would never have shown. */
const STAND_MAX = 0.35;

/** `none`: hung lower than the top under it, it has nothing to stand on. */
export type ScreenHeldBy = "wall" | "feet" | "plate" | "column" | "disc" | "arm" | "pole" | "none";

export interface ScreenHold {
  kind: ScreenKind;
  style: ScreenStyle;
  by: ScreenHeldBy;
  /** Where its middle is drawn: on the plan, and over the floor. */
  x: number;
  y: number;
  /** Degrees off facing the room; none for one with no angle. */
  turn?: number;
  mount: number;
  width: number;
  height: number;
  /** The desk a monitor stands on. */
  desk: FurniturePlacement | null;
  /** The part of it the screen is on: a corner desk's run or wing, else the whole desk. */
  part: FurniturePlacement | null;
  /** The unit drawn for a TV with nothing under it, on the plan. */
  unit: DrawnUnit | null;
  /** The top under it, and how far over that its lower edge is. */
  support: number;
  gap: number;
  /** From its middle to the wall behind it: the TV wall for one with no angle, Infinity with none behind. */
  toWall: number;
  /** The stand it shares, or has to itself. */
  pole?: StandPole;
  tilt?: number;
}

/** What holds it as it lies from a screen that faces the plan's foot, about its own middle: what is drawn of a screen is
 *  drawn so, and turned with it. */
export const heldFacingFoot = (hold: ScreenHold, about = { x: hold.x, y: hold.y }): ScreenHold =>
  hold.turn === undefined ? hold : { ...hold, ...about, part: hold.part && pieceTurnedAbout(hold.part, { x: about.x, y: about.y }, -hold.turn) };

/** `plain` reads the screen as if it named no style. Null in a room with no screen. */
export function screenHold(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config), plain = false): ScreenHold | null {
  const hold = heldAlone(config, models, plain);
  return hold?.by === "pole" ? { ...hold, pole: sharedStands(config, models, hold).get(FOLLOWED) } : hold;
}

/** The monitors on two-arm stands, by their pieces' ids and `FOLLOWED`. */
export const standsIn = (config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config)): ReadonlyMap<string, StandPole> => sharedStands(config, models, heldAlone(config, models, false));

/** `withinArms` for a room as it stands. */
export const armMates = (config: RoomMapConfig, key: string): string[] => {
  const models = classifyFurniture(config);
  return withinArms(config, models, heldAlone(config, models, false), key);
};

function heldAlone(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>, plain: boolean): ScreenHold | null {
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
  const turn = screenTurn(tv);
  let x = tv.x + width / 2;
  let y = tv.y + tv.height / 2;
  let mount = tvMountHeight(tv, dims);
  const part = onDesk && deskPartUnder(onDesk.desk, x, y);
  if (onDesk && part) {
    const { resting, lowest } = onDesk;
    // The room's 40% default sank a wide monitor into the desk and floated a small one on a pole:
    // with no height of its own it stands on the desk, and a set height never goes through the top.
    mount = tv.mountHeightMeters == null ? resting : Math.max(mount, lowest);
    // On the top, near its back, where a desk's monitor stands; a turned desk keeps the plan's spot.
    if (turn !== 0) ({ x, y } = inFromEnds(part, { x, y }));
    else if ((part.rotation ?? 0) % 180 === 0 && part.height > MONITOR_SETBACK * 2) {
      y = Math.min(Math.max(y, part.y + MONITOR_SETBACK), part.y + part.height - MONITOR_SETBACK);
    }
  }
  const bottom = mount - height / 2;
  const toWall = screenToWall(tv, { x, y }, config);
  const onWall = toWall <= WALL_REACH;

  // What is under it: the desk, the piece it stands over, a unit of its own, or the floor.
  const unit = drawnTvUnit(config, models);
  const support = onDesk?.top ?? (unit ? TV_UNIT_HEIGHT : topUnderScreen(config, models));
  const gap = bottom - support;
  // Hung lower than the top of what is under it, the screen has nothing to stand on: feet or a stand
  // came out of the glass.
  const sunk = gap < -0.005;

  let by: ScreenHeldBy;
  const plate = style === SCREEN_STYLES.PLATE;
  if (sharesStand(style) && onDesk) by = "pole";
  else if (style === SCREEN_STYLES.ARM && onDesk) by = "arm";
  // A framed TV is hung as a picture is.
  else if (onWall && (sunk || style === SCREEN_STYLES.FRAME || gap > (monitor || plate ? STAND_MAX : FEET_MAX))) by = "wall";
  else if (sunk) by = "none";
  else if (plate && gap <= STAND_MAX) by = "plate";
  else if (monitor) by = style === SCREEN_STYLES.DISC ? "disc" : "column";
  else by = gap > 0.3 ? "column" : "feet";
  return { kind, style, by, x, y, ...(turn !== 0 && { turn }), mount, width, height, desk: onDesk?.desk ?? null, part, unit, support, gap, toWall, ...(resolveScreenTilt(tv) !== 0 && { tilt: resolveScreenTilt(tv) }) };
}

/** A point on a desk's part, brought in from its back and its front as far as a monitor stands: the spot stays one while
 *  the panel is turned on it. */
function inFromEnds(part: FurniturePlacement, at: { x: number; y: number }): { x: number; y: number } {
  if (part.height <= MONITOR_SETBACK * 2) return at;
  const { x, y } = turnedAbout(middleOf(part), -(part.rotation ?? 0))(at);
  const held = Math.min(Math.max(y, part.y + MONITOR_SETBACK), part.y + part.height - MONITOR_SETBACK);
  return held === y ? at : turnedAbout(middleOf(part), part.rotation ?? 0)({ x, y: held });
}

/** The same for a monitor the lights do not follow, as it stands by itself: its middle at 0 and facing the plan's
 *  foot, on a top at 0. An arm needs a desk to be clamped to, as the followed one's does. */
export function monitorHold({ width, tall, style, mount, part, toWall, pole, tilt }: MonitorModel): ScreenHold {
  const gap = mount - tall / 2;
  const by = sharesStand(style) && part ? "pole" : style === SCREEN_STYLES.ARM && part ? "arm" : gap > STAND_MAX && toWall <= WALL_REACH ? "wall" : style === SCREEN_STYLES.DISC ? "disc" : "column";
  return { kind: SCREEN_KINDS.MONITOR, style, by, x: 0, y: 0, mount, width, height: tall, desk: part, part, unit: null, support: 0, gap, toWall, pole, tilt };
}

const ARM_SPAN = 0.5;
const ARM_IN = 0.03;

/** Where a desk arm's post stands, from the screen's middle on the plan: clamped to the edge behind the
 *  screen, a quarter of its width to the right as seen from the front, else to the left or the middle where
 *  the desk ends sooner. `turn` is the edge's, in degrees; further than an arm reaches it goes through the
 *  top instead (`clamped` false). */
export function armPost({ part: desk, x, y, width }: Pick<ScreenHold, "part" | "x" | "y" | "width">): { dx: number; dy: number; turn: number; clamped: boolean } | null {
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

/** What a picked style of which nothing is drawn waits for: a desk under the monitor, or the screen moved up
 *  from under the top it is over or down to it. Null where it shows, or is the kind's own. */
export function screenStyleUnseen({ kind, style, by, desk, gap }: ScreenHold): "desk" | "raise" | "lower" | null {
  if (style === SCREEN_STYLES_OF[kind][0] || style === SCREEN_STYLES.FRAME || by === style || by === "pole") return null;
  if (kind === SCREEN_KINDS.MONITOR && !desk) return "desk";
  return gap < 0 ? "raise" : "lower";
}
