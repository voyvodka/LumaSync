// Copies of several pieces at once, put down together on free floor.
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { unbound } from "@/features/strips/model/placementStrip";
import {
  type FurniturePlacement,
  resolveFurnitureType,
  resolveRoomFootprint,
  resolveStripWrap,
  type RoomMapConfig,
  STRUCTURE_KINDS,
  stripPoints,
  translateStrip,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { backlightOf } from "./backlight";
import { groupedBox } from "./groupedPole";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { scopeHueChannels } from "./hueChannelScope";
import { segmentsOf } from "./hueLamps";
import { cutsOf, overlaps } from "./insideWalls";
import { lightHeightMetres } from "./lightSeat";
import { furnitureObjectId, parseObjectId, pictureObjectId, usbStripObjectId } from "./objectId";
import { wallHeld } from "./pieceGeometry";
import { boxAround, type Box, legBoxes, moved, type Shift } from "./roomGroups";
import { woundAt } from "./stripWrap";
import { findWallItem } from "./wallItems";
import { freeWallSpot } from "./wallSpace";

/** Between the originals and copies right beside them, and the least a copy keeps off anything. */
const BESIDE_M = 0.1;
const CLEAR_M = 0.05;
const STEP_M = 0.1;
/** A light lower than this stands on something, or on the floor. */
const STANDS_M = 1.5;
const LAMP_M = 0.1;

const mm = (v: number) => Math.round(v * 1000) / 1000;
const isRug = (item: FurniturePlacement) => resolveFurnitureType(item.type) === "rug";
const piecesOf = (items: readonly FurniturePlacement[]) => items.flatMap((item) => coveredPieces(wallHeld(item))).map(boxAround);
const grown = ({ x0, x1, y0, y1 }: Box, by: number): Box => ({ x0: x0 - by, x1: x1 + by, y0: y0 - by, y1: y1 + by });

/** The steps to look at, nearest first: those that put the copies beside the originals, then those that put them in
 *  among them. */
function stepsFrom(hull: Box, width: number, depth: number): Shift[] {
  const [w, d] = [hull.x1 - hull.x0 + BESIDE_M, hull.y1 - hull.y0 + BESIDE_M];
  const along = (from: number, to: number, own: readonly number[]) => {
    const steps = Array.from({ length: Math.floor(to / STEP_M) - Math.ceil(from / STEP_M) + 1 }, (_, i) => (Math.ceil(from / STEP_M) + i) * STEP_M);
    return [...own.filter((v) => v >= from && v <= to), ...steps];
  };
  const xs = along(-hull.x0, width - hull.x1, [w, -w]);
  const ys = along(-hull.y0, depth - hull.y1, [d, -d]);
  const far = ({ x, y }: Shift) => Math.hypot(x, y);
  const steps = xs.flatMap((x) => ys.map((y) => ({ x, y }))).sort((a, b) => far(a) - far(b));
  const beside = ({ x, y }: Shift) => Math.abs(x) >= w - 1e-6 || Math.abs(y) >= d - 1e-6;
  return [...steps.filter(beside), ...steps.filter((step) => !beside(step))];
}

/** `ids` are the copies' own, in the order of what they were copied from. */
export type GroupCopy = { patch: Partial<RoomMapConfig>; ids: string[] } | "nothing" | "noRoom";

/**
 * A copy of each of `members` that can have one, all of them by one step so they stand to each other as the
 * originals do: beside those, else the nearest place that is free. They touch none of the originals, nor what else
 * stands on the floor, and lie in no wall; a rug's may go under what is not copied. A strip's is a drawn one, without the port, as a single copy is. A
 * picture's hangs on the free wall nearest it.
 */
export function copyGroup(cfg: RoomMapConfig, members: Iterable<string>, hueAreaId: string | null): GroupCopy {
  const picked = new Set(members);
  const furniture = cfg.furniture.filter((f) => picked.has(furnitureObjectId(f.id)));
  const strips = cfg.usbStrips.filter((s) => picked.has(usbStripObjectId(s.stripId)));
  const pictures = [...picked].flatMap((id) => {
    const ref = parseObjectId(id);
    return ref?.kind === "picture" ? (findWallItem(cfg, ref.structureId, "picture") ?? []) : [];
  });
  if (furniture.length + strips.length + pictures.length === 0) return "nothing";
  const made = new Map<string, string>();
  const patch: Partial<RoomMapConfig> = {};

  if (furniture.length + strips.length > 0) {
    const copies = copiedOnFloor(cfg, furniture, strips, hueAreaId);
    if (!copies) return "noRoom";
    furniture.forEach((f, i) => made.set(furnitureObjectId(f.id), furnitureObjectId(copies.furniture[i]!.id)));
    strips.forEach((s, i) => made.set(usbStripObjectId(s.stripId), usbStripObjectId(copies.strips[i]!.stripId)));
    if (furniture.length > 0) patch.furniture = [...cfg.furniture, ...copies.furniture];
    if (strips.length > 0) patch.usbStrips = [...cfg.usbStrips, ...copies.strips];
  }
  for (const picture of pictures) {
    const structures = patch.structures ?? cfg.structures ?? [];
    const spot = freeWallSpot({ ...cfg, ...patch, structures }, picture, picture);
    if (!spot) continue;
    const id = crypto.randomUUID();
    patch.structures = [...structures, { ...picture, ...spot, id }];
    made.set(pictureObjectId(picture.id), pictureObjectId(id));
  }
  const ids = [...picked].flatMap((id) => made.get(id) ?? []);
  return ids.length > 0 ? { patch, ids } : "noRoom";
}

function copiedOnFloor(
  cfg: RoomMapConfig,
  furniture: readonly FurniturePlacement[],
  strips: readonly UsbStripPlacement[],
  hueAreaId: string | null,
): { furniture: FurniturePlacement[]; strips: UsbStripPlacement[] } | null {
  const { widthMeters, depthMeters } = cfg.dimensions;
  const runOf = (strip: UsbStripPlacement) => (resolveStripWrap(strip) ? [groupedBox(cfg, strip)!] : legBoxes(stripPoints(strip)));
  const rugs = piecesOf(furniture.filter(isRug));
  const pieces = piecesOf(furniture.filter((f) => !isRug(f)));
  const runs = strips.flatMap(runOf);
  const all = [...rugs, ...pieces, ...runs];

  const others = cfg.furniture.filter((f) => !furniture.includes(f));
  const lamps = scopeHueChannels(cfg.hueChannels, hueAreaId).flatMap((lamp) => segmentsOf(lamp, cfg)).flatMap((channel) => {
    const { x, y } = hueToPlanMetres(resolveHueChannelWorld(channel, cfg.zones), widthMeters, depthMeters);
    return lightHeightMetres(channel, cfg) < STANDS_M ? [grown({ x0: x, x1: x, y0: y, y1: y }, LAMP_M)] : [];
  });
  const columns = resolveRoomStructures(cfg).flatMap((s) =>
    s.kind === STRUCTURE_KINDS.COLUMN ? [boxAround({ x: s.x - s.width / 2, y: s.y - s.depth / 2, width: s.width, height: s.depth, rotation: s.rotation })] : [],
  );
  const clear = (boxes: readonly Box[]) => boxes.map((box) => grown(box, CLEAR_M));
  const walls = cutsOf(resolveRoomFootprint(cfg));
  // The originals and the walls are in everything's way; the rest by what each is.
  const solid = [...walls, ...clear([...all, ...columns])];
  const standing = [...solid, ...clear([...piecesOf(others.filter((f) => !isRug(f))), ...(cfg.tvAnchor ? [boxAround(cfg.tvAnchor)] : []), ...lamps])];
  const taken = [
    { boxes: rugs, by: [...solid, ...clear(piecesOf(others.filter(isRug)))] },
    { boxes: pieces, by: standing },
    { boxes: runs, by: [...standing, ...clear(cfg.usbStrips.filter((s) => !strips.includes(s)).flatMap(runOf))] },
  ];

  const light = backlightOf(cfg)?.strip;
  const stripCopies = ({ x, y }: Shift) =>
    strips.map((strip): UsbStripPlacement => {
      const copy = { ...unbound(strip), stripId: crypto.randomUUID() };
      if (!resolveStripWrap(strip)) return translateStrip(copy, x, y);
      const from = groupedBox(cfg, strip)!;
      return woundAt(cfg, copy, { x: mm((from.x0 + from.x1) / 2 + x), y: mm((from.y0 + from.y1) / 2 + y) });
    });

  const hull = { x0: Math.min(...all.map((b) => b.x0)), x1: Math.max(...all.map((b) => b.x1)), y0: Math.min(...all.map((b) => b.y0)), y1: Math.max(...all.map((b) => b.y1)) };
  for (const step of stepsFrom(hull, widthMeters, depthMeters)) {
    if (taken.some(({ boxes, by }) => boxes.some((box) => by.some((other) => overlaps(moved(box, step), other))))) continue;
    const copies = stripCopies(step);
    // Beside the screen it would be read as its light, or leave the screen with two and neither.
    if (strips.length > 0 && backlightOf({ ...cfg, usbStrips: [...cfg.usbStrips, ...copies] })?.strip !== light) continue;
    return { furniture: furniture.map((f) => ({ ...f, id: crypto.randomUUID(), x: mm(f.x + step.x), y: mm(f.y + step.y) })), strips: copies };
  }
  return null;
}
