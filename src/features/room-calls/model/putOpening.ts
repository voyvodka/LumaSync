// What is set in a wall or hangs on one, by where it runs along it.
import { hungAside, NOTHING_ASIDE, openingPlaced } from "@/features/room-map/model/makeWay";
import { BETWEEN_OPENINGS, freeParts, LEAST_OPENING_M, type Opening, wallOf } from "@/features/room-map/model/openings";
import { DOOR, PICTURE, WINDOW } from "@/features/room-map/model/placeExtras";
import { anchorWallItem } from "@/features/room-map/model/roomStructures";
import { editStructure } from "@/features/room-map/model/storedStructures";
import { PICTURE_SIDE_M, pictureBottom, picturesUpTo } from "@/features/room-map/model/wallItems";
import { CURTAIN_TONES, type CurtainStyle, type FurnitureTone, PICTURE_TONES, type RoomStructure, STRUCTURE_KINDS, type WallStructure } from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import type { ChangeOf, ThingFields } from "./changes";
import type { OPENING_KINDS } from "./catalogue";
import { mm, wallsOfRoom } from "./describe";
import type { Hands } from "./hands";
import { known, only } from "./putPiece";
import { needed } from "./shape";
import type { ThingOf } from "./things";
import { refuse } from "./wire";

type OpeningKind = (typeof OPENING_KINDS)[number];

const RUN = ["wall", "from", "to", "bottom", "top"] as const;
const FIELDS: Record<OpeningKind, ReadonlySet<string>> = {
  window: new Set<keyof ThingFields>([...RUN, "curtains", "colour"]),
  door: new Set<keyof ThingFields>([...RUN, "hinge", "opens"]),
  picture: new Set<keyof ThingFields>([...RUN, "colour"]),
  niche: new Set<keyof ThingFields>(RUN),
};

/** Not in the library: one as deep as a shelf, at a height to see into. */
const NICHE = { kind: "niche", bottomMeters: 0.9, heightMeters: 0.8, depth: 0.2 } as const;
const HAIR = 0.0015;

interface Run {
  wall: number;
  from: number;
  to: number;
  bottom: number;
  top: number;
}

/** The heights it is stored at: a door stands on the floor, and a picture hangs no higher than the walls are drawn. */
function heightsOf(kind: OpeningKind, { bottom, top }: Run, ceiling: number) {
  const tall = mm(top - bottom);
  if (bottom < -HAIR || tall < (kind === "window" || kind === "door" ? LEAST_OPENING_M : PICTURE_SIDE_M[0]) - HAIR) refuse("does_not_fit");
  if (top > ceiling + HAIR) refuse("does_not_fit", { most: ceiling });
  const low = mm(Math.max(bottom, 0));
  switch (kind) {
    case "window":
      return { sillMeters: low, heightMeters: tall };
    case "door":
      return low > HAIR ? refuse("does_not_fit") : { heightMeters: tall };
    case "picture":
      if (tall > picturesUpTo(ceiling) + HAIR) refuse("does_not_fit", { most: mm(picturesUpTo(ceiling)) });
      // To the millimetre where it fits, and as the editor lowers one where it does not.
      return { heightMeters: tall, bottomMeters: top <= picturesUpTo(ceiling) + HAIR ? low : pictureBottom({ heightMeters: tall }, (bottom + top) / 2, ceiling) };
    case "niche":
      return { bottomMeters: low, heightMeters: tall };
  }
}

/** What of the wall it takes, up and down as well for what hangs before it. */
function heightOf(item: WallStructure): [number, number] {
  if (item.kind === STRUCTURE_KINDS.WINDOW) return [item.sillMeters, item.sillMeters + item.heightMeters];
  return item.kind === STRUCTURE_KINDS.DOOR ? [0, item.heightMeters] : [item.bottomMeters, item.bottomMeters + item.heightMeters];
}

/** `item` in the room where `run` has it, or refused where that is no place for it. What the editor keeps apart it
 *  moves along by as much as that takes, and a picture that a window or a door covers hangs elsewhere. */
function lay(h: Hands, item: WallStructure, run: Run): void {
  const wall = wallsOfRoom(h.room)[run.wall] ?? refuse("does_not_fit");
  const [from, to, width] = [run.from, run.to, mm(run.to - run.from)];
  const least = item.kind === "window" || item.kind === "door" ? LEAST_OPENING_M : PICTURE_SIDE_M[0];
  if (width < least - HAIR || from < -HAIR) refuse("does_not_fit");
  if (to > wall.length + HAIR) refuse("does_not_fit", { most: mm(wall.length) });
  if (item.kind === "picture" && width > PICTURE_SIDE_M[1] + HAIR) refuse("does_not_fit", { most: PICTURE_SIDE_M[1] });

  const heights = heightsOf(item.kind, run, h.room.dimensions.heightMeters);
  const on = wallOf(h.room, run.wall)!;
  const middle = wall.axis((from + to) / 2);
  const spot = (centre: number) => (on.alongX ? { x: fine(centre), y: on.at } : { x: on.at, y: fine(centre) });
  const next = { ...item, ...heights, ...spot(middle), width } as WallStructure;
  const [low, high] = heightOf(next);
  for (const other of resolveRoomStructures(h.room)) {
    const hung = isWallStructure(other) && other.id !== item.id ? anchorWallItem(other, h.room) : null;
    if (!hung || hung.edge !== run.wall || !isWallStructure(other)) continue;
    if (Math.abs(hung.centre - middle) >= (hung.width + width) / 2 - HAIR) continue;
    const [under, over] = heightOf(other);
    const both = next.kind !== "picture" && other.kind !== "picture";
    // A window and a door send a picture aside; anything else is over it.
    if (both || ((next.kind === "picture" || next.kind === "niche") && under < high - HAIR && over > low + HAIR)) refuse("does_not_fit");
  }

  let [centre, aside] = [middle, NOTHING_ASIDE];
  if (next.kind === "window" || next.kind === "door") {
    const placed = openingPlaced(h.room, next as Opening, run.wall, middle) ?? refuse("does_not_fit");
    [centre, aside] = [placed.centre, placed.aside];
  } else if (next.kind === "niche") {
    const parts = freeParts(h.room, on, item.id).filter(([lo, hi]) => hi - lo >= width - 1e-6);
    const near = parts.map(([lo, hi]) => Math.min(Math.max(middle, lo + width / 2), Math.max(hi - width / 2, lo + width / 2)));
    centre = near.length > 0 ? near.reduce((best, one) => (Math.abs(one - middle) < Math.abs(best - middle) ? one : best)) : refuse("does_not_fit");
  }
  // Further than two of them are kept apart, it is not where it was asked for any more.
  if (Math.abs(centre - middle) > BETWEEN_OPENINGS + HAIR) refuse("does_not_fit");

  const laid = { ...next, ...spot(centre) } as RoomStructure;
  const stored = editStructure(h.room, item.id, item.kind, (was) => ({ ...was, ...laid }) as RoomStructure);
  if (!stored) h.roomForOne();
  h.apply(hungAside(stored ?? { structures: [...(Array.isArray(h.room.structures) ? h.room.structures : []), laid] }, aside));
}

const fine = (v: number) => Math.round(v * 10_000) / 10_000;

/** What it looks like, as its card has it. */
function looks(change: ThingFields): Record<string, unknown> {
  const { curtains, hinge, opens } = change;
  return {
    ...(curtains && { curtains: curtains === "none" ? undefined : (curtains satisfies CurtainStyle) }),
    ...(hinge && { hinge }),
    ...(opens && { swing: opens }),
  };
}

const colourOf = (kind: OpeningKind, colour: string | undefined): Record<string, FurnitureTone | undefined> =>
  colour === undefined ? {} : kind === "window" ? { curtainTone: known(colour as FurnitureTone, CURTAIN_TONES) } : { tone: known(colour as FurnitureTone, PICTURE_TONES) };

export function putOpening(h: Hands, change: ChangeOf<"put">, kind: OpeningKind): void {
  const { where } = change;
  only(change, FIELDS[kind], where);
  const [wall, from, to] = [needed(change.wall, `${where}.wall`), needed(change.from, `${where}.from`), needed(change.to, `${where}.to`)];
  h.roomForOne();
  const ceiling = h.room.dimensions.heightMeters;
  const usual = { window: [WINDOW.sillMeters, WINDOW.heightMeters], door: [0, DOOR.heightMeters], picture: [PICTURE.bottomMeters, PICTURE.heightMeters], niche: [NICHE.bottomMeters, NICHE.heightMeters] }[kind];
  const bottom = change.bottom ?? usual[0]!;
  const top = change.top ?? Math.min(bottom + usual[1]!, ceiling);
  const base = { id: h.newId(), x: 0, y: 0, width: 0 };
  const made = { window: { ...WINDOW, curtains: undefined }, door: DOOR, picture: PICTURE, niche: NICHE }[kind];
  lay(h, { ...made, ...base, ...looks(change), ...colourOf(kind, change.colour) } as WallStructure, { wall, from, to, bottom, top });
  const id = h.things().find((thing) => thing.sort === "opening" && thing.item.id === base.id)!.id;
  h.made.push(id);
  h.call(change.as, id, where);
}

export function setOpening(h: Hands, { item }: ThingOf<"opening">, change: ChangeOf<"set">): void {
  only(change, FIELDS[item.kind], change.where);
  const next = { ...item, ...looks(change), ...colourOf(item.kind, change.colour) } as WallStructure;
  const on = anchorWallItem(item, h.room) ?? refuse("failed");
  const middle = wallsOfRoom(h.room)[on.edge]!.along(on.centre);
  const [bottom, top] = heightOf(item);
  const run: Run = { wall: on.edge, from: middle - on.width / 2, to: middle + on.width / 2, bottom, top };
  const moved = RUN.some((key) => change[key] !== undefined && Math.abs(change[key]! - run[key]) > HAIR);
  if (moved) return lay(h, next, { ...run, ...Object.fromEntries(RUN.flatMap((key) => (change[key] === undefined ? [] : [[key, change[key]]]))) });
  // Curtains reach past their window, and what hangs there makes way where it can.
  const placed = item.kind === "window" && change.curtains !== undefined ? openingPlaced(h.room, next as Opening, on.edge, on.centre) : null;
  const patch = editStructure(h.room, item.id, item.kind, (was) => ({ ...was, ...looks(change), ...colourOf(item.kind, change.colour) }) as RoomStructure);
  if (patch) h.apply(placed && Math.abs(placed.centre - on.centre) < HAIR ? hungAside(patch, placed.aside) : patch);
}
