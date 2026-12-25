// A window or a door put over a picture: that goes to the nearest free place on a wall, and where no wall has one the
// opening stops beside it, as it does beside another opening. What a light's place depends on is never moved so: the
// screen, a strip and a Hue light stay, and the opening goes there all the same.
import { classifyFurniture, type FurnitureModel } from "@/features/room-view/model/furnitureModel";
import { pictureDrawn } from "@/features/room-view/model/pictureDrawn";
import { type PictureStructure, resolveRoomFootprint, type RoomCorner, type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { type Opening, openingOn, widenedOpening, widestOpening } from "./openings";
import { anchorWallItem, DOOR_CASING_M, pointOn, type WallAnchor } from "./roomStructures";
import { editStructure, type StructuresPatch } from "./storedStructures";
import { curtainHalf, freeWallSpot, GAP, openingHanging, stretchesOn } from "./wallSpace";

/** Where the pictures go that something makes way for, by their own ids. */
export type Aside = ReadonlyMap<string, RoomCorner>;
export const NOTHING_ASIDE: Aside = new Map();

export interface WallPlace extends WallAnchor {
  aside: Aside;
}

type Models = ReadonlyMap<string, FurnitureModel>;

const EPS = 1e-6;
const picturesOf = (config: Pick<RoomMapConfig, "structures">) => resolveRoomStructures(config).filter((s): s is PictureStructure => s.kind === STRUCTURE_KINDS.PICTURE);
const isOpening = (s: { kind: string }): s is Opening => s.kind === STRUCTURE_KINDS.WINDOW || s.kind === STRUCTURE_KINDS.DOOR;

/** Half of what it takes of its wall, as a picture beside it is kept off it. */
const halfOf = (item: Opening, width: number) => (item.kind === STRUCTURE_KINDS.DOOR ? width / 2 : curtainHalf(item, width));

/** What it covers up the wall: a door from the floor, and curtains down to it. */
function heightsOf(item: Opening): [number, number] {
  if (item.kind === STRUCTURE_KINDS.DOOR) return [0, item.heightMeters + DOOR_CASING_M];
  const head = item.sillMeters + item.heightMeters;
  return item.curtains ? [0, head + 0.1] : [item.sillMeters, head];
}

const crosses = (config: RoomMapConfig, item: Opening, picture: PictureStructure) => {
  const [low, high] = heightsOf(item);
  const { bottomMeters, heightMeters } = pictureDrawn(config, picture);
  return low < bottomMeters + heightMeters - EPS && high > bottomMeters + EPS;
};

/** Whether `item` at `on` lies over some of the picture, or nearer to it than `off`. */
function covers(config: RoomMapConfig, item: Opening, on: WallAnchor, picture: PictureStructure, off = 0): boolean {
  const hung = crosses(config, item, picture) ? anchorWallItem(picture, config) : null;
  return hung?.edge === on.edge && Math.abs(hung.centre - on.centre) < halfOf(item, on.width) + off + hung.width / 2 - EPS;
}

const casingOf = (item: Opening) => (item.kind === STRUCTURE_KINDS.DOOR ? DOOR_CASING_M : 0);

/** The pictures `item` hangs over where it is: they stay through whatever does not move the one or the other. */
function overAlready(config: RoomMapConfig, item: Opening): ReadonlySet<string> {
  const on = anchorWallItem(item, config);
  return new Set(on ? picturesOf(config).flatMap((picture) => (covers(config, item, on, picture, casingOf(item)) ? picture.id : [])) : []);
}

/** The room with `item` at `on`, the pictures of `without` taken down. */
function withOpening(config: RoomMapConfig, item: Opening, on: WallAnchor, without: readonly PictureStructure[]): RoomMapConfig {
  const at = on.alongX ? { x: on.centre, y: on.at } : { x: on.at, y: on.centre };
  const others = resolveRoomStructures(config).filter((s) => s.id !== item.id && !without.some(({ id }) => id === s.id));
  return { ...config, structures: [...others, { ...item, ...at, width: on.width }] };
}

/** Where the pictures `item` covers at `on`, but for those that `stay`, are hung instead, or null where one of them has
 *  nowhere to go. A locked one is moved by nothing but the hand that unlocks it. */
function asideFor(config: RoomMapConfig, item: Opening, on: WallAnchor, shown: Aside, models: Models, stay?: ReadonlySet<string>): Aside | null {
  // One sent aside already hangs back only once there is as much beside it as it is given, and so without a jump.
  const covered = picturesOf(config).filter((picture) => !stay?.has(picture.id) && covers(config, item, on, picture, shown.has(picture.id) ? GAP : casingOf(item)));
  if (covered.length === 0) return NOTHING_ASIDE;
  if (covered.some(({ locked }) => locked)) return null;
  const room = withOpening(config, item, on, covered);
  const aside = new Map<string, RoomCorner>();
  for (const picture of covered) {
    const spot = freeWallSpot(room, picture, picture, { shown: shown.get(picture.id), models });
    if (!spot) return null;
    aside.set(picture.id, spot);
    room.structures = [...room.structures!, { ...picture, ...spot }];
  }
  return aside;
}

interface Around {
  shown?: Aside;
  /** The pictures that hang under it as they are. */
  stay?: ReadonlySet<string>;
  /** Its middle stays between these. */
  within?: readonly [number, number];
}

/** `item` with its middle as near `along` as wall `edge` has room for it, and for the pictures it would cover somewhere
 *  else; null where it has none. */
export function openingPlaced(config: RoomMapConfig, item: Opening, edge: number, along: number, { shown = NOTHING_ASIDE, stay, within }: Around = {}): WallPlace | null {
  const pictures = picturesOf(config).filter((picture) => !stay?.has(picture.id) && crosses(config, item, picture));
  const free = openingOn(config, item, edge, along);
  if (!free || pictures.length === 0) return free && { ...free, aside: NOTHING_ASIDE };
  const models = classifyFurniture(config);
  const placed = (on: WallAnchor): WallPlace | null => {
    const aside = asideFor(config, item, on, shown, models, stay);
    return aside && { ...on, aside };
  };
  const there = placed(free);
  if (there) return there;
  // Beside each of them, or as far on as it can still be pushed along this wall.
  const beside = halfOf(item, free.width) + GAP;
  const bare: RoomMapConfig = { ...config, structures: resolveRoomStructures(config).filter((s) => s.id !== item.id && !pictures.some(({ id }) => id === s.id)) };
  const spots = pictures.flatMap((picture) => {
    const hung = anchorWallItem(picture, config);
    const off = beside + picture.width / 2;
    return [
      ...(hung?.edge === edge ? [hung.centre - off, hung.centre + off] : []),
      ...stretchesOn(bare, picture, edge, models).flatMap(({ first, last }) => [first + off, last - off]),
    ];
  });
  return (
    spots
      .flatMap((spot) => openingOn(config, item, edge, spot) ?? [])
      .filter(({ centre }) => !within || (centre >= within[0] - EPS && centre <= within[1] + EPS))
      .sort((a, b) => Math.abs(a.centre - along) - Math.abs(b.centre - along))
      .reduce<WallPlace | null>((found, on) => found ?? placed(on), null)
  );
}

/** The pictures of `aside` hung there; the rest of the list as it is stored. */
export function hungAside(patch: StructuresPatch, aside: Aside): StructuresPatch {
  let next = patch;
  for (const [id, spot] of aside) next = editStructure(next, id, STRUCTURE_KINDS.PICTURE, (stored) => ({ ...stored, ...spot }) as typeof stored) ?? next;
  return next;
}

/** The pictures `now` has somewhere else than `began`, and `now` with them back there: each step of one gesture asks
 *  where they go from where they hung as it began. */
export function sinceBegun(began: RoomMapConfig, now: RoomMapConfig): { config: RoomMapConfig; shown: Aside } {
  if (began === now) return { config: now, shown: NOTHING_ASIDE };
  const [shown, home] = [new Map<string, RoomCorner>(), new Map<string, RoomCorner>()];
  const hung = new Map(picturesOf(now).map((picture) => [picture.id, picture]));
  for (const { id, x, y } of picturesOf(began)) {
    const is = hung.get(id);
    if (!is || (is.x === x && is.y === y)) continue;
    shown.set(id, { x: is.x, y: is.y });
    home.set(id, { x, y });
  }
  return { config: shown.size === 0 ? now : { ...now, ...hungAside(now, home) }, shown };
}

/** A new window or door set in where it says, with what it covers hung elsewhere. */
export function openingAdded(config: RoomMapConfig, added: Opening): StructuresPatch {
  const on = anchorWallItem(added, config);
  const aside = on && asideFor(config, added, on, NOTHING_ASIDE, classifyFurniture(config));
  const stored = Array.isArray(config.structures) ? config.structures : [];
  return hungAside({ structures: [...stored, added] }, aside ?? NOTHING_ASIDE);
}

/** `item` made `width` wide where it is, moved along as `widenedOpening` does and past a picture that has nowhere to go. */
function widened(config: RoomMapConfig, item: Opening, width: number, shown?: Aside): WallPlace | null {
  const { x, y } = widenedOpening(config, item, width);
  const on = anchorWallItem({ x, y, width }, config);
  if (!on) return null;
  // The part of the wall it is in, between its neighbours.
  const most = widestOpening(config, item);
  const whole = anchorWallItem({ ...widenedOpening(config, item, most) }, config)!;
  const spare = Math.max((whole.width - width) / 2, 0);
  return openingPlaced(config, { ...item, x, y, width }, on.edge, on.centre, { shown, stay: overAlready(config, item), within: [whole.centre - spare, whole.centre + spare] });
}

/** The most of `from` to `to`, in centimetres, that `fits`, which `from` does and `to` does not. */
function asFarAs(from: number, to: number, fits: (value: number) => boolean): number {
  let [good, bad] = [Math.round(from * 100), Math.round(to * 100)];
  while (Math.abs(bad - good) > 1) {
    const middle = Math.trunc((good + bad) / 2);
    if (fits(middle / 100)) good = middle;
    else bad = middle;
  }
  return good / 100;
}

/** As wide as it can be made: between its neighbours, less what a picture needs that has no other wall. */
export function widestMakingWay(config: RoomMapConfig, item: Opening): number {
  const most = widestOpening(config, item);
  if (most <= item.width || widened(config, item, most) || !widened(config, item, item.width)) return most;
  return asFarAs(item.width, most, (width) => widened(config, item, width) !== null);
}

/** `item` with its size or its curtains as `patch` has them, the pictures it then covers hung elsewhere. A size stops at
 *  a picture that has nowhere to go; one it lay over already stays, and is no reason to. */
export function openingEdited(config: RoomMapConfig, item: Opening, patch: Partial<Opening>, shown?: Aside): StructuresPatch | null {
  const write = (to: Partial<Opening>, aside: Aside = NOTHING_ASIDE) => {
    const next = editStructure(config, item.id, item.kind, (stored) => ({ ...stored, ...to }) as typeof stored);
    return next && hungAside(next, aside);
  };
  const stay = overAlready(config, item);
  const place = (to: Partial<Opening>): WallPlace | null => {
    const next = { ...item, ...to } as Opening;
    if (to.width !== undefined && to.width > item.width) return widened(config, item, to.width, shown);
    const on = anchorWallItem(next, config);
    const aside = on && asideFor(config, next, on, shown ?? NOTHING_ASIDE, classifyFurniture(config), stay);
    return aside && { ...on, aside };
  };
  const written = (to: Partial<Opening>) => {
    const at = place(to);
    if (!at) return null;
    return write(to.width === undefined ? to : { ...to, ...pointOn(at) }, at.aside);
  };
  const [was, now] = [heightsOf(item), heightsOf({ ...item, ...patch } as Opening)];
  const width = patch.width ?? item.width;
  const grows = halfOf({ ...item, ...patch } as Opening, width) > halfOf(item, item.width) + EPS || now[0] < was[0] - EPS || now[1] > was[1] + EPS;
  if (!grows) return write(patch);
  const all = written(patch);
  if (all) return all;
  const key = (["width", "heightMeters", "sillMeters"] as const).find((each) => each in patch) as "width" | "heightMeters" | undefined;
  if (!key || !place({})) return write(patch);
  const most = asFarAs(item[key], patch[key]!, (value) => place({ ...patch, [key]: value }) !== null);
  return written({ ...patch, [key]: most });
}

/** The room `to` that its walls were changed into from `from`: a picture an opening came to cover on the way is hung on
 *  another wall. One it covered before, or that no wall has room for, stays. */
export function clearedWalls(from: RoomMapConfig, to: RoomMapConfig): RoomMapConfig["structures"] {
  const openings = (config: RoomMapConfig) => resolveRoomStructures(config).filter(isOpening);
  const under = (config: RoomMapConfig) => {
    const placed = openings(config).flatMap((item) => {
      const on = anchorWallItem(item, config);
      return on ? [{ item, on }] : [];
    });
    return picturesOf(config).filter((picture) => placed.some(({ item, on }) => covers(config, item, on, picture)));
  };
  const before = new Set(under(from).map(({ id }) => id));
  const came = under(to).filter(({ id, locked }) => !locked && !before.has(id));
  if (came.length === 0) return to.structures;
  const models = classifyFurniture(to);
  let next = to;
  for (const picture of came) {
    const bare = { ...next, structures: resolveRoomStructures(next).filter(({ id }) => id !== picture.id) };
    const spot = freeWallSpot(bare, picture, picture, { models });
    if (spot) next = { ...next, ...hungAside(next, new Map([[picture.id, spot]])) };
  }
  return next.structures;
}

/** Where a copy of `item` goes: the free wall nearest it. Where none is free of furniture a window or a door goes over
 *  that, and a picture over its original; null for an opening no wall has a stretch for. */
export function copySpot(config: RoomMapConfig, item: Opening | PictureStructure): RoomCorner | null {
  if (item.kind === STRUCTURE_KINDS.PICTURE) return freeWallSpot(config, item, item) ?? { x: item.x, y: item.y };
  const free = freeWallSpot(config, openingHanging(item), item);
  if (free) return free;
  const own = anchorWallItem(item, config);
  const walls = resolveRoomFootprint(config).length;
  for (let turn = 0; own && turn < walls; turn++) {
    const on = openingPlaced(config, { ...item, id: "" }, (own.edge - turn + walls) % walls, own.centre);
    if (on) return pointOn(on);
  }
  return null;
}
