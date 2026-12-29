// Which model each piece is drawn as. Free of three.js, so the room map's inspector can say what
// "Auto" reads as without loading the 3D view.
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "@/features/room-map/model/objectId";
import {
  DESK_LEG_TONES,
  DESK_LEGS,
  DESK_SHAPES,
  type DeskLegs,
  type DeskStyle,
  FURNITURE_CATALOGUE,
  FURNITURE_VARIANTS,
  type FurniturePlacement,
  type FurnitureTone,
  type FurnitureVariant,
  type RoomMapConfig,
  type TvAnchorPlacement,
  resolveDeskStyle,
  resolveFurnitureTone,
  resolveFurnitureTop,
  resolveFurnitureType,
  resolveFurnitureVariant,
  resolveScreenAspect,
  resolveScreenCurve,
  resolveScreenTilt,
  type ScreenCurve,
  resolveScreenKind,
  resolveScreenStyle,
  resolveScreenRotation,
  screenHeightPerWidth,
  screenTurn,
  SCREEN_CURVES,
  SCREEN_KINDS,
  type ScreenAspect,
  type ScreenKind,
  type ScreenStyle,
} from "@/shared/contracts/roomMap";

import type { StandPole } from "./sharedStand";

import { coveredRects, deskPlan, legsFit, type LocalRect, pieceOf } from "./deskPlan";
import { deskHangs, wallBehind } from "./deskWall";
import { tvMountHeight } from "./roomSpace";
import { facingOf, pieceTurnedAbout, turnedAbout } from "./screenFrame";

/** A desk whose shape, legs or leg colour was picked, as it is drawn: a wall one with no wall behind it stands
 *  on the steel frame (`loose`: "wing" for a corner with one behind it and none along its wing), as does one too
 *  small for its legs (`cramped`: those), and a straight one with its front to the wall, or to the back of a
 *  screen, has its drawers at the other side (`flipped`). */
export interface DeskLook extends DeskStyle {
  loose?: true | "wing";
  cramped?: DeskLegs;
  flipped?: true;
  /** The screen stands on the wing, so the keyboard is not laid behind it on the run. */
  screenOnWing?: true;
  /** The computers its legs keep clear of, in its own frame as it is drawn. */
  beneath?: readonly LocalRect[];
}

/** How a piece is drawn. The stored type says little on its own — a "table" is a desk under the
 *  screen and a coffee table in front of a sofa, a "sofa" 0.8 m wide is an armchair — so unless the
 *  user picked a model, it is read from the piece's size and what stands around it, as a person
 *  reads a floor plan. */
export type FurnitureModel =
  | { kind: "upholstered"; seats: number; arms: boolean; corner: "left" | "right" | null }
  | { kind: "diningChair" }
  | { kind: "officeChair" }
  | { kind: "bench" }
  /** `screenX`: where the screen stands along the desk, in its frame; null on a desk's return. `turned`, for a
   *  screen with an angle alone: whether it faces the desk's back. Without a `look`
   *  it is the straight one on a steel frame every room had. `bare`: nothing is drawn on it, its owner's own keyboard
   *  being there. */
  | { kind: "desk"; screenX: number | null; turned?: boolean; keys?: DeskKeys; look?: DeskLook; bare?: boolean }
  | { kind: "coffeeTable" }
  | { kind: "sideTable"; round: boolean }
  | { kind: "diningTable" }
  | { kind: "cabinet"; doors: number }
  | { kind: "bookshelf" }
  | { kind: "wardrobe" }
  | { kind: "nightstand" }
  | { kind: "tvUnit" }
  | { kind: "bed" }
  | ({ kind: "plant"; style: "topiary" | "leafy" | "palm" } & MaybeStood)
  | { kind: "rug"; round: boolean }
  | { kind: "stool" }
  | { kind: "beanbag" }
  | { kind: "dresser" }
  | { kind: "counter" }
  | { kind: "island" }
  | { kind: "fridge" }
  /** `base`: the top it stands on, which `on` names by its object id; `under`: the piece it stands beneath. */
  | { kind: "computer"; base: number; on: string | null; under: string | null }
  | { kind: "speaker"; base: number; on: string | null }
  | MonitorModel
  | { kind: "laptop"; base: number; on: string | null }
  | ({ kind: "mirror" } & MaybeStood)
  /** `base`: its board's height, where it is on its wall. */
  | { kind: "wallShelf"; base: number; on: null }
  | { kind: "radiator" }
  | ({ kind: "box" } & MaybeStood);

/** What stands on the floor, and small enough on another piece: `base` its top and `on` its object id. */
interface MaybeStood {
  base?: number;
  on?: string;
}

/** Where a second monitor stands along a desk the followed screen is not on, for the keyboard before it, and whether
 *  it faces the desk's back, which is then the side its sitter is on. `screenX` stays the followed screen's: its desk
 *  is found by that. */
export interface DeskKeys {
  x: number;
  turned: boolean;
}

/** A monitor the lights do not follow, on what is under it. Heights are over that: `tall` its panel's own and
 *  `mount` where the panel's middle is drawn. `part` is the desk behind and under it, or that corner desk's run or
 *  wing, as it lies from the monitor's middle with the monitor facing the plan's foot; `toWall` how far behind it a
 *  wall runs, for one too far or at another angle Infinity. */
export interface MonitorModel {
  kind: "monitor";
  base: number;
  on: string | null;
  width: number;
  aspect: ScreenAspect;
  curve?: ScreenCurve;
  tilt?: number;
  /** The two-arm stand it is on. */
  pole?: StandPole;
  style: ScreenStyle;
  tall: number;
  mount: number;
  part: FurniturePlacement | null;
  toWall: number;
}

/** Where a seat stops being a chair and becomes an armchair; also the narrowest piece with arms. */
const ARMCHAIR_MIN_WIDTH = 0.62;
/** A seat cushion's width; a sofa gets as many as fit between its arms. */
const SEAT_WIDTH = 0.62;
const MAX_SEATS = 5;
const SIDE_TABLE_MAX_SIDE = 0.65;
const COFFEE_TABLE_MAX_AREA = 1.6;
/** How far from a sofa a low table still reads as its coffee table. */
const COFFEE_TABLE_REACH = 1.8;
/** How close a table must stand to a desk to read as its return (an L desk). */
const DESK_RETURN_GAP = 0.08;
/** How close a small chair must stand to a desk to read as its office chair. */
const OFFICE_CHAIR_REACH = 1.0;
/** A screen whose bottom edge is lower than this is not standing on a desk. */
const MONITOR_MIN_BOTTOM = 0.55;
export const DESK_TOP = 0.755;

interface Rect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function centreOf(item: FurniturePlacement): { x: number; y: number } {
  return { x: item.x + item.width / 2, y: item.y + item.height / 2 };
}

/** The footprint's bounding box in room metres, rotation included. */
function boundsOf(item: FurniturePlacement): Rect {
  const { x, y } = centreOf(item);
  const a = ((item.rotation ?? 0) * Math.PI) / 180;
  const hw = (Math.abs(Math.cos(a)) * item.width + Math.abs(Math.sin(a)) * item.height) / 2;
  const hh = (Math.abs(Math.sin(a)) * item.width + Math.abs(Math.cos(a)) * item.height) / 2;
  return { x0: x - hw, x1: x + hw, y0: y - hh, y1: y + hh };
}

function gapBetween(a: Rect, b: Rect): number {
  const gx = Math.max(0, a.x0 - b.x1, b.x0 - a.x1);
  const gy = Math.max(0, a.y0 - b.y1, b.y0 - a.y1);
  return Math.hypot(gx, gy);
}

/** A room point in the piece's own frame: x across its width, y across its depth. */
function toLocal(item: FurniturePlacement, px: number, py: number): { x: number; y: number } {
  const c = centreOf(item);
  const a = (-(item.rotation ?? 0) * Math.PI) / 180;
  const dx = px - c.x;
  const dy = py - c.y;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}

/** The rectangle of what the piece covers that a plan point is over, given `dx` and `dy` more room; or none. */
function rectUnder(item: FurniturePlacement, px: number, py: number, dx = 0, dy = 0): LocalRect | undefined {
  const at = toLocal(item, px, py);
  const rects = coveredRects(item);
  // A corner desk's two meet at a line a rounded sum can fall beside.
  const seam = rects.length > 1 ? 1e-9 : 0;
  return rects.find((r) => Math.abs(at.x - r.x) <= r.hw + dx + seam && Math.abs(at.y - r.y) <= r.hd + dy + seam);
}

const covers = (item: FurniturePlacement, px: number, py: number, beside = 0): boolean => rectUnder(item, px, py, beside, beside) !== undefined;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export const armWidth = (width: number) => clamp(width * 0.085, 0.1, 0.2);

export const CORNER_LEAST = [1.6, 1.3] as const;
/** An L needs room for its chaise beside the back run; a smaller piece is built straight, in the
 *  3D room and in the flat picture alike. */
export const cornerFits = (width: number, depth: number) => width >= CORNER_LEAST[0] && depth >= CORNER_LEAST[1];

/** An L's back run's depth and its chaise's width. */
export const cornerRun = (width: number, depth: number) => ({ runD: Math.min(0.98, depth * 0.55), chaiseW: clamp(width * 0.38, 0.8, 1.0) });

/** How much of a TV unit is the open bay between its two wings; a short one is all doors. */
export const tvUnitBay = (width: number) => (width >= 1.1 ? width * 0.36 : 0);

/** The radius a screen is bent to, or null for a flat one: 1.8 m or 1 m for a monitor, 3 m for a TV, as they are sold. A
 *  very wide one is bent more gently, since its half width has to fit inside the radius. */
export function screenBend(kind: ScreenKind, aspect: ScreenAspect, width: number, stored?: unknown): number | null {
  const curve = resolveScreenCurve(stored) ?? curveUnsaid(kind, aspect);
  if (curve === SCREEN_CURVES.FLAT) return null;
  if (kind === SCREEN_KINDS.TV) return Math.max(3, width);
  return curve === SCREEN_CURVES.STRONG ? Math.max(1, width * 0.7) : Math.max(1.8, width);
}
/** With no bend picked, only a monitor made much wider than 16:9 has one. */
export const curveUnsaid = (kind: ScreenKind, aspect: ScreenAspect): ScreenCurve =>
  kind === SCREEN_KINDS.MONITOR && screenHeightPerWidth(aspect) < 0.45 ? SCREEN_CURVES.SLIGHT : SCREEN_CURVES.FLAT;

/** A door every half metre or so, in the flat picture and in the room. */
export const wardrobeDoors = (width: number) => clamp(Math.round(width / 0.5), 2, 12);

function seating(width: number, corner: "left" | "right" | null = null): FurnitureModel {
  const arms = width >= ARMCHAIR_MIN_WIDTH;
  const inner = width - 2 * (arms ? armWidth(width) : 0);
  return { kind: "upholstered", seats: clamp(Math.round(inner / SEAT_WIDTH), 1, MAX_SEATS), arms, corner };
}

interface ScreenSpot {
  x: number;
  y: number;
  bottom: number;
  /** Degrees off facing the room. */
  turn: number;
}

function screenSpot(config: RoomMapConfig): ScreenSpot | null {
  const tv = config.tvAnchor;
  if (!tv) return null;
  const height = tv.width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect));
  return {
    x: tv.x + tv.width / 2,
    y: tv.y + tv.height / 2,
    bottom: tvMountHeight(tv, config.dimensions) - height / 2,
    turn: screenTurn(tv),
  };
}

/** True when the screen stands over this table — monitor height above it, its centre over the top. */
function screenOver(table: FurniturePlacement, screen: ScreenSpot | null, monitor: boolean): number | null {
  if (!screen || (!monitor && screen.bottom < MONITOR_MIN_BOTTOM)) return null;
  if (!rectUnder(table, screen.x, screen.y, 0.05, 0.3)) return null;
  return clamp(toLocal(table, screen.x, screen.y).x, -table.width / 2, table.width / 2);
}

/** The part of a desk a screen at that point stands on, as a piece of its own: a corner desk's run or its wing. */
export function deskPartUnder(desk: FurniturePlacement, x: number, y: number): FurniturePlacement {
  const rects = coveredRects(desk);
  return rects.length === 1 ? desk : pieceOf(desk, rectUnder(desk, x, y) ?? rectUnder(desk, x, y, 0.05, 0.3) ?? rects[0]!);
}

function computersBeneath(desk: FurniturePlacement, items: readonly FurniturePlacement[]): LocalRect[] {
  const top = resolveFurnitureTop(desk) ?? DESK_TOP;
  return items.flatMap((item) => {
    const c = centreOf(item);
    if (resolveFurnitureVariant(item) !== FURNITURE_VARIANTS.COMPUTER || computerHeight(item) > top - DESK_TOP_THICK || !covers(desk, c.x, c.y)) return [];
    const at = toLocal(desk, c.x, c.y);
    const { x0, x1, y0, y1 } = boundsOf({ ...item, rotation: (item.rotation ?? 0) - (desk.rotation ?? 0) });
    return [{ ...at, hw: (x1 - x0) / 2, hd: (y1 - y0) / 2 }];
  });
}

/** The first second monitor on this table, on a corner desk's run and not its wing. */
function keysOn(table: FurniturePlacement, items: readonly FurniturePlacement[]): DeskKeys | null {
  const run = coveredRects(table)[0]!;
  for (const item of items) {
    if (resolveFurnitureVariant(item) !== FURNITURE_VARIANTS.MONITOR) continue;
    const at = toLocal(table, centreOf(item).x, centreOf(item).y);
    if (Math.abs(at.x - run.x) > run.hw || Math.abs(at.y - run.y) > run.hd) continue;
    return { x: at.x, turned: Math.cos((((table.rotation ?? 0) - (item.rotation ?? 0)) * Math.PI) / 180) > 1e-6 };
  }
  return null;
}

function deskModel(item: FurniturePlacement, screenX: number | null, screen: ScreenSpot | null, config: RoomMapConfig): FurnitureModel {
  const style = resolveDeskStyle(item);
  const own = screenX === null ? keysOn(item, config.furniture) : null;
  const keys = own && { keys: own };
  // The side its sitter is on is the one the screen faces: the room's, for one with no angle, however the desk is turned.
  const turned = Math.cos((((item.rotation ?? 0) - (screen?.turn ?? 0)) * Math.PI) / 180) < -1e-6;
  const facing = screenX !== null && screen?.turn ? { turned } : null;
  if (!style) return { kind: "desk", screenX, ...facing, ...keys };
  const { shape, runD, wing } = deskPlan(item.width, item.height, style.shape);
  const look: DeskLook = { ...style, shape };
  const edge = deskHangs(item, shape, config);
  if (style.legs === DESK_LEGS.WALL && edge === null) {
    const wingOnly = wing !== 0 && deskHangs(item, DESK_SHAPES.CURVED, config) !== null;
    Object.assign(look, { legs: DESK_LEGS.FRAME, loose: wingOnly ? "wing" : true });
  } else if (!legsFit(style.legs, item.width, runD)) Object.assign(look, { legs: DESK_LEGS.FRAME, cramped: style.legs });
  if (edge === "front" && (look.legs === DESK_LEGS.WALL || (screenX === null && !own))) look.flipped = true;
  if (look.legs !== DESK_LEGS.WALL) {
    if (look.shape === DESK_SHAPES.STRAIGHT && (own ? own.turned : screenX !== null && turned)) look.flipped = true;
    const beneath = look.legs === DESK_LEGS.LIFT || look.legs === DESK_LEGS.DRAWERS ? computersBeneath(item, config.furniture) : [];
    if (beneath.length > 0) look.beneath = look.flipped ? beneath.map((b) => ({ ...b, x: -b.x, y: -b.y })) : beneath;
  }
  if (screenX !== null && screen) {
    const [run, wing] = coveredRects(item);
    if (wing && toLocal(item, screen.x, screen.y).y > run!.y + run!.hd + 0.3) look.screenOnWing = true;
  }
  return { kind: "desk", screenX, ...facing, ...keys, look };
}

const readAlready = new WeakMap<RoomMapConfig, ReadonlyMap<string, FurnitureModel>>();

/** Reads every piece's model: the user's pick when there is one, else its size and neighbours. Once for each state of a
 *  room: one edit asks several times. */
export function classifyFurniture(config: RoomMapConfig): ReadonlyMap<string, FurnitureModel> {
  let models = readAlready.get(config);
  if (!models) readAlready.set(config, (models = readModels(config)));
  return models;
}

function readModels(config: RoomMapConfig): Map<string, FurnitureModel> {
  const models = new Map<string, FurnitureModel>();
  const items = config.furniture;
  const screen = screenSpot(config);
  const monitor = resolveScreenKind(config.tvAnchor?.screenKind) === SCREEN_KINDS.MONITOR;
  const typed = items.map((item) => ({ item, type: resolveFurnitureType(item.type), variant: resolveFurnitureVariant(item) }));

  const sofas = typed
    .filter(({ item, type }) => type === "sofa" || (type === "chair" && item.width > ARMCHAIR_MIN_WIDTH && item.height >= 0.45))
    .map(({ item }) => item);

  for (const { item, type, variant } of typed) {
    if (type !== "sofa") continue;
    const corner = variant === FURNITURE_VARIANTS.CORNER_LEFT ? "left" : variant === FURNITURE_VARIANTS.CORNER_RIGHT ? "right" : null;
    models.set(item.id, seating(item.width, corner));
  }

  // Tables: an explicit pick first, then the reading — desks before their returns, so a return
  // can find the desk it touches.
  const desks: FurniturePlacement[] = [];
  const tables = typed.filter(({ type }) => type === "table");
  for (const { item, variant } of tables) {
    // A shape or legs of its own say desk by themselves, with the screen over it or gone from there.
    if (variant === FURNITURE_VARIANTS.DESK || resolveDeskStyle(item)) {
      models.set(item.id, deskModel(item, screenOver(item, screen, true), screen, config));
      desks.push(item);
    } else if (variant === FURNITURE_VARIANTS.COFFEE) {
      models.set(item.id, { kind: "coffeeTable" });
    } else if (variant === FURNITURE_VARIANTS.DINING) {
      models.set(item.id, { kind: "diningTable" });
    } else if (variant === FURNITURE_VARIANTS.SIDE) {
      models.set(item.id, { kind: "sideTable", round: Math.abs(item.width - item.height) < 0.12 });
    }
  }
  for (const { item } of tables) {
    if (models.has(item.id)) continue;
    const screenX = screenOver(item, screen, monitor);
    if (screenX !== null || keysOn(item, items)) {
      models.set(item.id, deskModel(item, screenX, screen, config));
      desks.push(item);
    }
  }
  for (const { item } of tables) {
    if (models.has(item.id)) continue;
    if (desks.some((desk) => gapBetween(boundsOf(item), boundsOf(desk)) <= DESK_RETURN_GAP)) {
      models.set(item.id, deskModel(item, null, screen, config));
      desks.push(item);
    }
  }
  for (const { item } of tables) {
    if (models.has(item.id)) continue;
    if (Math.max(item.width, item.height) <= SIDE_TABLE_MAX_SIDE) {
      models.set(item.id, { kind: "sideTable", round: Math.abs(item.width - item.height) < 0.12 });
      continue;
    }
    const c = centreOf(item);
    const nearSofa = sofas.some((s) => {
      const sc = centreOf(s);
      return Math.hypot(sc.x - c.x, sc.y - c.y) <= COFFEE_TABLE_REACH;
    });
    models.set(
      item.id,
      nearSofa && item.width * item.height <= COFFEE_TABLE_MAX_AREA ? { kind: "coffeeTable" } : { kind: "diningTable" },
    );
  }

  for (const { item, type, variant } of typed) {
    switch (type) {
      case "chair":
        models.set(item.id, chairModel(item, variant, desks));
        break;
      case "storage":
        models.set(item.id, storageModel(item, variant, screen));
        break;
      case "bed":
        models.set(item.id, { kind: "bed" });
        break;
      case "plant":
        models.set(item.id, {
          kind: "plant",
          style: variant === FURNITURE_VARIANTS.LEAFY ? "leafy" : variant === FURNITURE_VARIANTS.PALM ? "palm" : "topiary",
        });
        break;
      case "rug":
        models.set(item.id, {
          kind: "rug",
          round:
            variant === FURNITURE_VARIANTS.ROUND ||
            (variant === undefined && Math.abs(item.width - item.height) < 0.1),
        });
        break;
      case "kitchen":
        models.set(item.id, kitchenModel(item, variant));
        break;
      case "other":
        // The two that stand on another piece wait for every other to be read.
        if (variant === undefined) models.set(item.id, { kind: "box" });
        else if (variant === FURNITURE_VARIANTS.MIRROR || variant === FURNITURE_VARIANTS.RADIATOR) models.set(item.id, { kind: variant });
        else if (variant === FURNITURE_VARIANTS.WALL_SHELF) models.set(item.id, { kind: "wallShelf", base: resolveFurnitureTop(item) ?? WALL_SHELF_HEIGHT, on: null });
        break;
      default:
        break;
    }
  }
  for (const { item } of typed) {
    const model = models.get(item.id);
    if (!model || !isSmall(model)) continue;
    const host = hostWhole(item, items, models);
    if (host) models.set(item.id, { ...model, ...host });
  }
  for (const { item, type, variant } of typed) if (type === "other" && variant !== undefined && !models.has(item.id)) models.set(item.id, standingModel(item, variant, config, models));
  return models;
}

const isSmall = (model: FurnitureModel): model is Extract<FurnitureModel, MaybeStood & { kind: "box" | "plant" | "mirror" }> => model.kind === "box" || model.kind === "plant" || model.kind === "mirror";

/** What a box, a plant or a mirror that is all within it stands on. In a table's or a desk's outline it may as well be under it,
 *  and stays on the floor. */
const HOSTS = new Set<FurnitureModel["kind"]>(["cabinet", "bookshelf", "wardrobe", "nightstand", "dresser", "tvUnit", "counter", "island", "fridge"]);
const HOST_SLACK = 0.02;

function hostWhole(item: FurniturePlacement, items: readonly FurniturePlacement[], models: ReadonlyMap<string, FurnitureModel>): { base: number; on: string } | null {
  const { x, y } = centreOf(item);
  const corners = [-1, 1].flatMap((sx) => [-1, 1].map((sy) => pieceTurnedCorner(item, sx, sy)));
  let best: { base: number; on: string } | null = null;
  for (const host of items) {
    const model = models.get(host.id);
    if (!model || !HOSTS.has(model.kind) || !covers(host, x, y) || !corners.every((at) => covers(host, at.x, at.y, HOST_SLACK))) continue;
    const base = placedSurfaceTop(model, resolveFurnitureTop(host));
    if (!best || base > best.base) best = { base, on: furnitureObjectId(host.id) };
  }
  return best;
}

function pieceTurnedCorner(item: FurniturePlacement, sx: number, sy: number): { x: number; y: number } {
  const { x, y } = centreOf(item);
  const a = ((item.rotation ?? 0) * Math.PI) / 180;
  const [dx, dy] = [(sx * item.width) / 2, (sy * item.height) / 2];
  return { x: x + dx * Math.cos(a) - dy * Math.sin(a), y: y + dx * Math.sin(a) + dy * Math.cos(a) };
}

/** A desk's or a table's legs leave room under it; anything else reaches the floor. */
const OPEN_BELOW = new Set<FurnitureModel["kind"]>(["desk", "diningTable"]);
/** A desk's top and what hangs under it: one on the wall has a shallow body there. */
export const DESK_TOP_THICK = 0.03;
const HUNG_THICKNESS = 0.13;
const computerHeight = (item: FurniturePlacement) => resolveFurnitureTop(item) ?? COMPUTER_HEIGHT;

function monitorModel(item: FurniturePlacement, base: number, on: string | null, desk: FurniturePlacement | null, config: RoomMapConfig): MonitorModel {
  const aspect = resolveScreenAspect(item.screenAspect);
  const tall = item.width * screenHeightPerWidth(aspect);
  const top = Math.max(resolveFurnitureTop(item) ?? MONITOR_STAND + tall, MONITOR_LOWEST + tall);
  const { x, y } = centreOf(item);
  const part = desk && deskPartUnder(desk, x, y);
  // From how it stands in the room to facing the plan's foot.
  const turn = 180 - (item.rotation ?? 0);
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const at = part && { x: centreOf(part).x - x, y: centreOf(part).y - y };
  return {
    kind: "monitor",
    base,
    on,
    width: item.width,
    aspect,
    ...(resolveScreenCurve(item.screenCurve) && { curve: resolveScreenCurve(item.screenCurve) }),
    ...(resolveScreenTilt(item) !== 0 && { tilt: resolveScreenTilt(item) }),
    style: resolveScreenStyle(item.screenStyle, SCREEN_KINDS.MONITOR),
    tall,
    mount: top - tall / 2,
    part: part && at && { ...part, x: at.x * c - at.y * s - part.width / 2, y: at.x * s + at.y * c - part.height / 2, rotation: ((((part.rotation ?? 0) + turn) % 360) + 360) % 360 },
    toWall: wallBehind(item, config),
  };
}

/** A computer goes on the floor under a desk it fits beneath unless it was put on it (`onTop`), else on what is there; a speaker and a monitor always on it. */
function standingModel(item: FurniturePlacement, variant: FurnitureVariant, config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>): FurnitureModel {
  const { x, y } = centreOf(item);
  const seat = pieceAt(config.furniture, models, x, y);
  const unit = seat ? null : drawnTvUnit(config, models);
  const onUnit = unit !== null && onDrawnUnit(unit, x, y, 0);
  const on = seat ? furnitureObjectId(seat.item.id) : onUnit ? TV_ANCHOR_OBJECT_ID : null;
  const base = seat?.top ?? (onUnit ? TV_UNIT_HEIGHT : 0);
  if (variant === FURNITURE_VARIANTS.SPEAKER || variant === FURNITURE_VARIANTS.LAPTOP) return { kind: variant, base, on };
  if (variant === FURNITURE_VARIANTS.MONITOR) return monitorModel(item, base, on, seat && models.get(seat.item.id)?.kind === "desk" ? seat.item : null, config);
  const over = seat && models.get(seat.item.id)!;
  const hung = over?.kind === "desk" && over.look?.legs === DESK_LEGS.WALL;
  const beneath = item.onTop !== true && seat !== null && over !== null && OPEN_BELOW.has(over.kind) && computerHeight(item) <= seat.top - (hung ? HUNG_THICKNESS : DESK_TOP_THICK);
  return beneath ? { kind: "computer", base: 0, on: null, under: on } : { kind: "computer", base, on, under: null };
}

/** Whether it is stood on what is under it: what is made to be, and what is small enough. */
export const isStood = (model: FurnitureModel): boolean => "base" in model || isSmall(model);

/** The top a piece stands on: the floor for most. */
export const baseOf = (model: FurnitureModel | undefined): number => (model && "base" in model ? (model.base ?? 0) : 0);

/** A rug, a bed's frame edge: too low to stand anything on as a surface of its own. */
const LOWEST_SEAT = 0.05;

/** The highest piece top under a plan point, in metres, or `null` over the floor. */
export function pieceAt(
  items: readonly FurniturePlacement[],
  models: ReadonlyMap<string, FurnitureModel>,
  x: number,
  y: number,
): { item: FurniturePlacement; top: number } | null {
  let best: { item: FurniturePlacement; top: number } | null = null;
  for (const item of items) {
    const model = models.get(item.id);
    if (!model) continue;
    if (baseOf(model) > 0) continue;
    const top = placedSurfaceTop(model, resolveFurnitureTop(item));
    if (top < LOWEST_SEAT || (best && top <= best.top)) continue;
    if (covers(item, x, y)) best = { item, top };
  }
  return best;
}

export const TV_UNIT_HEIGHT = 0.46;
const TV_UNIT_DEPTH = 0.42;
/** A screen this close to the TV wall hangs on it; further out it stands in the room. */
export const WALL_REACH = 0.4;
/** A plan depth as the scene measures it from the TV wall. By way of the room's middle on purpose: rounded
 *  otherwise, a screen set right on one of the bracket's or the wall's limits was drawn the other way. */
export const offTvWall = (y: number, roomDepth: number): number => y - roomDepth / 2 - -roomDepth / 2;

/** From the screen's drawn middle to the wall behind it. For one with an angle that is the wall it has its back along,
 *  and Infinity with none; one without goes by the TV wall alone, an inner wall being none, as rooms were drawn. */
export const screenToWall = (tv: TvAnchorPlacement, at: { x: number; y: number }, config: Pick<RoomMapConfig, "dimensions" | "footprint">): number =>
  screenTurn(tv) === 0
    ? offTvWall(at.y, config.dimensions.depthMeters)
    : wallBehind({ id: "", type: "other", x: at.x - tv.width / 2, y: at.y - tv.height / 2, width: tv.width, height: tv.height, rotation: resolveScreenRotation(tv) }, config);

/** How far in front of a piece the screen still counts as over it, in steps no piece is shallow enough to fall between. */
const UNDER_SCREEN_REACH = [0, 0.1, 0.2, 0.3];

/** The piece with the highest top under the screen, a hand in front of or behind it included. */
export function pieceUnderScreen(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>): { item: FurniturePlacement; top: number } | null {
  const tv = config.tvAnchor;
  if (!tv) return null;
  const [x, y] = [tv.x + tv.width / 2, tv.y + tv.height / 2];
  const ahead = facingOf(screenTurn(tv));
  return config.furniture.reduce<{ item: FurniturePlacement; top: number } | null>((best, item) => {
    const model = models.get(item.id);
    if (!model || !UNDER_SCREEN_REACH.some((reach) => covers(item, x + ahead.x * reach, y + ahead.y * reach))) return best;
    const top = placedSurfaceTop(model, resolveFurnitureTop(item));
    return top > (best?.top ?? 0) ? { item, top } : best;
  }, null);
}

export const topUnderScreen = (config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>): number => pieceUnderScreen(config, models)?.top ?? 0;

/** `x`, `y` its corner where the screen faces the plan's foot; `about` and `turn` how it is turned from there. */
export interface DrawnUnit {
  x: number;
  y: number;
  width: number;
  depth: number;
  turn?: { about: { x: number; y: number }; degrees: number };
}

/** The unit as a piece on the plan. */
export function unitPlaced({ x, y, width, depth, turn }: DrawnUnit): { x: number; y: number; width: number; height: number; rotation?: number } {
  const box = { x, y, width, height: depth };
  return turn ? pieceTurnedAbout(box, turn.about, turn.degrees) : box;
}

/** Whether the unit reaches a plan point, `beside` it included. */
function onDrawnUnit({ x: left, y: head, width, depth, turn }: DrawnUnit, px: number, py: number, beside: number): boolean {
  const { x, y } = turn ? turnedAbout(turn.about, -turn.degrees)({ x: px, y: py }) : { x: px, y: py };
  return x >= left - beside && x <= left + width + beside && y >= head - beside && y <= head + depth + beside;
}

/** The unit the room draws under a TV that stands over nothing, on the plan; null for any other screen. */
export function drawnTvUnit(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>): DrawnUnit | null {
  const tv = config.tvAnchor;
  if (!tv || resolveScreenKind(tv.screenKind) === SCREEN_KINDS.MONITOR || monitorOnDesk(config, models) || topUnderScreen(config, models) > 0) return null;
  const spot = screenSpot(config)!;
  if (spot.bottom < TV_UNIT_HEIGHT + 0.02) return null;
  if (spot.turn !== 0) {
    const [across, down] = [Math.abs(facingOf(spot.turn).y), Math.abs(facingOf(spot.turn).x)];
    const width = Math.min(Math.max(tv.width * 1.15, 0.9), config.dimensions.widthMeters * across + config.dimensions.depthMeters * down - 0.1);
    const back = screenToWall(tv, spot, config);
    return { x: spot.x - width / 2, y: spot.y - (back <= WALL_REACH ? back - 0.02 : 0.16), width, depth: TV_UNIT_DEPTH, turn: { about: { x: spot.x, y: spot.y }, degrees: spot.turn } };
  }
  const width = Math.min(Math.max(tv.width * 1.15, 0.9), config.dimensions.widthMeters - 0.1);
  return { x: spot.x - width / 2, y: offTvWall(spot.y, config.dimensions.depthMeters) <= WALL_REACH ? 0.02 : spot.y - 0.16, width, depth: TV_UNIT_DEPTH };
}

/** How far off a piece something taped to it may be drawn: beside it, or over its top. */
const TAPED_WITHIN = 0.05;
/** How much of a bed's length, from its head, is as high as its headboard. */
const HEADBOARD = 0.15;

/** Asks whether a point of the room, `z` over the floor, lies on a piece of furniture: against one of its
 *  sides or on its top, or with `within` 0 inside it. The unit drawn under a TV is one. */
export function onAnyPiece(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>, within = TAPED_WITHIN): (at: { x: number; y: number; z: number }) => boolean {
  const unit = drawnTvUnit(config, models);
  return ({ x, y, z }) => {
    if (unit && z <= TV_UNIT_HEIGHT + within && onDrawnUnit(unit, x, y, within)) return true;
    return config.furniture.some((item) => {
      const model = models.get(item.id);
      if (!model || model.kind === "plant" || model.kind === "rug" || !covers(item, x, y, within)) return false;
      const low = model.kind === "bed" && toLocal(item, x, y).y < item.height / 2 - HEADBOARD;
      const base = baseOf(model);
      const top = base + (low ? placedSurfaceTop(model, resolveFurnitureTop(item)) : drawnTop(item, model));
      return z >= base - within && z <= top + within;
    });
  };
}

function chairModel(item: FurniturePlacement, variant: FurnitureVariant | undefined, desks: readonly FurniturePlacement[]): FurnitureModel {
  switch (variant) {
    case FURNITURE_VARIANTS.DINING:
      return { kind: "diningChair" };
    case FURNITURE_VARIANTS.OFFICE:
      return { kind: "officeChair" };
    case FURNITURE_VARIANTS.ARMCHAIR:
      return { kind: "upholstered", seats: 1, arms: true, corner: null };
    case FURNITURE_VARIANTS.BENCH:
      return { kind: "bench" };
    case FURNITURE_VARIANTS.STOOL:
      return { kind: "stool" };
    case FURNITURE_VARIANTS.BEANBAG:
      return { kind: "beanbag" };
    default:
      break;
  }
  if (item.width <= ARMCHAIR_MIN_WIDTH && item.height >= 0.3) {
    const atDesk = desks.some((desk) => gapBetween(boundsOf(item), boundsOf(desk)) <= OFFICE_CHAIR_REACH);
    return { kind: atDesk ? "officeChair" : "diningChair" };
  }
  return item.height < 0.45 ? { kind: "bench" } : seating(item.width);
}

/** Longer than this, storage with no pick reads as wardrobes rather than a sideboard. */
const STORAGE_RUN_MIN = 2.4;

function storageModel(item: FurniturePlacement, variant: FurnitureVariant | undefined, screen: ScreenSpot | null): FurnitureModel {
  switch (variant) {
    case FURNITURE_VARIANTS.SIDEBOARD:
      return { kind: "cabinet", doors: clamp(Math.round(item.width / 0.45), 1, 6) };
    case FURNITURE_VARIANTS.BOOKSHELF:
      return { kind: "bookshelf" };
    case FURNITURE_VARIANTS.WARDROBE:
      return { kind: "wardrobe" };
    case FURNITURE_VARIANTS.NIGHTSTAND:
      return { kind: "nightstand" };
    case FURNITURE_VARIANTS.TV_UNIT:
      return { kind: "tvUnit" };
    case FURNITURE_VARIANTS.DRESSER:
      return { kind: "dresser" };
    default:
      break;
  }
  if (Math.max(item.width, item.height) <= 0.6) return { kind: "nightstand" };
  if (screen) {
    const local = toLocal(item, screen.x, screen.y);
    if (Math.abs(local.x) <= item.width / 2 && Math.abs(local.y) <= item.height / 2 + 0.4) return { kind: "tvUnit" };
  }
  if (Math.min(item.width, item.height) <= 0.36) return { kind: "bookshelf" };
  // A run of storage longer than a sideboard is a wall of wardrobes, not a 4 m console.
  if (Math.max(item.width, item.height) > STORAGE_RUN_MIN) return { kind: "wardrobe" };
  return { kind: "cabinet", doors: clamp(Math.round(item.width / 0.45), 1, 6) };
}

/** A kitchen with no pick: about a fridge's footprint is the fridge, deeper than 0.85 m the island
 *  (wherever it stands), any other a counter run. */
function kitchenModel(item: FurniturePlacement, variant: FurnitureVariant | undefined): FurnitureModel {
  if (variant === FURNITURE_VARIANTS.COUNTER) return { kind: "counter" };
  if (variant === FURNITURE_VARIANTS.ISLAND) return { kind: "island" };
  if (variant === FURNITURE_VARIANTS.FRIDGE) return { kind: "fridge" };
  if (Math.max(item.width, item.height) <= 0.95 && Math.min(item.width, item.height) >= 0.55) return { kind: "fridge" };
  if (Math.min(item.width, item.height) >= 0.85) return { kind: "island" };
  return { kind: "counter" };
}

/** What the screen reads as with no pick: a monitor when a desk stands under it, else a TV. */
export function autoScreenKind(config: RoomMapConfig): ScreenKind {
  if (!config.tvAnchor) return SCREEN_KINDS.TV;
  const unpicked = { ...config, tvAnchor: { ...config.tvAnchor, screenKind: undefined } };
  const deskUnder = [...classifyFurniture(unpicked).values()].some((m) => m.kind === "desk" && m.screenX !== null);
  return deskUnder ? SCREEN_KINDS.MONITOR : SCREEN_KINDS.TV;
}

/** What the screen is drawn and named as: the user's pick, else how it reads. */
export const screenKindOf = (config: RoomMapConfig): ScreenKind => resolveScreenKind(config.tvAnchor?.screenKind) ?? autoScreenKind(config);

/** A monitor's stand: the panel's foot this far over the desk. */
export const MONITOR_STAND = 0.1;
/** The foot of a monitor set lower still, just clear of the top. */
export const MONITOR_LOWEST = 0.02;

/** A monitor over a desk, as heights of its middle: `resting` on its stand while it has none of its
 *  own, and never under `lowest`. Null for any other screen. */
export function monitorOnDesk(
  config: RoomMapConfig,
  models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config),
): { desk: FurniturePlacement; top: number; resting: number; lowest: number } | null {
  const tv = config.tvAnchor;
  if (!tv || (resolveScreenKind(tv.screenKind) ?? SCREEN_KINDS.MONITOR) !== SCREEN_KINDS.MONITOR) return null;
  const desk = config.furniture.find((f) => {
    const model = models.get(f.id);
    return model?.kind === "desk" && model.screenX !== null;
  });
  if (!desk) return null;
  const top = resolveFurnitureTop(desk) ?? DESK_TOP;
  const half = (tv.width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect))) / 2;
  return { desk, top, resting: top + MONITOR_STAND + half, lowest: top + MONITOR_LOWEST + half };
}

/** The variant a model reads as, for the inspector's "Auto · …" — null when it has no name of its
 *  own among the type's choices. */
export function autoVariant(model: FurnitureModel): FurnitureVariant | null {
  switch (model.kind) {
    case "upholstered":
      if (model.corner === "left") return FURNITURE_VARIANTS.CORNER_LEFT;
      if (model.corner === "right") return FURNITURE_VARIANTS.CORNER_RIGHT;
      return model.seats === 1 && model.arms ? FURNITURE_VARIANTS.ARMCHAIR : FURNITURE_VARIANTS.STRAIGHT;
    case "diningChair":
      return FURNITURE_VARIANTS.DINING;
    case "officeChair":
      return FURNITURE_VARIANTS.OFFICE;
    case "bench":
      return FURNITURE_VARIANTS.BENCH;
    case "desk":
      return FURNITURE_VARIANTS.DESK;
    case "coffeeTable":
      return FURNITURE_VARIANTS.COFFEE;
    case "sideTable":
      return FURNITURE_VARIANTS.SIDE;
    case "diningTable":
      return FURNITURE_VARIANTS.DINING;
    case "cabinet":
      return FURNITURE_VARIANTS.SIDEBOARD;
    case "bookshelf":
      return FURNITURE_VARIANTS.BOOKSHELF;
    case "wardrobe":
      return FURNITURE_VARIANTS.WARDROBE;
    case "nightstand":
      return FURNITURE_VARIANTS.NIGHTSTAND;
    case "tvUnit":
      return FURNITURE_VARIANTS.TV_UNIT;
    case "plant":
      return model.style === "leafy" ? FURNITURE_VARIANTS.LEAFY : model.style === "palm" ? FURNITURE_VARIANTS.PALM : FURNITURE_VARIANTS.TOPIARY;
    case "rug":
      return model.round ? FURNITURE_VARIANTS.ROUND : FURNITURE_VARIANTS.RECTANGLE;
    case "stool":
      return FURNITURE_VARIANTS.STOOL;
    case "beanbag":
      return FURNITURE_VARIANTS.BEANBAG;
    case "dresser":
      return FURNITURE_VARIANTS.DRESSER;
    case "counter":
      return FURNITURE_VARIANTS.COUNTER;
    case "island":
      return FURNITURE_VARIANTS.ISLAND;
    case "fridge":
      return FURNITURE_VARIANTS.FRIDGE;
    case "computer":
      return FURNITURE_VARIANTS.COMPUTER;
    case "speaker":
      return FURNITURE_VARIANTS.SPEAKER;
    case "monitor":
    case "laptop":
    case "mirror":
    case "wallShelf":
    case "radiator":
      return model.kind;
    default:
      return null;
  }
}

/** A box or a plant on another piece is a small one until it is given a height. */
const SMALL = 0.4;

export const COMPUTER_HEIGHT = 0.46;
export const SPEAKER_HEIGHT = 0.27;
/** How high a wall shelf's board is until it is given a height. */
export const WALL_SHELF_HEIGHT = 1.4;

/** How high a piece is drawn, from what it stands on: a monitor set lower than its stand goes is held over the top. */
export const drawnTop = (item: FurniturePlacement, model: FurnitureModel): number =>
  model.kind === "monitor" || model.kind === "wallShelf" ? modelTop(model) : (resolveFurnitureTop(item) ?? modelTop(model));

/** The model's own height: the top of what it is, for `topMeters`' placeholder and scaling. A monitor's is where
 *  its panel ends, a height of its own included. */
export function modelTop(model: FurnitureModel): number {
  switch (model.kind) {
    case "upholstered":
      return model.arms ? 0.84 : 0.79;
    case "diningChair":
      return 0.89;
    case "officeChair":
      return 1.0;
    case "bench":
      return 0.5;
    case "desk":
      return DESK_TOP;
    case "coffeeTable":
      return 0.43;
    case "sideTable":
      return 0.55;
    case "diningTable":
      return 0.75;
    case "cabinet":
      return 0.805;
    case "bookshelf":
      return 1.8;
    case "wardrobe":
      return 2.0;
    case "nightstand":
      return 0.55;
    case "tvUnit":
      return 0.46;
    case "bed":
      return 0.99;
    case "plant":
      return (model.style === "palm" ? 1.6 : model.style === "leafy" ? 0.9 : 1.15) * (model.on ? SMALL : 1);
    case "rug":
      return 0.012;
    case "stool":
      return 0.75;
    case "beanbag":
      return 0.62;
    case "dresser":
      return 0.92;
    case "counter":
      return 0.92;
    case "island":
      return 0.92;
    case "fridge":
      return 1.85;
    case "computer":
      return COMPUTER_HEIGHT;
    case "speaker":
      return SPEAKER_HEIGHT;
    case "laptop":
      return 0.23;
    case "mirror":
      return model.on ? 1.7 * SMALL : 1.7;
    // The board and what is on it.
    case "wallShelf":
      return 0.26;
    case "radiator":
      return 0.6;
    case "monitor":
      return model.mount + model.tall / 2;
    case "box":
      return model.on ? 0.75 * SMALL : 0.75;
  }
}

/** `surfaceTop` for a piece scaled to its stored height: the scene stands lamps on it and a moved light
 *  is seated on it, so both must read the same number. */
export function placedSurfaceTop(model: FurnitureModel, storedTop: number | undefined): number {
  return surfaceTop(model) * (storedTop !== undefined ? storedTop / modelTop(model) : 1);
}

/** The height of the surface a piece offers on top, for what stands on it. */
export function surfaceTop(model: FurnitureModel): number {
  switch (model.kind) {
    case "upholstered":
    case "diningChair":
    case "officeChair":
      return 0.45;
    case "bed":
      return 0.55;
    case "stool":
      return 0.75;
    case "beanbag":
      return 0.4;
    case "plant":
    case "rug":
    // A lamp beside a speaker keeps the desk's top: its footprint is too small to be sat on by chance. On a
    // monitor nothing stands, and the stream would read the height a lamp was lifted to as it passed one.
    case "computer":
    case "speaker":
    case "monitor":
    case "laptop":
    case "mirror":
    case "radiator":
      return 0;
    // The board is over what may stand below it: a monitor there went up on it.
    case "wallShelf":
      return 0;
    default:
      return modelTop(model);
  }
}

/** How dark the soft contact shadow under a piece is: a closed base shades the floor, legs barely. */
export function contactShade(model: FurnitureModel): number {
  switch (model.kind) {
    case "upholstered":
    case "cabinet":
    case "wardrobe":
    case "bookshelf":
    case "tvUnit":
    case "bed":
    case "box":
    case "dresser":
    case "counter":
    case "island":
    case "fridge":
    case "beanbag":
    case "computer":
      return 0.42;
    case "officeChair":
    case "sideTable":
    case "plant":
      return 0.2;
    case "rug":
      return 0.12;
    case "wallShelf":
      return 0;
    case "desk":
      return model.look?.legs === DESK_LEGS.WALL ? 0.14 : 0.26;
    default:
      return 0.26;
  }
}

/** Each tone's base colour (0xRRGGBB): the inspector's swatches and the 3D materials read the same
 *  numbers, so a swatch is the colour the piece takes. */
export const FURNITURE_TONE_COLORS = {
  slate: 0x55657d,
  caramel: 0xb57f4b,
  sage: 0x7d8b78,
  charcoal: 0x3c3f45,
  cream: 0xd9cfbf,
  brick: 0xa45a43,
  oak: 0xb88d63,
  walnut: 0x6b4a33,
  white: 0xe6e1d8,
  black: 0x2a2a2c,
  birch: 0xd6b88c,
  grey: 0x9c958b,
} satisfies Record<FurnitureTone, number>;

/** A 0xRRGGBB colour as CSS, built at run time so no raw hex sits in the source. */
export function hexCss(colour: number): string {
  return `#${colour.toString(16).padStart(6, "0")}`;
}

/** Lacquered, or the plants' pots are: beside a cream one the white of the wood read as the same. */
const POT_WHITE = 0xf4f3f1;
/** A sideboard's doors under its oak top, and a fridge, until a tone says otherwise. */
export const CABINET_PAINT = 0xddd5c9;
export const FRIDGE_STEEL = 0xc4c8cd;
/** Steel legs, where a desk has them. */
export const LEG_STEEL = 0x2b2d31;
/** A window's cream cloth, lighter than the upholstery's: that one in folds was the default wall's own colour. */
export const LINEN = 0xfff6e6;

/** What a piece is with no tone picked: its colours, two where it has two, and the tone that comes to the same. */
export interface OwnLook {
  colours: readonly number[];
  tone?: FurnitureTone;
  /** A plant's tones colour its pot. */
  pot?: boolean;
}

const toneColour = (tone: FurnitureTone, pot = false): number => (pot && tone === "white" ? POT_WHITE : FURNITURE_TONE_COLORS[tone]);

/** A tone as a CSS colour, as `own`'s piece takes it. */
export function toneCss(tone: FurnitureTone, own?: OwnLook): string {
  return hexCss(toneColour(tone, own?.pot));
}

/** An own look as a CSS `background`: one colour, or its two side by side. */
export function ownCss({ colours: [one = 0, other] }: OwnLook): string {
  return other === undefined ? hexCss(one) : `linear-gradient(135deg, ${hexCss(one)} 50%, ${hexCss(other)} 50%)`;
}

const FABRIC_TONES: ReadonlySet<FurnitureTone> = new Set(["slate", "caramel", "sage", "charcoal", "cream", "brick"]);

/** What a piece is made of: its upholstery (a plant's pot, a rug's weave) and its wood, and whether
 *  the wood is the user's tone rather than the default oak. The 3D room shades these into its
 *  materials and the flat picture fills with them, so a piece is one colour in both. */
export interface FurnitureColours {
  fabric: number;
  wood: number;
  woodToned: boolean;
}

/** What comes in a case of its own colour and not in wood. */
const MADE = new Set<FurnitureModel["kind"]>(["computer", "speaker", "monitor", "laptop"]);

export function furnitureColours(item: FurniturePlacement, model: FurnitureModel): FurnitureColours {
  // The model's own colours: one seat with arms reads as an armchair and takes the warm upholstery,
  // a small armless seat is a slipper chair, a sofa stays slate.
  const ownFabric =
    model.kind === "upholstered"
      ? model.arms && model.seats === 1 && model.corner === null
        ? FURNITURE_TONE_COLORS.caramel
        : !model.arms
          ? FURNITURE_TONE_COLORS.sage
          : FURNITURE_TONE_COLORS.slate
      : model.kind === "bed"
        ? FURNITURE_TONE_COLORS.cream
        : model.kind === "rug"
          ? FURNITURE_TONE_COLORS.slate
          : FURNITURE_TONE_COLORS.sage;
  // Wardrobes are painted unless a tone says otherwise: a wall of them in oak read as one brown block.
  const ownWood = model.kind === "wardrobe" || model.kind === "radiator" ? FURNITURE_TONE_COLORS.white : model.kind === "laptop" ? FURNITURE_TONE_COLORS.grey : MADE.has(model.kind) ? FURNITURE_TONE_COLORS.black : FURNITURE_TONE_COLORS.oak;
  const plain: FurnitureColours = { fabric: ownFabric, wood: ownWood, woodToned: model.kind === "wardrobe" || model.kind === "radiator" || MADE.has(model.kind) };
  const tone = resolveFurnitureTone(item);
  // A plant's tone is its pot, whichever family the tone comes from.
  if (model.kind === "plant") return { ...plain, fabric: toneColour(tone ?? "cream", true) };
  if (tone === undefined) return plain;
  if (FABRIC_TONES.has(tone)) return { ...plain, fabric: FURNITURE_TONE_COLORS[tone] };
  return { ...plain, wood: FURNITURE_TONE_COLORS[tone], woodToned: true };
}

export function ownLook(item: FurniturePlacement, model: FurnitureModel): OwnLook {
  const { fabric, wood } = furnitureColours({ ...item, tone: undefined }, model);
  if (model.kind === "cabinet") return { colours: [CABINET_PAINT, wood] };
  if (model.kind === "fridge") return { colours: [FRIDGE_STEEL] };
  const pot = model.kind === "plant";
  const { tones }: { tones: readonly FurnitureTone[] } = FURNITURE_CATALOGUE[resolveFurnitureType(item.type)];
  const own = pot || FABRIC_TONES.has(tones[0]!) ? fabric : wood;
  return { colours: [own], tone: tones.find((tone) => toneColour(tone, pot) === own), ...(pot && { pot }) };
}

/** The same for what holds a desk up: steel, or built of the top's own wood. */
export function ownLegs(legs: DeskLook["legs"], top: number): OwnLook {
  if (legs === DESK_LEGS.FRAME || legs === DESK_LEGS.LIFT) return { colours: [LEG_STEEL], tone: "black" };
  return { colours: [top], tone: DESK_LEG_TONES.find((tone) => FURNITURE_TONE_COLORS[tone] === top) };
}

/** Curtains are cream, frames walnut and doors dark oak until one is picked. */
export const OWN_DOOR: OwnLook = { colours: [0x93694a] };
export const OWN_CURTAINS: OwnLook = { colours: [LINEN], tone: "cream" };
export const OWN_FRAMES: OwnLook = { colours: [FURNITURE_TONE_COLORS.walnut], tone: "walnut" };
