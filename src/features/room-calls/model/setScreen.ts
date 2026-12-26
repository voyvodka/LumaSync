// The screen the lights follow: put in a room that has none, or changed as its card and a hand change it.
import { screenEdited } from "@/features/room-map/model/carryLanding";
import { backTurn } from "@/features/room-map/model/furnitureKinds";
import { SCREEN_FOOTPRINT } from "@/features/room-map/model/libraryDrop";
import { placeScreen, screenAs, TV_FROM_WALL } from "@/features/room-map/model/placeAtWall";
import { screenDiagonal, SIZE_UNITS, widthForDiagonal } from "@/features/room-map/model/screenSize";
import { facesCarriedTo, hangsAsTv, rightWayRound, screenDropped } from "@/features/room-map/model/screenTurned";
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { MONITOR_STAND, placedSurfaceTop, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { MONITOR_SETBACK, screenHold } from "@/features/room-view/model/screenHold";
import {
  type FurniturePlacement,
  resolveFurnitureTop,
  resolveScreenAspect,
  resolveScreenRotation,
  type RoomCorner,
  SCREEN_ASPECTS,
  SCREEN_KINDS,
  SCREEN_STYLES_OF,
  type ScreenKind,
  screenHeightPerWidth,
  type TvAnchorPlacement,
  withScreenRotation,
} from "@/shared/contracts/roomMap";

import type { ChangeOf } from "./changes";
import { middleOf, mm, screenStandsOn, turnOfPiece } from "./describe";
import type { Hands } from "./hands";
import { coloursOf, type PieceKind, sizesOf, standsOf } from "./kinds";
import { known, only, OF_A_PIECE, placeOver, sized } from "./putPiece";
import { needed } from "./shape";
import { SCREEN_ID } from "./things";
import { refuse } from "./wire";

/** Where a new one stands off the front wall that nobody said a place for: near enough to hang on it. */
const OFF_WALL = 0.3;
/** As high as a TV's feet hold it over what it stands on. */
const ON_FEET = 0.06;
const HAIR = 0.0015;
/** Between one height of a stand and the next that is the same to who asks by eye. */
const STAND_SLACK = 0.06;
const ASPECTS = Object.values(SCREEN_ASPECTS);

function newScreen(h: Hands, kind: ScreenKind, isPlaced: boolean): void {
  // The library brings a desk along where a monitor finds none, which nobody asked for here.
  const own = isPlaced ? null : placeScreen(h.room, kind);
  const { width, depth } = SCREEN_FOOTPRINT[kind];
  const screen = own && !own.desk ? own.screen : { x: h.room.dimensions.widthMeters / 2 - width / 2, y: OFF_WALL, width, height: depth, screenKind: kind };
  h.apply({ tvAnchor: h.inside(screen) });
}

/** At the back of what it is to stand on, facing who that faces: out of the wall, where that has its front to one. */
function seatOn(h: Hands, host: FurniturePlacement, kind: ScreenKind): { to: RoomCorner; turn: number } {
  const run = coveredPieces(host)[0]!;
  const back = backTurn(host.type);
  const rotation = turnOfPiece(host, h.models().get(host.id), h.room) + back;
  const turn = rightWayRound({ ...run, rotation }, back === 0 ? 180 : 0, h.room).rotation! - back;
  const a = (turn * Math.PI) / 180;
  const off = run.height / 2 - Math.min(kind === SCREEN_KINDS.MONITOR ? MONITOR_SETBACK : TV_FROM_WALL, run.height / 2);
  const { x, y } = middleOf(run);
  return { to: { x: x + Math.sin(a) * off, y: y - Math.cos(a) * off }, turn };
}

const tvOf = (h: Hands): TvAnchorPlacement => h.room.tvAnchor!;
const heightOf = (h: Hands) => screenHold(h.room)!;
const centred = (tv: TvAnchorPlacement, { x, y }: RoomCorner) => ({ ...tv, x: x - tv.width / 2, y: y - tv.height / 2 });

function sizedAs(h: Hands, { inches, aspect: said }: ChangeOf<"screen">): boolean {
  const aspect = known(said as (typeof ASPECTS)[number] | undefined, ASPECTS);
  if (inches !== undefined && inches > SIZE_UNITS.inch.max + HAIR) refuse("does_not_fit", { most: SIZE_UNITS.inch.max });
  if (inches !== undefined && inches < SIZE_UNITS.inch.min - HAIR) refuse("does_not_fit");
  const tv = tvOf(h);
  const is = resolveScreenAspect(tv.screenAspect);
  const was = screenDiagonal(tv.width, screenHeightPerWidth(is), "inch");
  const to = aspect ?? is;
  // As it was read, to a tenth of an inch: that is no other size.
  if (to === is && (inches === undefined || Math.abs(inches - was) < 0.06)) return false;
  const width = widthForDiagonal(inches ?? was, screenHeightPerWidth(to), "inch");
  h.apply({ tvAnchor: h.inside({ ...centred({ ...tv, width }, middleOf(tv)), screenAspect: to === SCREEN_ASPECTS.R16_9 ? undefined : to }) });
  return true;
}

function placeAs(h: Hands, change: ChangeOf<"screen">, host: FurniturePlacement | null, isNew: boolean): void {
  if (!change.at && !host && change.turn === undefined) return;
  const tv = tvOf(h);
  const is = middleOf(tv);
  // Said again as it was read, it is where it was.
  if (change.at && !host && change.turn === undefined && Math.hypot(change.at[0] - is.x, change.at[1] - is.y) < HAIR / 2) return;
  const asked = change.turn === undefined ? undefined : change.turn + 180;
  if (!change.at && !host) {
    if (Math.abs(((asked! - resolveScreenRotation(tv) + 540) % 360) - 180) < 0.01) return;
    // One that hangs has its wall's angle: it goes to the next wall round, as by its knob.
    if (hangsAsTv(h.room)) return h.apply(screenEdited(h.room, { rotation: asked }));
  }
  const seat = host && seatOn(h, host, screenKindOf(h.room));
  const to = change.at ? h.onFloor(change.at) : (seat?.to ?? is);
  const over = host ? placeOver(host, to, { hx: 0, hy: 0 }) : to;
  // A new one has faced nobody yet: over a desk it is to who sits there, as one let go there from the library.
  const faces = () => (isNew ? resolveScreenRotation(screenDropped(h.room, screenKindOf(h.room), over)) : facesCarriedTo(h.room, over, 0));
  const rotation = asked ?? (seat && !change.at ? seat.turn + 180 : faces());
  h.moveScreen(h.inside(withScreenRotation(centred(tv, over), rotation)), rotation - resolveScreenRotation(tv));
}

export function setScreen(h: Hands, change: ChangeOf<"screen">): void {
  if (change.id !== undefined && h.take(change.id).sort !== "screen") refuse("not_found", { about: change.id });
  const isNew = h.room.tvAnchor === undefined;
  if (isNew) newScreen(h, change.kind ?? SCREEN_KINDS.TV, change.at !== undefined || change.on !== undefined);
  h.take(SCREEN_ID);
  h.call(change.as, SCREEN_ID, change.where);

  const on = change.on === undefined ? undefined : h.find(change.on);
  if (on && on.sort !== "piece") refuse("does_not_fit");
  const host = on?.sort === "piece" ? on.item : null;
  const stoodOn = isNew ? null : screenStandsOn(h.room, h.models());
  const before = heightOf(h);
  const ceiling = h.room.dimensions.heightMeters;
  const wasOver = isNew ? 0 : before.mount + before.height / 2 - ceiling;

  if (change.kind && change.kind !== screenKindOf(h.room)) h.apply({ tvAnchor: h.inside(screenAs(h.room, change.kind)!) });
  const kind = screenKindOf(h.room);
  const style = known(change.held_by, SCREEN_STYLES_OF[kind]);
  if (style && style !== heightOf(h).style) h.apply({ tvAnchor: { ...tvOf(h), screenStyle: style === SCREEN_STYLES_OF[kind][0] ? undefined : style } });
  const isSized = sizedAs(h, change);
  placeAs(h, change, host, isNew);

  const { height } = heightOf(h);
  const mounted = (mountHeightMeters: number | undefined) => h.apply({ tvAnchor: { ...tvOf(h), mountHeightMeters } });
  if (change.bottom !== undefined) {
    if (change.bottom < -HAIR) refuse("does_not_fit");
    if (change.bottom + height > ceiling + HAIR) refuse("does_not_fit", { most: mm(Math.max(ceiling - height, 0)) });
    mounted(mm(change.bottom + height / 2));
  } else if (host) {
    const model = h.models().get(host.id)!;
    const top = placedSurfaceTop(model, resolveFurnitureTop(host));
    if (top < 0.05) refuse("does_not_fit");
    // A monitor on a desk goes by the desk, whatever height that is given later.
    mounted(kind === SCREEN_KINDS.MONITOR && model.kind === "desk" ? undefined : mm(top + (kind === SCREEN_KINDS.MONITOR ? MONITOR_STAND : ON_FEET) + height / 2));
  } else if (isSized && stoodOn && tvOf(h).mountHeightMeters != null) {
    // Another size about its middle sank it into what it stands on.
    mounted(mm(before.mount - before.height / 2 + height / 2));
  }
  const over = () => heightOf(h).mount + heightOf(h).height / 2 - ceiling;
  if (over() > Math.max(wasOver, 0) + HAIR) mounted(mm(ceiling - height / 2));
  if (over() > Math.max(wasOver, 0) + HAIR || heightOf(h).mount - height / 2 < Math.min(before.mount - before.height / 2, 0) - HAIR) refuse("does_not_fit");
  if (host && screenStandsOn(h.room, h.models())?.id !== host.id) refuse("does_not_fit");
}

/** A monitor put into a room that has no screen is the one the lights follow, as the library's own is. */
export function putFollowed(h: Hands, change: ChangeOf<"put">, kind: PieceKind): void {
  const { where, as, at, turn, on, size, shape, legs } = change;
  only(change, OF_A_PIECE, where);
  // The followed screen goes by no name of its own.
  if (change.name) refuse("not_understood", { about: `${where}.name` });
  known(change.colour, coloursOf(kind));
  if (change.under !== undefined && !standsOf(kind).includes("under")) refuse("does_not_fit");
  if (on === undefined) needed(at, `${where}.at`);
  const width = sized(size, sizesOf(kind))?.[0];
  const aspect = known(shape as (typeof ASPECTS)[number] | undefined, ASPECTS) ?? SCREEN_ASPECTS.R16_9;
  const inches = width === undefined ? undefined : screenDiagonal(width, screenHeightPerWidth(aspect), "inch");
  setScreen(h, { do: "screen", where, kind: SCREEN_KINDS.MONITOR, as, at, turn, on, inches, aspect: shape, held_by: legs });
  if (size) {
    const { support, height, mount } = heightOf(h);
    const bottom = support + size[2] - height;
    // As tall as one on its own stand is left there, where a desk takes it along by itself.
    if (Math.abs(bottom - (mount - height / 2)) > STAND_SLACK) setScreen(h, { do: "screen", where, bottom });
  }
  h.made.push(SCREEN_ID);
}
