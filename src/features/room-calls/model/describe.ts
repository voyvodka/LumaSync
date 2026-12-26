// A room as a program outside the editor reads it: as it is drawn, in metres of the room.
import { backlightOf } from "@/features/room-map/model/backlight";
import { decorLightHeight } from "@/features/room-map/model/decorLight";
import { backTurn } from "@/features/room-map/model/furnitureKinds";
import { furnitureOwnName } from "@/features/room-map/model/furnitureName";
import { hueToPlanMetres, resolveHueChannelWorld } from "@/features/room-map/model/hueChannelPosition";
import { autoHueFacing } from "@/features/room-map/model/hueFacing";
import { turnAngle } from "@/features/room-map/model/hueLamps";
import { lightHeightMetres } from "@/features/room-map/model/lightSeat";
import { FOOT } from "@/features/room-map/model/monitorSpot";
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "@/features/room-map/model/objectId";
import { PANEL_DEPTH_M } from "@/features/room-map/model/pieceGeometry";
import { anchorWallItem } from "@/features/room-map/model/roomStructures";
import { roomVersion } from "@/features/room-map/model/roomVersion";
import { screenDiagonal } from "@/features/room-map/model/screenSize";
import { drawnStripPath } from "@/features/room-map/model/stripPath";
import { roomAsOpened } from "@/features/room-map/state/roomMapReducer";
import { coveredRects, type LocalRect } from "@/features/room-view/model/deskPlan";
import { baseOf, classifyFurniture, cornerFits, cornerRun, drawnTop, type FurnitureModel, ownLook, pieceUnderScreen } from "@/features/room-view/model/furnitureModel";
import { type LampFamily, ONE_SIDED } from "@/features/room-view/model/lampFamily";
import { pictureDrawn } from "@/features/room-view/model/pictureDrawn";
import { monitorHold, type ScreenHold, screenHold } from "@/features/room-view/model/screenHold";
import {
  type BeamStructure,
  type ColumnStructure,
  DESK_LEGS,
  type FurniturePlacement,
  type HueChannelPlacement,
  resolveDeskStyle,
  resolveFurnitureTone,
  resolveHueFacing,
  resolveHueFixture,
  resolveRoomFootprint,
  resolveRoomSurfaces,
  resolveScreenAspect,
  type RoomCorner,
  type RoomMapConfig,
  screenHeightPerWidth,
  screenTurn,
  STRUCTURE_KINDS,
  stripPoints,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { BEAM, COLUMN, kindOf, legColoursOf, shapesOf } from "./kinds";
import { lampWord } from "./lampWords";
import { cleaned } from "./shape";
import { type LightFacts, pieceId, SCREEN_ID, type Thing, type ThingOf, thingsIn } from "./things";
import type { At, CalledLamp, CalledOpening, CalledPiece, CalledRoom, CalledScreen, CalledStrip, Cover } from "./wire";

/** To the millimetre, and never as -0. */
export const mm = (v: number): number => Math.round(v * 1000) / 1000 + 0;
export const upTo360 = (degrees: number): number => (((Math.round(degrees * 100) / 100) % 360) + 360) % 360;
const at = ({ x, y }: RoomCorner): At => [mm(x), mm(y)];

export type Models = ReadonlyMap<string, FurnitureModel>;

/** The room with every list there, whatever an older build left out. */
export function wholeRoom(config: RoomMapConfig): RoomMapConfig {
  const lists = (["hueChannels", "usbStrips", "furniture", "zones", "imageLayers"] as const).filter((key) => !Array.isArray(config[key] as unknown));
  return lists.length > 0 ? { ...config, ...Object.fromEntries(lists.map((key) => [key, []])) } : config;
}

const box = (hw: number, hd: number): RoomCorner[] => [
  { x: -hw, y: -hd },
  { x: hw, y: -hd },
  { x: hw, y: hd },
  { x: -hw, y: hd },
];
const ROUND = 16;
const oval = (hw: number, hd: number): RoomCorner[] => Array.from({ length: ROUND }, (_, i) => ({ x: hw * Math.cos((i * 2 * Math.PI) / ROUND), y: hd * Math.sin((i * 2 * Math.PI) / ROUND) }));

/** Points of a thing's own frame, its middle at 0, on the floor of the room. */
export function onFloor(middle: RoomCorner, rotation: number, points: readonly RoomCorner[]): At[] {
  const a = (rotation * Math.PI) / 180;
  return points.map(({ x, y }) => at({ x: middle.x + x * Math.cos(a) - y * Math.sin(a), y: middle.y + x * Math.sin(a) + y * Math.cos(a) }));
}

/** Its name, where any of it can be seen. */
function named(text: string | null | undefined): { name?: string } {
  const name = cleaned(text ?? "");
  return name === "" ? {} : { name };
}

const cover = (outline: At[], from: number, to: number): Cover => ({ outline, from: mm(Math.max(from, 0)), to: mm(Math.max(to, 0)) });
export const middleOf = (piece: { x: number; y: number; width: number; height: number }): RoomCorner => ({ x: piece.x + piece.width / 2, y: piece.y + piece.height / 2 });

/** An L's back run and the long seat before it, where it has the room to be one. */
function sofaRects({ width: w, height: d }: FurniturePlacement, side: "left" | "right"): LocalRect[] {
  const { runD, chaiseW } = cornerRun(w, d);
  return [
    { x: 0, y: (d - runD) / 2, hw: w / 2, hd: runD / 2 },
    { x: ((side === "left" ? -1 : 1) * (w - chaiseW)) / 2, y: -runD / 2, hw: chaiseW / 2, hd: (d - runD) / 2 },
  ];
}

function pieceCovers(item: FurniturePlacement, model: FurnitureModel | undefined): Cover[] {
  const [middle, turn] = [middleOf(item), item.rotation ?? 0];
  const base = baseOf(model);
  if (model?.kind === "monitor") {
    const hold = monitorHold(model);
    const foot = [Math.min(FOOT[0], item.width * 0.21), FOOT[1]] as const;
    const stand = hold.by === "column" || hold.by === "disc" ? [cover(onFloor(middle, turn, box(...foot)), base, base + model.mount)] : [];
    return [cover(onFloor(middle, turn, box(item.width / 2, PANEL_DEPTH_M / 2)), base + model.mount - model.tall / 2, base + model.mount + model.tall / 2), ...stand];
  }
  const top = base + (model ? drawnTop(item, model) : 0);
  const round = (model?.kind === "rug" || model?.kind === "sideTable") && model.round;
  if (round) return [cover(onFloor(middle, turn, oval(item.width / 2, item.height / 2)), base, top)];
  const rects = model?.kind === "upholstered" && model.corner !== null && cornerFits(item.width, item.height) ? sofaRects(item, model.corner) : coveredRects(item);
  return rects.map(({ x, y, hw, hd }) => cover(onFloor(middle, turn, box(hw, hd).map((p) => ({ x: p.x + x, y: p.y + y }))), base, top));
}

/** Whether a desk's sitter is on the side its own turn has as the back: they are where its screen faces. */
function satAtBack(item: FurniturePlacement, model: FurnitureModel | undefined, config: RoomMapConfig): boolean {
  if (model?.kind !== "desk") return false;
  if (model.look) return model.look.flipped === true;
  if (model.screenX === null) return model.keys?.turned === true;
  return Math.cos((((item.rotation ?? 0) - (config.tvAnchor ? screenTurn(config.tvAnchor) : 0)) * Math.PI) / 180) < -1e-6;
}

export const turnOfPiece = (item: FurniturePlacement, model: FurnitureModel | undefined, config: RoomMapConfig): number =>
  upTo360((item.rotation ?? 0) - backTurn(item.type) + (satAtBack(item, model, config) ? 180 : 0));

/** The id a piece or the screen is called by, from the one the room knows it as. */
const calledBy = (objectId: string | null): string | undefined => (objectId === null ? undefined : objectId === TV_ANCHOR_OBJECT_ID ? SCREEN_ID : pieceId(objectId.slice(furnitureObjectId("").length)));

function describePiece({ id, item }: ThingOf<"piece">, config: RoomMapConfig, models: Models): CalledPiece {
  const model = models.get(item.id);
  const kind = kindOf(item, model);
  const name = furnitureOwnName(item);
  const colour = kind.kind === "monitor" ? undefined : (resolveFurnitureTone(item) ?? (model && ownLook(item, model).tone));
  const [shape, legs] = model?.kind === "desk" ? [model.look?.shape ?? "straight", model.look?.legs ?? DESK_LEGS.FRAME] : model?.kind === "monitor" ? [model.aspect, model.style] : [];
  const legTone = legColoursOf(kind) && resolveDeskStyle(item)?.legTone;
  const on = model && "on" in model ? calledBy(model.on ?? null) : undefined;
  const under = model?.kind === "computer" ? calledBy(model.under) : undefined;
  return {
    id,
    kind: kind.kind,
    ...named(name),
    at: at(middleOf(item)),
    size: [mm(item.width), mm(item.height), mm(model ? drawnTop(item, model) : 0)],
    turn: turnOfPiece(item, model, config),
    ...(colour && { colour }),
    ...(shape && shapesOf(kind) && { shape }),
    ...(legs && { legs }),
    ...(legTone && { legs_colour: legTone }),
    ...(on && { on }),
    ...(under && { under }),
    ...(item.locked && { locked: true }),
    covers: pieceCovers(item, model),
  };
}

/** The way a beam runs, as a turn of its length. */
export const beamTurn = ({ x1, y1, x2, y2 }: BeamStructure): number => upTo360((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI);

function describeBuild({ id, item }: ThingOf<"build">, ceiling: number): CalledPiece {
  const own = { id, ...named(item.label) };
  const locked = item.locked ? { locked: true as const } : {};
  if (item.kind === STRUCTURE_KINDS.COLUMN) return { ...own, ...describeColumn(item, ceiling), ...locked };
  const middle = { x: (item.x1 + item.x2) / 2, y: (item.y1 + item.y2) / 2 };
  const [length, turn] = [Math.hypot(item.x2 - item.x1, item.y2 - item.y1), beamTurn(item)];
  return {
    ...own,
    kind: BEAM,
    at: at(middle),
    size: [mm(length), mm(item.width), mm(item.dropMeters)],
    turn,
    ...locked,
    covers: [cover(onFloor(middle, turn, box(length / 2, item.width / 2)), ceiling - item.dropMeters, ceiling)],
  };
}

function describeColumn(item: ColumnStructure, ceiling: number) {
  const outline = (item.shape === "round" ? oval : box)(item.width / 2, item.depth / 2);
  return {
    kind: COLUMN,
    at: at(item),
    size: [mm(item.width), mm(item.depth), mm(ceiling)] as CalledPiece["size"],
    turn: upTo360(item.rotation ?? 0),
    shape: item.shape ?? "square",
    covers: [cover(onFloor(item, item.rotation ?? 0, outline), 0, ceiling)],
  };
}

/** Wall `n` of the room, from the corner it begins at. */
export interface CalledWall {
  length: number;
  /** A place along it as metres from its first corner, from where it is on the wall's axis. And back. */
  along: (axis: number) => number;
  axis: (along: number) => number;
  /** The floor `out` metres before a place along it. */
  before: (along: number, out: number) => RoomCorner;
}

export function wallsOfRoom(config: Pick<RoomMapConfig, "dimensions" | "footprint">): CalledWall[] {
  const corners = resolveRoomFootprint(config);
  return corners.map((a, n) => {
    const b = corners[(n + 1) % corners.length]!;
    const length = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    const [dx, dy] = [(b.x - a.x) / length, (b.y - a.y) / length];
    const [from, way] = dx !== 0 ? [a.x, dx] : [a.y, dy];
    return {
      length,
      along: (axis) => (axis - from) * way,
      axis: (along) => from + along * way,
      // The room is on the right hand of who goes round it so.
      before: (along, out) => ({ x: a.x + dx * along - dy * out, y: a.y + dy * along + dx * out }),
    };
  });
}

function describeOpening({ id, item }: ThingOf<"opening">, config: RoomMapConfig, models: Models, walls: readonly CalledWall[]): CalledOpening | null {
  const on = anchorWallItem(item, config);
  const wall = on && walls[on.edge];
  if (!on || !wall) return null;
  const middle = wall.along(on.centre);
  const [from, to] = [mm(middle - on.width / 2), mm(middle + on.width / 2)];
  const place = (bottom: number, tall: number) => ({ id, kind: item.kind, wall: on.edge, from, to, bottom: mm(bottom), top: mm(bottom + tall) });
  const locked = item.locked ? { locked: true as const } : {};
  switch (item.kind) {
    case STRUCTURE_KINDS.WINDOW:
      return { ...place(item.sillMeters, item.heightMeters), ...(item.curtains && { curtains: item.curtains, colour: item.curtainTone ?? "cream" }), ...locked };
    case STRUCTURE_KINDS.DOOR: {
      const clear = item.swing === "in" ? { clear: [wall.before(from, 0), wall.before(to, 0), wall.before(to, on.width), wall.before(from, on.width)].map(at) } : {};
      return { ...place(0, item.heightMeters), hinge: item.hinge, opens: item.swing, ...clear, ...locked };
    }
    case STRUCTURE_KINDS.PICTURE: {
      const drawn = pictureDrawn(config, item, models);
      return { ...place(drawn.bottomMeters, drawn.heightMeters), colour: item.tone ?? "walnut", ...locked };
    }
    case STRUCTURE_KINDS.NICHE:
      return { ...place(item.bottomMeters, item.heightMeters), ...locked };
  }
}

/** The piece the followed screen stands on: its desk, or what is right under it while it does not hang on the wall. */
export function screenStandsOn(config: RoomMapConfig, models: Models, hold: ScreenHold | null = screenHold(config, models)): FurniturePlacement | null {
  if (!hold || hold.desk) return hold?.desk ?? null;
  if (hold.unit || hold.by === "wall" || hold.by === "none") return null;
  return pieceUnderScreen(config, models)?.item ?? null;
}

function describeScreen({ id, item }: ThingOf<"screen">, config: RoomMapConfig, models: Models): CalledScreen | null {
  const hold = screenHold(config, models);
  if (!hold) return null;
  const aspect = resolveScreenAspect(item.screenAspect);
  const on = screenStandsOn(config, models, hold);
  return {
    id,
    kind: hold.kind,
    inches: Math.round(screenDiagonal(hold.width, screenHeightPerWidth(aspect), "inch") * 10) / 10,
    aspect,
    held_by: hold.style,
    at: at(hold),
    turn: upTo360(hold.turn ?? 0),
    ...(on && { on: pieceId(on.id) }),
    ...(item.locked && { locked: true }),
    covers: [cover(onFloor(hold, hold.turn ?? 0, box(hold.width / 2, PANEL_DEPTH_M / 2)), hold.mount - hold.height / 2, hold.mount + hold.height / 2)],
  };
}

/** What a Hue light is drawn as: the user's pick, else what the bridge says, else a bulb. */
export const drawnAs = (channel: HueChannelPlacement, family: LampFamily | null | undefined): LampFamily => resolveHueFixture(channel) ?? family ?? "bulb";

function describeLamp({ id, item, fact }: ThingOf<"lamp">, config: RoomMapConfig): CalledLamp {
  const { widthMeters, depthMeters } = config.dimensions;
  const looks = drawnAs(item, fact?.family);
  const lies = turnAngle(item, looks, config);
  const name = item.label || fact?.name;
  return {
    id,
    light: id,
    ...named(name),
    looks: lampWord(looks),
    at: at(hueToPlanMetres(resolveHueChannelWorld(item, config.zones), widthMeters, depthMeters)),
    height: mm(lightHeightMetres(item, config)),
    // The way it lies, first zone to last, as a beam has it.
    ...(lies !== null && { turn: upTo360(lies) }),
    // Its facing is counted from the front wall.
    ...(ONE_SIDED.has(looks) && { turn: upTo360((resolveHueFacing(item) ?? autoHueFacing(item, config)) + 180) }),
    ...(item.locked && { locked: true }),
  };
}

const describeHouseLight = ({ id, item }: ThingOf<"house">, ceiling: number): CalledLamp => ({
  id,
  ...named(item.label),
  looks: lampWord(item.fixture),
  at: at(item),
  height: mm(decorLightHeight(item, ceiling)),
  ...(item.locked && { locked: true }),
});

function describeStrip({ id, item, light }: ThingOf<"strip">, config: RoomMapConfig, behind: UsbStripPlacement | undefined, hold: ScreenHold | null): CalledStrip {
  // The screen's own light is drawn on its back, whatever height the strip has.
  const points = item === behind && hold ? stripPoints(item).map((p) => ({ ...p, z: hold.mount })) : drawnStripPath(config, item);
  return {
    id,
    light,
    points: points.map(({ x, y, z }) => [mm(x), mm(y), mm(z)]),
    ...(item === behind && { behind: SCREEN_ID }),
    ...(item.locked && { locked: true }),
  };
}

export function describeRoom({ id, name }: { id: string; name: string }, stored: RoomMapConfig, facts: LightFacts): CalledRoom {
  const config = roomAsOpened(wholeRoom(stored));
  const things = thingsIn(config, facts);
  const models = classifyFurniture(config);
  const walls = wallsOfRoom(config);
  const { heightMeters } = config.dimensions;
  const hold = screenHold(config, models);
  const behind = backlightOf(config)?.strip;
  const all = <S extends Thing["sort"], T>(sort: S, describe: (thing: ThingOf<S>) => T | null): T[] =>
    things.flatMap((thing) => (thing.sort === sort ? (describe(thing as ThingOf<S>) ?? []) : [])) as T[];
  return {
    id,
    name: cleaned(name),
    seen: roomVersion(stored),
    height: mm(heightMeters),
    corners: resolveRoomFootprint(config).map(at),
    ...resolveRoomSurfaces(config),
    openings: all("opening", (thing) => describeOpening(thing, config, models, walls)),
    pieces: [...all("piece", (thing) => describePiece(thing, config, models)), ...all("build", (thing) => describeBuild(thing, heightMeters))],
    screens: all("screen", (thing) => describeScreen(thing, config, models)),
    lamps: [...all("lamp", (thing) => describeLamp(thing, config)), ...all("house", (thing) => describeHouseLight(thing, heightMeters))],
    strips: all("strip", (thing) => describeStrip(thing, config, behind, hold)),
  };
}
