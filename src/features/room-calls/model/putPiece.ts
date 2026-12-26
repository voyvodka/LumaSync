// A piece put in the room, or set another way: what the editor's card and its library do, in one change.
import { reshapeDesk, deskEdited, furnitureEdited } from "@/features/room-map/model/deskEdit";
import { backTurn } from "@/features/room-map/model/furnitureKinds";
import { monitorOn } from "@/features/room-map/model/monitorSpot";
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "@/features/room-map/model/objectId";
import { coveredHalf } from "@/features/room-map/model/pieceGeometry";
import { LIFT_TOP_M } from "@/features/room-map/model/pieceSizing";
import { screenDiagonal, widthForDiagonal } from "@/features/room-map/model/screenSize";
import { coveredRects, DESK_MIN, DESK_START } from "@/features/room-view/model/deskPlan";
import { baseOf, drawnTop, type FurnitureModel, modelTop, placedSurfaceTop } from "@/features/room-view/model/furnitureModel";
import { turnedAbout } from "@/features/room-view/model/screenFrame";
import {
  DESK_LEGS,
  DESK_SHAPES,
  type DeskLegs,
  type DeskLegTone,
  type DeskShape,
  type FurniturePlacement,
  type FurnitureTone,
  resolveDeskStyle,
  resolveFurnitureTop,
  type RoomCorner,
  SCREEN_ASPECTS,
  SCREEN_STYLES_OF,
  type ScreenAspect,
  screenHeightPerWidth,
  type ScreenStyle,
} from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

import type { ChangeOf, ThingFields } from "./changes";
import { middleOf, mm, turnOfPiece, upTo360 } from "./describe";
import type { Hands } from "./hands";
import { coloursOf, kindOf, legColoursOf, legsOf, type PieceKind, shapesOf, type Sizes, sizesOf, standsOf } from "./kinds";
import { needed } from "./shape";
import { pieceId, type Thing, type ThingOf } from "./things";
import { refuse, type Size } from "./wire";

export const OF_A_PIECE: ReadonlySet<string> = new Set<keyof ThingFields>(["name", "at", "size", "turn", "colour", "shape", "legs", "legs_colour", "on", "under"]);

/** Refuses a field that is some other thing's. */
export function only(change: object, fields: ReadonlySet<string>, where: string): void {
  const other = Object.keys(change).find((key) => !["do", "where", "id", "as", "kind"].includes(key) && !fields.has(key));
  if (other !== undefined) refuse("not_understood", { about: `${where}.${other}` });
}

/** A word that has to be one of these. */
export function known<T extends string>(said: string | undefined, words: readonly T[] | undefined): T | undefined {
  if (said === undefined) return undefined;
  return words?.find((one) => one === said) ?? refuse("does_not_fit");
}

const SAME_M = 0.0015;

/** The size asked for, between what a kind can be. A height that nothing sets is left as it is. */
export function sized(asked: Size | undefined, { least, most }: { least: Readonly<Size>; most: Readonly<Size> }): Size | undefined {
  asked?.forEach((value, i) => {
    const [from, to] = [least[i]!, most[i]!];
    if (from === to) return;
    if (value > to + SAME_M) refuse("does_not_fit", { most: to });
    if (value < from - SAME_M) refuse("does_not_fit");
  });
  return asked;
}

/** What it is made of and called, over `item`. */
function looked(item: FurniturePlacement, change: ThingFields, kind: PieceKind): FurniturePlacement {
  const next = { ...item };
  if (change.name !== undefined) {
    if (change.name === "") delete next.label;
    else next.label = change.name;
  }
  const tone = known(change.colour, coloursOf(kind)) as FurnitureTone | undefined;
  if (tone) next.tone = tone;
  if (kind.kind === "monitor") {
    const stand = known(change.legs, legsOf(kind)) as ScreenStyle | undefined;
    if (stand) next.screenStyle = stand === SCREEN_STYLES_OF.monitor[0] ? undefined : stand;
    return next;
  }
  const legs = known(change.legs, legsOf(kind)) as DeskLegs | undefined;
  const legTone = known(change.legs_colour, legColoursOf(kind)) as DeskLegTone | undefined;
  if (legs) Object.assign(next, { variant: "desk", deskLegs: legs === DESK_LEGS.FRAME ? undefined : legs });
  if (legTone) Object.assign(next, { variant: "desk", deskLegTone: legTone });
  return next;
}

/** A monitor of another shape keeps its diagonal, as its card has it. */
function shapedScreen(item: FurniturePlacement, aspect: ScreenAspect, was: ScreenAspect): FurniturePlacement {
  const width = widthForDiagonal(screenDiagonal(item.width, screenHeightPerWidth(was), "inch"), screenHeightPerWidth(aspect), "inch");
  return { ...item, x: item.x - (width - item.width) / 2, width, screenAspect: aspect === SCREEN_ASPECTS.R16_9 ? undefined : aspect };
}

/** The height as it is stored: nothing for one that is the model's own or that it has already, so a size said whole
 *  sets no height by the way. */
function topOf(item: FurniturePlacement, model: FurnitureModel, asked: number, was: number): number | undefined {
  if (Math.abs(asked - was) < SAME_M) return resolveFurnitureTop(item);
  if (resolveDeskStyle(item)?.legs === DESK_LEGS.LIFT && (asked < LIFT_TOP_M[0] - SAME_M || asked > LIFT_TOP_M[1] + SAME_M)) refuse("does_not_fit", asked > LIFT_TOP_M[1] ? { most: LIFT_TOP_M[1] } : {});
  return model.kind !== "monitor" && Math.abs(asked - modelTop(model)) < SAME_M ? undefined : mm(asked);
}

type Host = { objectId: string; item: FurniturePlacement | null };

function hostOf(h: Hands, said: string): Host {
  const thing: Thing = h.find(said);
  if (thing.sort === "piece") return { objectId: furnitureObjectId(thing.item.id), item: thing.item };
  return thing.sort === "screen" ? { objectId: TV_ANCHOR_OBJECT_ID, item: null } : refuse("does_not_fit");
}

/** The place nearest `want` where all of a thing `hx` × `hy` is over the piece, or its middle at least. One whose
 *  middle is over it already stays: how far it reaches past the edge is for who put it there. */
export function placeOver(host: FurniturePlacement, want: RoomCorner, half: { hx: number; hy: number }): RoomCorner {
  const own = turnedAbout(middleOf(host), -(host.rotation ?? 0))(want);
  const middle = middleOf(host);
  const [x, y] = [own.x - middle.x, own.y - middle.y];
  const rects = coveredRects(host);
  if (rects.some((r) => Math.abs(x - r.x) <= r.hw && Math.abs(y - r.y) <= r.hd)) return want;
  const spots = rects.map((r) => {
    const [spanX, spanY] = [Math.max(r.hw - half.hx, 0), Math.max(r.hd - half.hy, 0)];
    return { x: clamp(x, r.x - spanX, r.x + spanX), y: clamp(y, r.y - spanY, r.y + spanY) };
  });
  const far = (spot: RoomCorner) => Math.hypot(spot.x - x, spot.y - y);
  const spot = spots.reduce((best, one) => (far(one) < far(best) ? one : best));
  return turnedAbout(middle, host.rotation ?? 0)({ x: middle.x + spot.x, y: middle.y + spot.y });
}

/** Where the piece goes for what it is to stand on or under. */
function overHost(item: FurniturePlacement, want: RoomCorner, { item: host }: Host): RoomCorner {
  return host ? placeOver(host, want, coveredHalf({ w: item.width, h: item.height, r: (item.rotation ?? 0) - (host.rotation ?? 0) })) : want;
}

/** Whether it stands where it was to: on the thing, or with `under` below it. What fits below a desk is there and not on
 *  it, which the editor has no other way for. */
function standsThere(h: Hands, id: string, { objectId }: Host, under: boolean): void {
  const model = h.models().get(id);
  const [on, below] = [model && "on" in model ? model.on : null, model?.kind === "computer" ? model.under : null];
  if (below !== objectId && (under || on !== objectId)) refuse("does_not_fit");
}

/** How far it reaches over the ceiling with what it stands on, and the most it could be there. */
function overCeiling(h: Hands, id: string): { by: number; most: number } {
  const item = h.room.furniture.find((f) => f.id === id)!;
  const model = h.models().get(id)!;
  const most = Math.max(h.room.dimensions.heightMeters - baseOf(model), 0);
  return { by: drawnTop(item, model) - most, most: mm(most) };
}

/** Refuses what reaches over the ceiling now, and did no more than `before`. */
function underCeiling(h: Hands, id: string, before = 0): void {
  const { by, most } = overCeiling(h, id);
  if (by > Math.max(before, 0) + SAME_M) refuse("does_not_fit", { most });
}

/** To a tenth of a millimetre: half an odd width would move its middle. */
const fine = (v: number) => Math.round(v * 10_000) / 10_000;
const stoodAt = (item: FurniturePlacement, { x, y }: RoomCorner): FurniturePlacement => ({ ...item, x: fine(x - item.width / 2), y: fine(y - item.height / 2) });

function hostAsked(h: Hands, change: ThingFields, kind: PieceKind, where: string): (Host & { under: boolean }) | null {
  if (change.on !== undefined && change.under !== undefined) refuse("not_understood", { about: `${where}.under` });
  const said = change.on ?? change.under;
  if (said === undefined) return null;
  const under = change.under !== undefined;
  if (!standsOf(kind).includes(under ? "under" : "on")) refuse("does_not_fit");
  return { ...hostOf(h, said), under };
}

function carries(h: Hands, { item }: Host): void {
  const model = item && h.models().get(item.id);
  if (item && model && placedSurfaceTop(model, resolveFurnitureTop(item)) < 0.05) refuse("does_not_fit");
}

export function putPiece(h: Hands, change: ChangeOf<"put">, kind: PieceKind): void {
  const { where } = change;
  only(change, OF_A_PIECE, where);
  const host = hostAsked(h, change, kind, where);
  if (!host) needed(change.at, `${where}.at`);
  h.roomForOne();
  const sizes: Sizes = sizesOf(kind);
  const asked = sized(change.size, sizes);
  const shape = known(change.shape, shapesOf(kind));
  const deskShape = kind.kind === "desk" ? ((shape ?? DESK_SHAPES.STRAIGHT) as DeskShape) : undefined;
  const [width, depth] = asked ?? (deskShape ? sizes.usual.map((side, i) => Math.max(side, DESK_START[deskShape][i] ?? 0)) : sizes.usual);
  if (deskShape && (width! < DESK_MIN[deskShape][0] - SAME_M || depth! < DESK_MIN[deskShape][1] - SAME_M)) refuse("does_not_fit");
  const rotation = upTo360((change.turn ?? 0) + backTurn(kind.type));
  let item: FurniturePlacement = {
    id: h.newId(),
    type: kind.type,
    ...(kind.variant && { variant: kind.variant }),
    x: 0,
    y: 0,
    width: mm(width!),
    height: mm(kind.kind === "monitor" ? sizes.usual[1] : depth!),
    ...(rotation !== 0 && { rotation }),
    ...(deskShape && deskShape !== DESK_SHAPES.STRAIGHT && { deskShape }),
  };
  item = looked(item, change, kind);
  if (kind.kind === "monitor" && shape) {
    if (asked) item.screenAspect = shape === SCREEN_ASPECTS.R16_9 ? undefined : (shape as ScreenAspect);
    else item = shapedScreen(item, shape as ScreenAspect, SCREEN_ASPECTS.R16_9);
  }

  const [x, y] = change.at ?? [0, 0];
  let to: RoomCorner = change.at ? h.onFloor([x, y]) : middleOf(host!.item ?? h.room.tvAnchor!);
  if (host) {
    carries(h, host);
    const beside = !change.at && kind.kind === "monitor" && host.item && h.models().get(host.item.id)?.kind === "desk" ? monitorOn(h.room, host.item) : null;
    if (beside) {
      to = middleOf(beside);
      if (change.turn === undefined) item.rotation = beside.rotation;
    } else to = overHost(item, to, host);
  }
  item = h.inside(stoodAt(item, to));
  h.apply({ furniture: [...h.room.furniture, item] });
  if (asked) {
    const model = h.models().get(item.id)!;
    const topMeters = kind.type === "rug" ? undefined : topOf(item, model, asked[2], modelTop(model));
    if (topMeters !== undefined) h.apply({ furniture: h.room.furniture.map((f) => (f.id === item.id ? { ...f, topMeters } : f)) });
  }
  if (host) standsThere(h, item.id, host, host.under);
  underCeiling(h, item.id);
  h.made.push(pieceId(item.id));
  h.call(change.as, pieceId(item.id), where);
}

export function setPiece(h: Hands, thing: ThingOf<"piece">, change: ChangeOf<"set">): void {
  const { where } = change;
  only(change, OF_A_PIECE, where);
  const { id } = thing.item;
  const own = () => h.room.furniture.find((f) => f.id === id)!;
  const kind = kindOf(thing.item, h.models().get(id));
  const host = hostAsked(h, change, kind, where);
  const asked = sized(change.size, sizesOf(kind));
  const shape = known(change.shape, shapesOf(kind));
  // Before anything of it is another: a height said along with the rest is the one it had.
  const wasTop = drawnTop(own(), h.models().get(id)!);
  const wasOver = overCeiling(h, id).by;
  const swap = (item: FurniturePlacement) => h.apply({ furniture: h.room.furniture.map((f) => (f.id === id ? item : f)) });

  const seen = looked(own(), change, kind);
  if (JSON.stringify(seen) !== JSON.stringify(own())) swap(seen);
  if (shape !== undefined && shape !== shapeNow(h, id)) {
    if (kind.kind === "monitor") swap(shapedScreen(own(), shape as ScreenAspect, (own().screenAspect ?? SCREEN_ASPECTS.R16_9) as ScreenAspect));
    else {
      const made = reshapeDesk(h.room, own(), shape as DeskShape) ?? refuse("does_not_fit");
      h.apply(deskEdited(h.room, id, made.patch, { remove: made.joined?.id, put: made.moved, screen: made.screen }));
    }
  }
  if (asked && kind.type !== "rug") {
    const topMeters = topOf(own(), h.models().get(id)!, asked[2], wasTop);
    if (topMeters !== resolveFurnitureTop(own())) h.apply(furnitureEdited(h.room, id, { topMeters }));
  }

  const now = own();
  const [width, depth] = [asked ? mm(asked[0]) : now.width, asked && kind.kind !== "monitor" ? mm(asked[1]) : now.height];
  const deskShape = kind.kind === "desk" ? (shapeNow(h, id) as DeskShape) : DESK_SHAPES.STRAIGHT;
  if (asked && (width < DESK_MIN[deskShape][0] - SAME_M || depth < DESK_MIN[deskShape][1] - SAME_M)) refuse("does_not_fit");
  const [middle, by] = [middleOf(now), change.turn === undefined ? 0 : upTo360(change.turn - turnOfPiece(now, h.models().get(id), h.room))];
  const at = change.at && h.onFloor(change.at);
  const placed = (at && Math.hypot(at.x - middle.x, at.y - middle.y) > SAME_M / 2) || by !== 0 || host !== null || Math.abs(width - now.width) > SAME_M || Math.abs(depth - now.height) > SAME_M;
  if (placed) {
    // From where its front looks now, which for a desk is where its screen has the sitter.
    const rotation = by === 0 ? now.rotation : upTo360((now.rotation ?? 0) + by);
    const other: FurniturePlacement = { ...now, width, height: depth, ...(rotation !== undefined && { rotation }) };
    let to = at ?? middle;
    if (host) {
      if (host.item?.id === id) refuse("does_not_fit");
      carries(h, host);
      to = overHost(other, to, host);
    }
    h.move(h.inside(stoodAt(other, to)), (rotation ?? 0) - (now.rotation ?? 0));
  }
  if (host) standsThere(h, id, host, host.under);
  if (placed || asked) underCeiling(h, id, wasOver);
}

function shapeNow(h: Hands, id: string): string | undefined {
  const model = h.models().get(id);
  return model?.kind === "desk" ? (model.look?.shape ?? DESK_SHAPES.STRAIGHT) : model?.kind === "monitor" ? model.aspect : undefined;
}
