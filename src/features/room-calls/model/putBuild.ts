// The columns and the beams, which the editor draws and keeps and has no card for.
import { shiftAllInside } from "@/features/room-map/model/insideWalls";
import { type Box, boxAround } from "@/features/room-map/model/roomGroups";
import { editStructure } from "@/features/room-map/model/storedStructures";
import { type BeamStructure, type ColumnStructure, resolveRoomFootprint, type RoomStructure, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";

import type { ChangeOf, ThingFields } from "./changes";
import { beamTurn, mm } from "./describe";
import type { Hands } from "./hands";
import { BUILD_SIZES, COLUMN, COLUMN_SHAPES } from "./kinds";
import { known, only, sized } from "./putPiece";
import { needed } from "./shape";
import type { ThingOf } from "./things";
import { refuse } from "./wire";

const FIELDS = {
  column: new Set<keyof ThingFields>(["name", "at", "size", "turn", "shape"]),
  beam: new Set<keyof ThingFields>(["name", "at", "size", "turn"]),
};

type Build = ColumnStructure | BeamStructure;

const boxOf = (item: Build): Box => {
  if (item.kind === STRUCTURE_KINDS.COLUMN) return boxAround({ x: item.x - item.width / 2, y: item.y - item.depth / 2, width: item.width, height: item.depth, rotation: item.rotation });
  const [length, x, y] = [Math.hypot(item.x2 - item.x1, item.y2 - item.y1), (item.x1 + item.x2) / 2, (item.y1 + item.y2) / 2];
  return boxAround({ x: x - length / 2, y: y - item.width / 2, width: length, height: item.width, rotation: beamTurn(item) });
};

/** The same whole in the room, or refused. */
export function buildInside<T extends Build>(h: Hands, item: T): T {
  const by = shiftAllInside([boxOf(item)], resolveRoomFootprint(h.room)) ?? refuse("does_not_fit");
  if (by.x === 0 && by.y === 0) return item;
  if (item.kind === STRUCTURE_KINDS.COLUMN) return { ...item, x: mm(item.x + by.x), y: mm(item.y + by.y) };
  return { ...item, x1: mm(item.x1 + by.x), x2: mm(item.x2 + by.x), y1: mm(item.y1 + by.y), y2: mm(item.y2 + by.y) };
}

function beamFrom(item: BeamStructure, change: ThingFields): BeamStructure {
  const [length, width, drop] = change.size ?? [Math.hypot(item.x2 - item.x1, item.y2 - item.y1), item.width, item.dropMeters];
  const [x, y] = change.at ?? [(item.x1 + item.x2) / 2, (item.y1 + item.y2) / 2];
  const a = ((change.turn ?? beamTurn(item)) * Math.PI) / 180;
  const [dx, dy] = [(Math.cos(a) * length) / 2, (Math.sin(a) * length) / 2];
  return { ...item, x1: mm(x - dx), y1: mm(y - dy), x2: mm(x + dx), y2: mm(y + dy), width: mm(width), dropMeters: mm(drop) };
}

function columnFrom(item: ColumnStructure, change: ThingFields): ColumnStructure {
  const [width, depth] = change.size ?? [item.width, item.depth];
  const [x, y] = change.at ?? [item.x, item.y];
  const shape = known(change.shape, COLUMN_SHAPES);
  return { ...item, x: mm(x), y: mm(y), width: mm(width), depth: mm(depth), ...(change.turn !== undefined && { rotation: ((change.turn % 360) + 360) % 360 }), ...(shape && { shape }) };
}

function built(h: Hands, item: Build, change: ThingFields): Build {
  sized(change.size, BUILD_SIZES[item.kind]);
  if (change.at) h.onFloor(change.at);
  const next = item.kind === STRUCTURE_KINDS.COLUMN ? columnFrom(item, change) : beamFrom(item, change);
  if (change.name !== undefined) Object.assign(next, { label: change.name || undefined });
  const placed = change.at !== undefined || change.size !== undefined || change.turn !== undefined;
  return placed ? buildInside(h, next) : next;
}

export function putBuild(h: Hands, change: ChangeOf<"put">, kind: Build["kind"]): void {
  const { where } = change;
  only(change, FIELDS[kind], where);
  needed(change.at, `${where}.at`);
  const [width, depth, tall] = BUILD_SIZES[kind].usual;
  const id = h.newId();
  const base: Build = kind === COLUMN ? { id, kind, x: 0, y: 0, width, depth } : { id, kind: "beam", x1: 0, y1: 0, x2: width, y2: 0, width: depth, dropMeters: tall };
  h.addStructure(built(h, base, change));
  const made = h.things().find((thing) => thing.sort === "build" && thing.item.id === id)!.id;
  h.made.push(made);
  h.call(change.as, made, where);
}

export function setBuild(h: Hands, { item }: ThingOf<"build">, change: ChangeOf<"set">): void {
  only(change, FIELDS[item.kind], change.where);
  const next = built(h, item, change);
  h.apply(editStructure(h.room, item.id, item.kind, (was) => ({ ...was, ...next }) as RoomStructure) ?? {});
}
