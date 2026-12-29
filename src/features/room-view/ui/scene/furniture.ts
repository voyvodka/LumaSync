// Parametric furniture, built in code from rounded boxes, cylinders and spheres: every model
// stretches to the piece's own width and depth instead of distorting a fixed asset, and every part
// stays inside the footprint the room map gives it. Which model a piece is lives in
// `model/furnitureModel.ts`; this file only builds it.
import { Color } from "three";

import { type FurniturePlacement, resolveFurnitureTop } from "@/shared/contracts/roomMap";

import {
  armWidth,
  contactShade,
  cornerFits,
  cornerRun,
  type DeskLook,
  DESK_TOP,
  FURNITURE_TONE_COLORS,
  type FurnitureModel,
  furnitureColours,
  modelTop,
  screenBend,
  tvUnitBay,
  wardrobeDoors,
} from "../../model/furnitureModel";
import { coveredRects, deskPlan } from "../../model/deskPlan";
import { monitorHold } from "../../model/screenHold";
import { SHELF_BOARD, SHELF_WALL, shelfPlan } from "../../model/shelfPlan";
import { KIT, shade } from "./accentKit";
import type * as Accents from "./accents";
import { PALETTE } from "./palette";
import type { FinishKind } from "./finishes";
import { ball, bar, block, cushion, hashString, leaf, type Part, type Path, ring, rod, rounded, seeded, strap, turned } from "./parts";

/** The colours one piece is built from: its upholstery and its wood, each a base and two shades. */
interface Finish {
  fabric: number;
  fabricDeep: number;
  cushion: number;
  wood: number;
  woodDark: number;
  /** Legs and frames: the user's wood a shade down, else walnut under the default oak. */
  leg: number;
  toned: boolean;
}

function fabricOf(base: number): Pick<Finish, "fabric" | "fabricDeep" | "cushion"> {
  return { fabric: base, fabricDeep: shade(base, 0.84), cushion: Math.min(0xffffff, new Color(base).lerp(new Color(0xffffff), 0.1).getHex()) };
}

function finishFor(item: FurniturePlacement, model: FurnitureModel): Finish {
  const { fabric, wood, woodToned } = furnitureColours(item, model);
  const woodDark = woodToned ? shade(wood, 0.78) : PALETTE.oakDark;
  return { ...fabricOf(fabric), wood, woodDark, leg: woodToned ? woodDark : PALETTE.walnut, toned: woodToned };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** The piece as parts in its own frame: x across its width, z across its depth, origin at the
 *  footprint's centre on the floor. Unrotated, a seat faces the TV wall (−z), as the room
 *  templates place it; a bed's head and a cabinet's back are at +z. One that stands on another piece is
 *  built from there up, and without `accents` as a plain block. */
export function furnitureParts(item: FurniturePlacement, model: FurnitureModel, accents?: typeof Accents): Part[] {
  const w = Math.max(item.width, 0.1);
  const d = Math.max(item.height, 0.1);
  const rand = seeded(hashString(item.id));
  const f = finishFor(item, model);
  const top = resolveFurnitureTop(item);
  const parts =
    model.kind === "computer" || model.kind === "speaker" || model.kind === "laptop" || model.kind === "mirror" || model.kind === "wallShelf" || model.kind === "radiator"
      ? (accents?.[model.kind](KIT, w, model.kind === "computer" || model.kind === "speaker" ? d : Math.max(item.height, 0.03), f.wood) ?? [block(w, modelTop(model), d, 0, 0, 0, f.wood, 0.01)])
      : model.kind === "monitor"
      ? (accents?.monitor(KIT, monitorHold(model), screenBend("monitor", model.aspect, w, model.curve)) ?? [block(w, model.tall, 0.02, 0, model.mount - model.tall / 2, 0, PALETTE.bezel, 0.004)])
      : model.kind === "desk" && model.look
        ? shapedDesk(w, d, model.screenX ?? model.keys?.x ?? null, model.look, f, top ?? DESK_TOP, accents, model.bare)
        : build(w, d, model, f, rand, top, Math.cos(((item.rotation ?? 0) * Math.PI) / 180) < -1e-6);
  tagFinishes(parts, f);
  // A stored height scales the model upright; the shelving kinds and a desk of a picked look take it as a
  // dimension instead, and a monitor as where its panel hangs.
  const stood = (model.kind === "box" || model.kind === "plant" || model.kind === "mirror") && model.on ? modelTop(model) : undefined;
  const tall = top ?? stood;
  if (tall !== undefined && !(model.kind === "desk" && model.look) && model.kind !== "monitor" && model.kind !== "wallShelf" && model.kind !== "bookshelf" && model.kind !== "wardrobe" && model.kind !== "rug") {
    const scale = tall / (stood === undefined ? modelTop(model) : modelTop({ ...model, on: undefined } as FurnitureModel));
    for (const part of parts) part.geometry.scale(1, scale, 1);
  }
  return parts;
}

/** Where a piece shades the floor, in its own frame: its footprint's shape, not its bounding box — an
 *  L's open corner and the floor round a pot stay light — and a spot under each leg. */
export function groundShade(item: FurniturePlacement, model: FurnitureModel): Array<{ x: number; z: number; hw: number; hd: number; shade: number; round?: boolean; margin?: number }> {
  const [hw, hd] = [item.width / 2, item.height / 2];
  const shade = contactShade(model);
  const r = Math.min(hw, hd);
  const { kind } = model;
  if (kind === "upholstered" && model.corner !== null && cornerFits(item.width, item.height)) {
    const { runD, chaiseW } = cornerRun(item.width, item.height);
    return [
      { x: 0, z: hd - runD / 2, hw, hd: runD / 2, shade },
      { x: (model.corner === "left" ? -1 : 1) * (hw - chaiseW / 2), z: -runD / 2, hw: chaiseW / 2, hd: hd - runD / 2, shade },
    ];
  }
  if (kind === "monitor") return model.base > 0 ? [] : [{ x: 0, z: 0, hw: Math.min(0.125, item.width * 0.21), hd: 0.09, shade }];
  if (kind === "desk") return coveredRects(item).map(({ x, y, hw, hd }) => ({ x, z: y, hw, hd, shade }));
  if (kind === "plant") return [{ x: 0, z: 0, hw: r * 0.45, hd: r * 0.45, shade: 0.42, round: true }];
  if (kind === "stool" || kind === "beanbag" || ((kind === "rug" || kind === "sideTable") && model.round)) return [{ x: 0, z: 0, hw: r * 0.92, hd: r * 0.92, shade, round: true }];
  const under = { x: 0, z: 0, hw, hd, shade };
  if (kind !== "diningChair" && kind !== "coffeeTable" && kind !== "sideTable" && kind !== "diningTable") return [under];
  return [{ ...under, shade: shade * 0.8 }, ...CORNERS.map(([sx, sz]) => ({ x: sx * Math.max(hw - 0.045, 0), z: sz * Math.max(hd - 0.045, 0), hw: 0.012, hd: 0.012, shade: 0.4, round: true, margin: 0.05 }))];
}

const METALS = new Set<number>([PALETTE.metal, PALETTE.metalSoft, PALETTE.handle]);
const WOODS = new Set<number>([PALETTE.oak, PALETTE.oakDark, PALETTE.walnut]);
const FABRICS = new Set<number>([PALETTE.pillowCamel, PALETTE.pillowCream, PALETTE.sage]);

/** What each part is made of, read from the colour it was given: the piece's upholstery and its
 *  wood are its own, the rest comes from the shared palette. */
function tagFinishes(parts: Part[], f: Finish) {
  const fabric = new Set([f.fabric, f.fabricDeep, f.cushion]);
  // White, black and grey are paint, not timber: a lacquer with no grain.
  const painted = f.wood === FURNITURE_TONE_COLORS.white || f.wood === FURNITURE_TONE_COLORS.black || f.wood === FURNITURE_TONE_COLORS.grey;
  const wood = new Set([f.woodDark, f.wood, ...WOOD_SHADES.map((k) => shade(f.wood, k))]);
  const lacquerSide = shade(PALETTE.lacquer, CARCASS);
  for (const part of parts) {
    if (part.finish) continue;
    const c = part.color;
    const finish: FinishKind | undefined = fabric.has(c) || FABRICS.has(c)
      ? "fabric"
      : wood.has(c) && painted
        ? "satin"
        : c === PALETTE.lacquer || c === lacquerSide
        ? "satin"
        : wood.has(c) || WOODS.has(c)
        ? "wood"
        : METALS.has(c)
          ? "metal"
          : undefined;
    if (finish) part.finish = finish;
  }
}

function build(w: number, d: number, model: Exclude<FurnitureModel, { kind: "computer" | "speaker" | "monitor" | "laptop" | "mirror" | "wallShelf" | "radiator" }>, f: Finish, rand: () => number, top: number | undefined, turned: boolean): Part[] {
  switch (model.kind) {
    case "upholstered":
      return model.corner !== null && cornerFits(w, d)
        ? cornerSofa(w, d, model.corner, f)
        : model.arms && model.seats === 1
          ? armchair(w, d, f)
          : sofa(w, d, model.seats, model.arms, f);
    case "diningChair":
      return diningChair(w, d, f);
    case "officeChair":
      return officeChair(w, d, f);
    case "bench":
      return bench(w, d, f);
    case "desk":
      return desk(w, d, model.screenX ?? model.keys?.x ?? null, model.keys?.turned ?? model.turned ?? turned, f, model.bare);
    case "coffeeTable":
      return coffeeTable(w, d, f);
    case "sideTable":
      return sideTable(w, d, model.round, f);
    case "diningTable":
      return diningTable(w, d, f);
    case "cabinet":
      return cabinet(w, d, model.doors, f);
    case "bookshelf":
      return bookshelf(w, d, top ?? 1.8, rand, f);
    case "wardrobe":
      return wardrobe(w, d, top ?? 2.0, f);
    case "nightstand":
      return nightstand(w, d, f);
    case "tvUnit":
      return tvUnit(w, d, f);
    case "bed":
      return bed(w, d, f);
    case "plant":
      return plant(w, d, model.style, rand, f);
    case "rug":
      return rug(w, d, model.round, f);
    case "stool":
      return stool(w, d, f);
    case "beanbag":
      return beanbag(w, d, f);
    case "dresser":
      return dresser(w, d, f);
    case "counter":
      return counter(w, d, false, f);
    case "island":
      return counter(w, d, true, f);
    case "fridge":
      return fridge(w, d, f.toned ? f.wood : PALETTE.steel);
    case "box":
      return crate(w, d, f);
  }
}

/** A built piece's sides beside its fronts, and its top beside both: one tone read as a block of clay. */
const CARCASS = 0.84;
const TOP = 1.06;
/** Every shade a model draws its wood in, so each is finished as the wood it is. */
const WOOD_SHADES = [CARCASS, TOP, 0.4, 0.5, 0.55, 0.7, 0.72, 0.9, 0.94];

const SIDES = [-1, 1] as const;
const CORNERS = SIDES.flatMap((sx) => SIDES.map((sz) => [sx, sz] as const));

/** Four tapered legs, their feet `inset` from the corners and splayed out by `splay` on the way down. */
function legs(w: number, d: number, h: number, thick: number, colour: number, splay = 0.03, inset = 0.02): Part[] {
  const x = Math.max(w / 2 - inset - thick, 0);
  const z = Math.max(d / 2 - inset - thick, 0);
  const sx = Math.min(splay, x / 2);
  const sz = Math.min(splay, z / 2);
  // A leaning foot's edge dips under the floor by this much.
  const lift = (thick * Math.hypot(sx, sz)) / h;
  return CORNERS.map(([ax, az]) => bar([ax * x, lift, az * z], [ax * (x - sx), h, az * (z - sz)], thick * 0.62, thick, colour));
}

/** Tilts a cushion lying flat to stand facing −z, leaning back by `lean`. */
function stood(part: Part, lean: number, x: number, y: number, z: number, turn = 0): Part {
  part.geometry.rotateX(lean - Math.PI / 2);
  part.geometry.rotateY(turn);
  part.geometry.translate(x, y, z);
  return part;
}

/** A strap bent in the plan instead of upright: its path runs in x and z, its depth stands up. */
function upright(part: Part, y: number): Part {
  part.geometry.rotateX(Math.PI / 2);
  part.geometry.translate(0, y, 0);
  return part;
}

const ARM_TOP = 0.6;
const SEAT_TOP = 0.43;
const THROW = 0.012;

/** An arm's or a back's rounding: most of its thickness, so it reads as padded, not boxed. */
function softEdge(thickness: number): number {
  return Math.min(thickness * 0.46, 0.08);
}

/** The seats and the cushions behind them along one straight run whose back is at +z. */
function seating(from: number, to: number, seats: number, d: number, backD: number, backTop: number, f: Finish): Part[] {
  const parts: Part[] = [];
  const seatW = (to - from) / seats;
  const seatD = Math.max(d - backD - 0.004, 0.02);
  const lean = 0.13;
  const h = backTop - SEAT_TOP;
  for (let i = 0; i < seats; i++) {
    const x = from + seatW * (i + 0.5);
    parts.push(cushion(seatW - 0.012, 0.14, seatD, x, SEAT_TOP - 0.15, -d / 2 + 0.004 + seatD / 2, f.cushion, 0.045, 0.03));
    if (d >= 0.45) parts.push(stood(cushion(seatW - 0.02, 0.07, h, 0, -0.035, 0, f.cushion, 0.035, 0.04, true), lean, x, SEAT_TOP + h / 2, d / 2 - backD - 0.075 + (h / 2) * Math.sin(lean)));
  }
  return parts;
}

/** Two scatter cushions, one at each end of a run. */
function scatter(from: number, to: number, z: number): Part[] {
  const size = Math.min((to - from) * 0.24, 0.4);
  return SIDES.map((side) =>
    stood(
      cushion(size, 0.034, size, 0, -0.017, 0, side < 0 ? PALETTE.pillowCamel : PALETTE.pillowCream, 0.016, 0.06, true),
      0.34,
      side < 0 ? from + size * 0.62 : to - size * 0.62,
      SEAT_TOP + size * 0.48,
      z,
      side * -0.3,
    ),
  );
}

/** A sofa: a frame on slim legs between full-height arms, a cushion per seat before and behind, two
 *  scatter cushions and, over a wide one's arm, a throw. Without arms, a slipper chair. */
function sofa(w: number, d: number, seats: number, arms: boolean, f: Finish): Part[] {
  const legH = arms ? 0.09 : 0.15;
  const backTop = d < 0.5 ? 0.7 : 0.82;
  const armW = arms ? armWidth(w) : 0;
  const backD = clamp(d * 0.2, 0.05, 0.17);
  const inner = w / 2 - armW;
  // The right arm stops short of the throw's outer fall: coplanar faces z-fought (flicker).
  const covered = arms && seats >= 3 && d >= 0.75;
  const fall = covered ? THROW + 0.006 : 0;
  const armD = d - backD * 0.6;
  const parts: Part[] = [
    ...legs(w, d, legH, 0.018, PALETTE.walnut, 0.02, 0.04),
    block(w - 2 * armW + (arms ? 0.01 : -0.01), SEAT_TOP - 0.14 - legH, d - 0.025 - backD * 0.3, 0, legH, 0.0125 - backD * 0.15, f.fabricDeep, 0.02),
    ...seating(-inner, inner, seats, d, backD, backTop, f),
  ];
  // The back in panels on one frame, a panel behind each seat: a single board was all a sofa showed
  // from behind.
  parts.push(block(w - 0.05 - 2 * fall, backTop - legH - 0.05, backD * 0.6, 0, legH + 0.01, d / 2 - backD / 2, f.fabricDeep, 0.01));
  const panel = (w - 0.014 - 2 * fall) / seats;
  for (let i = 0; i < seats; i++) parts.push(block(panel - 0.004, backTop - legH, backD, panel * (i + 0.5 - seats / 2), legH, d / 2 - backD / 2, f.fabric, Math.min(softEdge(backD), 0.05)));
  if (arms) {
    for (const sx of SIDES) {
      const cut = sx > 0 ? fall : 0;
      parts.push(block(armW - cut, ARM_TOP - legH, armD, sx * (w / 2 - armW / 2) - cut / 2, legH, -d / 2 + armD / 2, f.fabric, softEdge(armW)));
    }
  }
  if (seats >= 2 && d >= 0.6) parts.push(...scatter(-inner, inner, d / 2 - backD - 0.24));
  if (covered) {
    // A throw folded over the right arm: down to the seat inside, further down outside.
    const out = w / 2 - THROW / 2 - 0.003;
    const path = rounded([[inner - THROW, SEAT_TOP - 0.02], [inner - THROW, ARM_TOP + THROW * 0.6], [out, ARM_TOP + THROW * 0.6], [out, 0.27]], 0.055);
    for (const [z, width, colour] of [[0, 0.34, PALETTE.pillowCream], [-0.13, 0.03, PALETTE.pillowCamel], [0.13, 0.03, PALETTE.pillowCamel]] as const) {
      parts.push(strap(path, colour === PALETTE.pillowCream ? THROW : THROW + 0.004, width, z - 0.04, colour, 0.005));
    }
  }
  return parts;
}

/** An L sectional inside the rectangle: a sofa along the back, and on the sitter's `side` (left is −x
 *  for someone sitting facing −z) a chaise running forward to the footprint's front. */
function cornerSofa(w: number, d: number, side: "left" | "right", f: Finish): Part[] {
  const { runD, chaiseW } = cornerRun(w, d);
  const sx = side === "left" ? -1 : 1;
  const seats = clamp(Math.round((w - 2 * armWidth(w)) / 0.62), 1, 5);
  const parts = sofa(w, runD, seats, true, f);
  for (const part of parts) part.geometry.translate(0, 0, d / 2 - runD / 2);
  const chaiseD = d - runD;
  const x = sx * (w / 2 - chaiseW / 2);
  const z = -d / 2 + chaiseD / 2;
  return [
    ...parts,
    block(chaiseW, SEAT_TOP - 0.14 - 0.09, chaiseD, x, 0.09, z, f.fabricDeep, 0.02),
    cushion(chaiseW, 0.14, chaiseD - 0.004, x, SEAT_TOP - 0.15, z, f.cushion, 0.045, 0.03),
    ...SIDES.map((side) => bar([x + side * (chaiseW / 2 - 0.06), 0.002, -d / 2 + 0.06], [x + side * (chaiseW / 2 - 0.08), 0.09, -d / 2 + 0.08], 0.011, 0.018, PALETTE.walnut)),
  ];
}

/** A tub chair: one padded shell wrapped round the seat, higher behind than at the arms, on tall legs. */
function armchair(w: number, d: number, f: Finish): Part[] {
  const legH = 0.17;
  const shell = Math.min(0.11, w * 0.14, d * 0.2);
  const hx = w / 2 - shell / 2;
  const hz = d / 2 - shell / 2;
  const h = ARM_TOP - legH - 0.02;
  const wrap = upright(strap(rounded([[-hx, -hz], [-hx, hz], [hx, hz], [hx, -hz]], Math.min(w, d) * 0.45, 16), shell, h, 0, f.fabric, softEdge(shell)), legH + h / 2);
  const position = wrap.geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const back = clamp(position.getZ(i) / hz + 0.25, 0, 1);
    if (position.getY(i) > legH + h / 2) position.setY(i, position.getY(i) + 0.24 * back * back * (3 - 2 * back));
  }
  const seatW = w - 2 * shell;
  const seatD = d - shell;
  return [
    ...legs(w * 0.86, d * 0.86, legH + 0.02, 0.02, PALETTE.walnut, 0.05, 0),
    wrap,
    block(seatW + 0.02, 0.12, seatD - 0.02, 0, legH, -shell / 2 + 0.01, f.fabricDeep, 0.03),
    cushion(seatW - 0.008, 0.14, seatD - 0.03, 0, SEAT_TOP - 0.15, -shell / 2 - 0.012, f.cushion, 0.05, 0.035),
    ...(d >= 0.45 ? [stood(cushion(seatW * 0.86, 0.06, 0.34, 0, -0.03, 0, f.cushion, 0.03, 0.045, true), 0.2, 0, SEAT_TOP + 0.19, d / 2 - shell - 0.06)] : []),
  ];
}

/** A shallow curve across the back, its ends reaching `bow` toward the sitter. */
const bowed = (w: number, z: number, bow: number): Path => Array.from({ length: 7 }, (_, i) => [((i / 3 - 1) * w) / 2, z - bow * (i / 3 - 1) ** 2] as const);

/** Turned legs whose back pair runs on up as posts, a padded seat, and two bowed rails. */
function diningChair(w: number, d: number, f: Finish): Part[] {
  const seatY = 0.41;
  const t = clamp(Math.min(w, d) * 0.04, 0.01, 0.018);
  const x = w / 2 - t - 0.012;
  const back = d / 2 - t - 0.014;
  const parts: Part[] = [];
  for (const sx of SIDES) {
    parts.push(bar([sx * x, 0.002, -d / 2 + t + 0.01], [sx * (x - 0.02), seatY, -d / 2 + t + 0.03], t * 0.7, t, PALETTE.walnut));
    parts.push(bar([sx * x, 0.002, back], [sx * (x - 0.01), seatY, back - 0.03], t * 0.7, t, PALETTE.walnut));
    parts.push(bar([sx * (x - 0.01), seatY, back - 0.03], [sx * (x - 0.01), 0.86, back - 0.002], t, t * 0.75, PALETTE.walnut));
  }
  parts.push(block(w - 0.015, 0.035, d - 0.03, 0, seatY, -0.012, PALETTE.walnut, 0.015));
  parts.push(cushion(w - 0.045, 0.03, d - 0.075, 0, seatY + 0.033, -0.018, f.fabric, 0.014, 0.022));
  for (const [y, h] of [[0.8, 0.15], [0.62, 0.05]] as const) parts.push(upright(strap(bowed(2 * x - 0.01, d / 2 - 0.012, 0.022), 0.018, h, 0, PALETTE.walnut, 0.008), y));
  return parts;
}

/** A task chair: a star base on casters, a waisted column, a shaped seat and a wrapped back. */
function officeChair(w: number, d: number, f: Finish): Part[] {
  const caster = Math.min(0.028, Math.min(w, d) * 0.1);
  const reach = Math.max(Math.min(w, d) / 2 - caster - 0.004, 0.01);
  const parts: Part[] = [];
  for (let k = 0; k < 5; k++) {
    // One arm to the back and the turn a hair off the axes, as the plan draws it.
    const a = (k / 5) * Math.PI * 2 + Math.PI / 2;
    const [x, z] = [Math.cos(a) * reach, Math.sin(a) * reach];
    parts.push(bar([0, 0.1, 0], [x, 0.062, z], 0.022, 0.013, PALETTE.metalSoft), ball(caster, x, caster, z, PALETTE.metal, 10));
  }
  parts.push(rod(0.028, 0.034, 0.17, 0, 0.08, 0, PALETTE.metal, 14), rod(0.016, 0.016, 0.16, 0, 0.25, 0, PALETTE.metalSoft, 10));
  parts.push(block(Math.min(0.24, w * 0.5), 0.03, Math.min(0.26, d * 0.5), 0, 0.385, 0, PALETTE.metal, 0.012));
  const seatW = w * 0.82;
  parts.push(cushion(seatW, 0.06, d * 0.8, 0, 0.405, -d * 0.07, f.fabric, 0.03, 0.018));
  const h = 0.5;
  const back = upright(strap(bowed(seatW * 0.92, 0, d * 0.13), Math.min(0.04, d * 0.12), h, 0, f.fabric, 0.018), 0);
  back.geometry.rotateX(0.12);
  back.geometry.translate(0, 0.735, d / 2 - 0.07);
  parts.push(back);
  // The spine runs out under the seat and up behind the back.
  const spineZ = d / 2 - 0.032;
  const spine = strap(rounded([[0, 0.4], [spineZ, 0.4], [spineZ, 0.72]], 0.08), 0.016, Math.min(0.055, w * 0.2), 0, PALETTE.metal, 0.006);
  spine.geometry.rotateY(-Math.PI / 2);
  parts.push(spine);
  if (w >= 0.5) {
    for (const sx of SIDES) {
      const x = sx * (w / 2 - 0.035);
      parts.push(bar([sx * seatW * 0.4, 0.41, 0], [x, 0.62, 0], 0.013, 0.013, PALETTE.metal), block(0.06, 0.028, Math.min(0.27, d * 0.5), x, 0.62, -0.02, PALETTE.metal, 0.013));
    }
  }
  return parts;
}

/** A hall bench: a wooden seat with a pad per sitter, on splayed trestles. */
function bench(w: number, d: number, f: Finish): Part[] {
  const parts: Part[] = [block(w, 0.035, d, 0, 0.395, 0, f.wood, 0.012)];
  const pads = Math.max(1, Math.round(w / 0.62));
  for (let i = 0; i < pads; i++) parts.push(cushion(w / pads - 0.02, 0.05, d - 0.03, -w / 2 + (w * (i + 0.5)) / pads, 0.428, 0, f.fabric, 0.022, 0.016));
  const pairs = Math.ceil(w / 1.5) + 1;
  const inset = Math.min(0.16, w / 4);
  const foot = Math.max(d / 2 - 0.025, 0.01);
  for (let i = 0; i < pairs; i++) {
    const x = -w / 2 + inset + ((w - 2 * inset) * i) / (pairs - 1);
    for (const sz of SIDES) parts.push(bar([x, 0.02 * (foot * 0.38) / 0.4 + 0.001, sz * foot], [x, 0.4, sz * foot * 0.62], 0.013, 0.02, PALETTE.walnut));
    parts.push(block(0.03, 0.035, d * 0.62, x, 0.362, 0, PALETTE.walnut, 0.008));
  }
  parts.push(block(w - 2 * inset, 0.022, 0.022, 0, 0.36, 0, PALETTE.walnut, 0.006));
  return parts;
}

/** A U of steel under each end, a drawer hung at one side, and what a desk with a screen has on it. */
function desk(w: number, d: number, screenX: number | null, turned: boolean, f: Finish, bare = false): Part[] {
  const topY = DESK_TOP - 0.03;
  const frameZ = Math.max(d / 2 - 0.05, 0.02);
  const post = Math.min(0.03, frameZ / 2);
  const parts: Part[] = [block(w, 0.03, d, 0, topY, 0, f.wood, 0.01)];
  for (const sx of SIDES) {
    const frame = strap(rounded([[-frameZ, topY], [-frameZ, post / 2], [frameZ, post / 2], [frameZ, topY]], 0.05), post, 0.045, 0, PALETTE.metal, 0.006);
    frame.geometry.rotateY(Math.PI / 2);
    frame.geometry.translate(sx * Math.max(w / 2 - 0.07, 0.03), 0, 0);
    parts.push(frame);
  }
  // The side the sitter is on is the one the screen faces.
  const sitter = screenX === null || turned ? -1 : 1;
  parts.push(block(Math.max(w - 0.16, 0.05), 0.05, 0.018, 0, topY - 0.05, -sitter * (frameZ - 0.03), PALETTE.metal, 0.005));
  if (screenX === null) return parts;
  if (w >= 1.1 && d >= 0.45) parts.push(...deskDrawer(w, d, 0, 1, sitter, topY, f));
  // In the middle: clear of the screen's foot whichever way the desk is turned under it.
  return bare ? parts : [...parts, ...deskTop(w, d, screenX, DESK_TOP, 0)];
}

/** A drawer hung under one `end` of a desk's run, whose middle is at `z`, its face to the `sitter`. */
function deskDrawer(w: number, d: number, z: number, end: number, sitter: number, topY: number, f: Finish): Part[] {
  const dw = 0.42;
  const dx = end * (w / 2 - 0.1 - dw / 2);
  return [
    block(dw, 0.09, d - 0.16, dx, topY - 0.09, z + sitter * 0.01, f.woodDark, 0.006),
    block(dw + 0.01, 0.084, 0.014, dx, topY - 0.09, z + sitter * (d / 2 - 0.055), f.wood, 0.005),
    block(0.12, 0.01, 0.012, dx, topY - 0.05, z + sitter * (d / 2 - 0.043), PALETTE.handle, 0.004),
  ];
}

/** What lies on a desk with a screen, under the screen's middle: a mat, a keyboard and a mouse. */
function deskTop(w: number, d: number, screenX: number, top: number, kz: number): Part[] {
  const parts: Part[] = [];
  const kw = Math.min(0.42, w * 0.45);
  const kd = Math.min(0.13, d * 0.28);
  const kx = clamp(screenX, -w / 2 + kw / 2 + 0.02, w / 2 - kw / 2 - 0.02);
  const mat = Math.min(kw + 0.34, w - 0.04);
  parts.push({ ...block(mat, 0.004, Math.min(0.32, d * 0.5), clamp(kx + 0.06, mat / 2 - w / 2 + 0.01, w / 2 - mat / 2 - 0.01), top, kz, PALETTE.metalSoft, 0), finish: "fabric" });
  parts.push(block(kw, 0.014, kd, kx, top + 0.004, kz, PALETTE.bezel, 0.005));
  for (const k of [-1, 0, 1]) parts.push(block(kw - 0.02, 0.005, kd / 3 - 0.008, kx, top + 0.017, kz + (k * (kd - 0.012)) / 3, PALETTE.metalSoft, 0.002));
  parts.push(cushion(0.056, 0.014, Math.min(0.095, d * 0.2), clamp(kx + kw / 2 + 0.1, -w / 2 + 0.05, w / 2 - 0.05), top + 0.004, kz, PALETTE.bezel, 0.006, 0.014));
  return parts;
}

/** One whose shape, legs or leg colour was picked. Until its models are read, or where they cannot be, the
 *  steel desk of old as deep as its run: over the whole box it was a slab across an L's open corner. */
function shapedDesk(w: number, d: number, screenX: number | null, look: DeskLook, f: Finish, top: number, accents?: typeof Accents, bare = false): Part[] {
  const plan = deskPlan(w, d, look.shape);
  const back = (plan.runD - d) / 2;
  if (!accents) {
    const parts = desk(w, plan.runD, screenX, false, f, bare);
    for (const { geometry } of parts) geometry.scale(1, top / DESK_TOP, 1).translate(0, 0, back);
    return parts;
  }
  const parts = accents.desk(KIT, w, d, look, f.wood, top);
  if (screenX === null || look.screenOnWing) return parts;
  // The drawer goes with the frame, at the end with no wing; a curved front has no straight one to hang it behind.
  const hung = look.legs === "frame" && plan.shape !== "curved" && w >= 1.1 && plan.runD >= 0.45;
  if (hung) parts.push(...deskDrawer(w, plan.runD, back, plan.wing > 0 ? -1 : 1, look.flipped ? -1 : 1, top - 0.03, f));
  if (bare) return parts;
  // Laid from the sitter's side, the mouse at their right hand.
  const laid = deskTop(w, plan.runD, look.flipped ? -screenX : screenX, top, plan.shape === "curved" ? -0.03 : back);
  if (look.flipped) for (const { geometry } of laid) geometry.rotateY(Math.PI);
  return [...parts, ...laid];
}

/** A closed book lying down: two boards and a spine, the pages set in on the three open sides. */
function book(w: number, h: number, d: number, x: number, y: number, z: number, turn: number, colour: number): Part[] {
  const board = h * 0.16;
  const parts = [
    ...[0, h - board].map((up) => block(w, board, d, 0, up, 0, colour, 0)),
    block(0.006, h, d, 0.003 - w / 2, 0, 0, colour, 0),
    block(w - 0.012, h - 2 * board, d - 0.012, 0, board, 0, PALETTE.paper, 0),
  ];
  for (const { geometry } of parts) {
    geometry.rotateY(turn);
    geometry.translate(x, y, z);
  }
  return parts;
}

/** Books and a cup where the plan draws them, on a top with a shelf under it. */
function coffeeTable(w: number, d: number, f: Finish): Part[] {
  const bw = Math.min(0.24, w * 0.3);
  const bd = Math.min(0.17, d * 0.35);
  const bx = w * -0.12;
  const bz = d * -0.02;
  return [
    block(w, 0.04, d, 0, 0.39, 0, f.wood, 0.018),
    block(Math.max(w - 0.16, 0.05), 0.018, Math.max(d - 0.14, 0.04), 0, 0.15, 0, f.woodDark, 0.007),
    ...legs(w, d, 0.395, 0.026, f.leg, 0.04, 0.012),
    ...book(bw, 0.03, bd, bx, 0.43, bz, -0.21, PALETTE.bookRed),
    ...book(bw * 0.8, 0.024, bd * 0.8, bx, 0.46, bz, 0.06, PALETTE.bookBlue),
    turned([[0, 0], [0.03, 0], [0.038, 0.012], [0.04, 0.085], [0.036, 0.085], [0.033, 0.055], [0, 0.055]], clamp(w * 0.2, -w / 2 + 0.06, w / 2 - 0.06), 0.43, clamp(d * -0.08, -d / 2 + 0.06, d / 2 - 0.06), PALETTE.mug, 18),
  ];
}

/** A disc with its edge eased, for a round top or a seat. */
const disc = (r: number, h: number, ease: number): Path => [[0, 0], [r - ease, 0], [r, ease], [r, h - ease], [r - ease, h], [r - 2 * ease, h], [0, h]];

function sideTable(w: number, d: number, round: boolean, f: Finish): Part[] {
  const topY = 0.525;
  if (round) {
    const r = Math.min(w, d) / 2 - 0.003;
    return [
      turned(disc(r, 0.025, 0.006), 0, topY, 0, f.wood, 36),
      turned([[0, 0], [r * 0.62, 0], [r * 0.62, 0.01], [r * 0.4, 0.028], [r * 0.12, 0.07], [r * 0.09, 0.2], [r * 0.09, topY - 0.09], [r * 0.3, topY]], 0, 0, 0, f.leg, 28),
    ];
  }
  return [
    block(w, 0.028, d, 0, topY - 0.003, 0, f.wood, 0.01),
    block(Math.max(w - 0.12, 0.04), 0.016, Math.max(d - 0.12, 0.04), 0, 0.2, 0, f.woodDark, 0.006),
    ...legs(w, d, topY, 0.02, f.leg, 0.03, 0.008),
  ];
}

function diningTable(w: number, d: number, f: Finish): Part[] {
  const parts: Part[] = [
    block(w, 0.035, d, 0, 0.715, 0, f.wood, 0.014),
    block(Math.max(w - 0.22, 0.05), 0.07, Math.max(d - 0.22, 0.04), 0, 0.65, 0, f.woodDark, 0.006),
    ...legs(w, d, 0.72, 0.034, f.leg, 0.05, 0.02),
  ];
  // A bowl in the middle of a table long enough to lay round it.
  if (w >= 1.1 && d >= 0.6) parts.push(turned([[0, 0.004], [0.05, 0], [0.055, 0.012], [0.12, 0.05], [0.14, 0.085], [0.13, 0.085], [0.1, 0.05], [0, 0.026]], 0, 0.75, 0, PALETTE.lacquer, 28));
  return parts;
}

/** What a run of fronts is hung with: a bar beside each pair's meeting edge, or a pull across each. */
type Handle = "bar" | "pull";

const FRONT = 0.018;
const REACH = 0.016;

/** Doors or drawers standing proud of a carcass, a shadow gap round each, their handles at the
 *  footprint's front. The carcass behind them starts at `frontInset`. */
function fronts(x0: number, w: number, d: number, y0: number, h: number, cols: number, rows: number, colour: number, handle: Handle): Part[] {
  const parts: Part[] = [];
  const [cw, ch] = [w / cols, h / rows];
  const face = -d / 2 + REACH;
  for (let i = 0; i < cols; i++) {
    for (let k = 0; k < rows; k++) {
      const x = x0 + cw * (i + 0.5);
      const y = y0 + ch * k;
      parts.push(block(cw - 0.006, ch - 0.006, FRONT, x, y + 0.003, face + FRONT / 2, colour, 0.004));
      // Pairs meet at their handles; an odd last door keeps its handle on its inner edge.
      if (handle === "bar") parts.push(block(0.012, Math.min(0.34, ch * 0.3), REACH + 0.002, x + (i % 2 === 0 ? 1 : -1) * Math.max(cw / 2 - 0.04, 0), y + ch * (ch > 1 ? 0.42 : 0.55), -d / 2 + REACH / 2 + 0.001, PALETTE.handle, 0.005));
      else parts.push(block(Math.min(0.14, cw * 0.4), 0.012, REACH + 0.002, x, y + ch * 0.72, -d / 2 + REACH / 2 + 0.001, PALETTE.handle, 0.005));
    }
  }
  return parts;
}

const frontInset = REACH + FRONT - 0.004;

/** The closed box behind a run of fronts. */
function carcass(w: number, d: number, y: number, h: number, colour: number): Part {
  const depth = Math.max(d - frontInset, 0.02);
  return block(w, h, depth, 0, y, d / 2 - depth / 2, colour, 0.006);
}

/** An open box facing −z: two sides, a floor, a head and a back. */
function shell(x: number, w: number, d: number, y: number, h: number, t: number, colour: number, inside: number): Part[] {
  return [
    ...SIDES.map((side) => block(t, h, d, x + side * (w / 2 - t / 2), y, 0, colour, 0.004)),
    ...[y, y + h - t].map((at) => block(w - 0.004, t, d - 0.002, x, at, 0.001, colour, 0.004)),
    block(w - t, h - t, 0.014, x, y + t / 2, d / 2 - 0.009, inside, 0),
    // Its shaded inside showed through the back as a dark patch.
    block(w - 0.004, h - 0.004, 0.003, x, y + 0.002, d / 2 - 0.0016, colour, 0),
  ];
}

/** A sideboard: painted doors under a wooden top, on tapered legs. */
function cabinet(w: number, d: number, doors: number, f: Finish): Part[] {
  const paint = f.toned ? f.wood : PALETTE.lacquer;
  return [
    ...legs(w, d, 0.15, 0.024, f.leg, 0.03, 0.03),
    carcass(w - 0.012, d - 0.006, 0.14, 0.645, shade(paint, CARCASS)),
    block(w, 0.022, d, 0, 0.783, 0, f.toned ? shade(f.wood, TOP) : f.wood, 0.008),
    ...fronts(-w / 2 + 0.01, w - 0.02, d, 0.15, 0.625, doors, 1, paint, "bar"),
  ];
}

/** One drawer over an open shelf with a book left on it. */
function nightstand(w: number, d: number, f: Finish): Part[] {
  const y = 0.13;
  const split = 0.36;
  const inset = Math.min(frontInset, d / 4);
  const box = shell(0, w - 0.008, Math.max(d - inset, 0.02), y, 0.41, 0.018, shade(f.wood, CARCASS), shade(f.wood, 0.5));
  for (const part of box) part.geometry.translate(0, 0, inset / 2);
  return [
    ...legs(w, d, y + 0.005, 0.018, f.leg, 0.02, 0.02),
    ...box,
    carcass(w - 0.03, d - 0.02, split, 0.17, shade(f.wood, CARCASS)),
    block(w, 0.02, d, 0, 0.53, 0, shade(f.wood, TOP), 0.007),
    ...fronts(-w / 2 + 0.012, w - 0.024, d, split, 0.165, 1, 1, f.wood, "pull"),
    ...book(Math.min(0.2, w * 0.5), 0.03, Math.min(0.15, d * 0.4), 0, y + 0.018, -d * 0.12, 0.2, PALETTE.bookBlue),
  ];
}

const BOOK_COLOURS = [0xb4513e, 0x3f679a, 0xd8c9a8, 0x5d7d52, 0xc49a3c, 0x7b4f6e, 0x2f3b4d];

/** Open shelving: runs of books, some lying in a pile, and the odd vase, drawn from the piece's seed. */
function bookshelf(w: number, d: number, height: number, rand: () => number, f: Finish): Part[] {
  const t = SHELF_WALL;
  const { height: h, spaces: shelves, gap, foot } = shelfPlan(height);
  const inside = shade(f.wood, 0.55);
  const parts: Part[] = [block(w - 0.03, 0.05, d - 0.03, 0, 0, 0.01, f.woodDark, 0.004), ...shell(0, w, d, foot, h - foot, t, f.wood, inside)];
  const end = w / 2 - t - 0.012;
  const front = -d / 2 + Math.min(0.03, d * 0.12);
  const deep = Math.max(d - 0.06, 0.03);
  const pick = () => BOOK_COLOURS[Math.floor(rand() * BOOK_COLOURS.length)]!;
  for (let s = 0; s < shelves; s++) {
    const y = foot + s * gap;
    if (s > 0) parts.push(block(w - 2 * t + 0.004, SHELF_BOARD, d - 0.016, 0, y, 0, f.wood, 0.004));
    const on = y + (s > 0 ? SHELF_BOARD : t);
    let x = -end;
    while (x < end - 0.03) {
      const chance = rand();
      if (chance < 0.05) {
        x += 0.05 + rand() * 0.09;
      } else if (chance < 0.1 && x + 0.2 < end && deep > 0.12) {
        let top = on;
        for (let k = 0; k < 3; k++) {
          const thick = 0.022 + rand() * 0.014;
          parts.push(...book(0.19 - k * 0.012, thick, Math.min(deep, 0.15), x + 0.1, top, front + Math.min(deep, 0.15) / 2, (rand() - 0.5) * 0.12, pick()));
          top += thick;
        }
        x += 0.215;
      } else if (chance < 0.125 && x + 0.13 < end && deep > 0.13) {
        const v = Math.min((gap - 0.05) / 0.25, 1);
        parts.push(turned([[0, 0], [0.03, 0], [0.052, 0.05], [0.05, 0.11], [0.02, 0.17], [0.024, 0.2], [0.018, 0.2], [0, 0.16]].map(([r, up]) => [r! * v, up! * v] as const), x + 0.07, on, front + 0.075, rand() < 0.5 ? PALETTE.mug : FURNITURE_TONE_COLORS.sage, 16));
        x += 0.14;
      } else {
        // A set of a few volumes in one binding, then the next: single books in seven colours read as confetti.
        const colour = pick();
        const tall = Math.min(gap - 0.045, 0.19 + rand() * 0.09);
        const bookD = Math.min(deep, 0.15 + rand() * 0.05);
        for (let k = 1 + Math.floor(rand() * 5); k > 0; k--) {
          const bookW = 0.02 + rand() * 0.02;
          if (x + bookW > end) break;
          parts.push(block(bookW, tall - rand() * 0.012, bookD, x + bookW / 2, on, front + bookD / 2, shade(colour, 0.9 + rand() * 0.2), 0));
          x += bookW + 0.0015;
        }
        if (x + 0.042 > end) break;
      }
    }
  }
  return parts;
}

/**
 * A run of wardrobes: a carcass in the tone, a cornice over it, a plinth set back under it, and a
 * framed door every half metre or so with a long bar handle where each pair meets. One flat box
 * with seams drawn on read as a crate.
 */
function wardrobe(w: number, d: number, height: number, f: Finish): Part[] {
  const plinth = 0.08;
  const h = clamp(height, 1.2, 2.8);
  const doors = wardrobeDoors(w);
  const doorH = h - 0.035 - plinth;
  const parts: Part[] = [
    block(Math.max(w - 0.05, 0.05), plinth + 0.01, Math.max(d - 0.09, 0.03), 0, 0, 0.02, PALETTE.floorGap, 0),
    carcass(w - 0.004, d, plinth, h - plinth - 0.03, shade(f.wood, 0.72)),
    block(w, 0.035, d - 0.006, 0, h - 0.035, 0.003, shade(f.wood, 0.94), 0.008),
    ...fronts(-w / 2, w, d, plinth, doorH, doors, 1, shade(f.wood, 0.9), "bar"),
  ];
  // The frame round each door's panel, a few millimetres proud of it.
  const cw = w / doors;
  const face = -d / 2 + REACH - 0.003;
  const rail = Math.min(0.055, cw * 0.18);
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + cw * (i + 0.5);
    for (const side of SIDES) parts.push(block(rail, doorH - 0.02, 0.01, x + side * (cw / 2 - rail / 2 - 0.006), plinth + 0.01, face, f.wood, 0));
    for (const y of [plinth + 0.01, plinth + doorH - rail - 0.01]) parts.push(block(cw - 2 * rail - 0.01, rail, 0.01, x, y, face, f.wood, 0));
  }
  return parts;
}

/** A low media bench: ribbed doors either side of an open bay with the players in it. */
function tvUnit(w: number, d: number, f: Finish): Part[] {
  const y = 0.1;
  const h = 0.34;
  const side = shade(f.wood, CARCASS);
  const bay = tvUnitBay(w);
  const parts: Part[] = [
    ...legs(w, d, y + 0.005, 0.02, PALETTE.metal, 0.015, 0.05),
    block(w, 0.022, d, 0, 0.438, 0, shade(f.wood, TOP), 0.008),
  ];
  const wing = (w - bay) / 2;
  const depth = Math.max(d - 0.02, 0.02);
  for (const sx of bay ? SIDES : [0]) {
    const width = bay ? wing : w;
    const x = sx * (w / 2 - width / 2);
    parts.push(block(width - 0.008, h, depth, x, y, 0.008, side, 0.006));
    const ribs = Math.max(2, Math.round(width / 0.034));
    for (let i = 0; i < ribs; i++) parts.push(block((width / ribs) * 0.62, h - 0.024, 0.014, x - width / 2 + (width * (i + 0.5)) / ribs, y + 0.012, -d / 2 + 0.007, f.wood, 0));
  }
  if (bay) {
    parts.push(...shell(0, bay + 0.01, depth - 0.004, y, h, 0.018, side, shade(f.wood, 0.4)));
    parts.push(block(bay * 0.62, 0.055, d * 0.55, -bay * 0.1, y + 0.018, -d * 0.05, PALETTE.metal, 0.008));
    parts.push(block(bay * 0.34, 0.035, d * 0.42, bay * 0.05, y + 0.2, -d * 0.05, PALETTE.metalSoft, 0.006), block(bay, 0.016, depth - 0.03, 0, y + 0.182, 0.008, side, 0));
  }
  return parts;
}

/** Covers fall over both long sides: a strap from one side rail up, over the sleeper's fill and down. */
function cover(w: number, top: number, drop: number, depth: number, z: number, thick: number, colour: number): Part {
  const x = w / 2 - thick / 2;
  const over = Array.from({ length: 7 }, (_, i) => (i / 3 - 1) * (x - 0.08)).map((at) => [at, top + 0.035 * (1 - (at / x) ** 2)] as const);
  return { ...strap([...rounded([[-x, drop], [-x, top], over[0]!], 0.07), ...over.slice(1, -1), ...rounded([over[6]!, [x, top], [x, drop]], 0.07)], thick, depth, z, colour, thick * 0.48), finish: "fabric" };
}

/** A bed with its head at +z: a channelled headboard, a low frame, covers that fall over the sides,
 *  a throw across the foot and two rows of pillows. */
function bed(w: number, d: number, f: Finish): Part[] {
  const headD = Math.min(0.1, d * 0.07);
  const mattressD = Math.max(d - headD - 0.03, 0.08);
  const mattressZ = -d / 2 + 0.02 + mattressD / 2;
  const top = 0.52;
  const parts: Part[] = [
    ...legs(w, d, 0.12, 0.026, PALETTE.walnut, 0.02, 0.05),
    block(w - 0.01, 0.16, d - headD / 2, 0, 0.11, -headD / 4, PALETTE.walnut, 0.018),
    { ...block(w - 0.075, top - 0.27, mattressD, 0, 0.26, mattressZ, PALETTE.paper, 0.055), finish: "fabric" },
    block(w - 0.02, 0.3, headD * 0.5, 0, 0.05, d / 2 - headD * 0.5, f.fabricDeep, 0.01),
  ];
  const channels = Math.max(2, Math.round(w / 0.2));
  for (let i = 0; i < channels; i++) {
    parts.push(block(w / channels - 0.002, 0.69, headD, -w / 2 + (w * (i + 0.5)) / channels, 0.3, d / 2 - headD / 2, f.fabric, headD * 0.42));
  }
  const duvetD = mattressD * 0.66;
  const foot = -d / 2 + 0.012;
  parts.push(cover(w - 0.026, top + 0.016, 0.3, duvetD, foot + duvetD / 2, 0.034, f.fabric));
  // The sheet turned back over its edge.
  const fold = Math.min(0.2, duvetD * 0.25);
  parts.push(cover(w - 0.012, top + 0.032, 0.32, fold, foot + duvetD - fold / 2 + 0.01, 0.026, PALETTE.paper));
  const throwD = Math.min(0.42, duvetD * 0.4);
  parts.push(cover(w - 0.001, top + 0.05, 0.25, throwD, foot + throwD * 0.62, 0.012, PALETTE.pillowCamel));
  const sleepers = w >= 1.2 ? 2 : 1;
  const pillowW = Math.max(Math.min(0.62, (w - 0.14) / sleepers - 0.04), 0.05);
  const pillowD = Math.min(0.4, mattressD * 0.22);
  const plump = Math.min(0.065, pillowD * 0.17);
  const headZ = d / 2 - headD;
  for (let i = 0; i < sleepers; i++) {
    const x = sleepers === 1 ? 0 : (i === 0 ? -1 : 1) * (w / 4 - 0.015);
    // One propped on the headboard, one leaning on that.
    for (const [k, colour] of [PALETTE.paper, PALETTE.pillowCream].entries()) {
      const pillow = stood(cushion(pillowW - k * 0.05, plump * 0.6, pillowD, 0, plump * -0.3, 0, colour, 0.018, plump, true), 0.5 + k * 0.35, x, top + pillowD * (0.42 - k * 0.09), headZ - pillowD * (0.3 + k * 0.33));
      parts.push({ ...pillow, finish: "fabric" });
    }
  }
  if (w >= 0.8 && mattressD > 0.8) {
    parts.push(stood(cushion(Math.min(0.5, w * 0.34), 0.03, 0.26, 0, -0.015, 0, PALETTE.sage, 0.014, 0.055, true), 0.75, 0, top + 0.14, headZ - pillowD * 1.02));
  }
  return parts;
}

/** Squeezes `parts` across x and z, about the origin, until they lie within ±`hx` and ±`hz`. */
function fitAcross(parts: readonly Part[], hx: number, hz: number) {
  let reachX = 0;
  let reachZ = 0;
  for (const part of parts) {
    part.geometry.computeBoundingBox();
    const box = part.geometry.boundingBox;
    if (!box) continue;
    reachX = Math.max(reachX, -box.min.x, box.max.x);
    reachZ = Math.max(reachZ, -box.min.z, box.max.z);
  }
  const sx = reachX > hx ? hx / reachX : 1;
  const sz = reachZ > hz ? hz / reachZ : 1;
  if (sx === 1 && sz === 1) return;
  for (const part of parts) part.geometry.scale(sx, 1, sz);
}

const GREENS = [0x3f7a4a, 0x2f5e39, 0x5a9a5f] as const;
const GOLDEN = 2.39996;

/** A pot with soil and foliage in one of three habits: clipped topiary balls, a broad-leaved bush, or
 *  a palm's arching fronds. */
function plant(w: number, d: number, style: "topiary" | "leafy" | "palm", rand: () => number, f: Finish): Part[] {
  // A plant does not grow with its footprint past a real one's size; a big footprint is room
  // around it.
  const r = Math.min(w, d) / 2;
  const potR = Math.min(r * 0.62, 0.21);
  const potH = clamp(potR * 1.5, 0.1, 0.32);
  const pot: Part[] = [
    turned([[0, 0], [potR * 0.7, 0], [potR * 0.74, 0.01], [potR * 0.93, potH * 0.82], [potR, potH * 0.84], [potR, potH], [potR * 0.88, potH], [potR * 0.86, potH * 0.88]], 0, 0, 0, f.fabric, 28),
    { ...turned([[potR * 0.87, potH * 0.88], [0, potH * 0.92]], 0, 0, 0, PALETTE.floorGap, 16), finish: "matte" },
  ];
  const leaves: Part[] = [];
  const green = () => GREENS[Math.floor(rand() * 3)]!;
  if (style === "topiary") {
    leaves.push(bar([0, potH * 0.8, 0], [0, potH + 0.3, 0], 0.016, 0.012, PALETTE.walnut));
    let y = potH + 0.12;
    for (const share of [1, 0.78, 0.55]) {
      const radius = Math.min(r * 0.86, 0.24) * share;
      y += radius * 0.96;
      leaves.push({ ...ball(radius * 0.86, 0, y, 0, GREENS[1], 14), finish: "leaf" });
      // Clipped short all over: long leaves standing straight out read as a cactus.
      const count = Math.round(60 + radius * 420);
      for (let i = 0; i < count; i++) {
        const up = 1 - (2 * (i + 0.5)) / count;
        const across = Math.sqrt(1 - up * up);
        const yaw = i * GOLDEN;
        const at = radius * (0.84 + rand() * 0.08);
        leaves.push(leaf(0.05 + radius * 0.18, 0.7, [Math.cos(yaw) * across * at, y + up * at, Math.sin(yaw) * across * at], yaw + (rand() - 0.5) * 2, Math.asin(up) + 1.05 + rand() * 0.3, -0.5, green()));
      }
      y += radius * 0.8;
    }
  } else if (style === "leafy") {
    const reach = clamp(r - 0.02, 0.08, 0.38);
    for (let i = 0; i < 19; i++) {
      // Lower ones reach out, the last stand up in the middle.
      const t = i / 18;
      const yaw = i * GOLDEN;
      const out = reach * (0.5 - 0.38 * t);
      const tip = [Math.cos(yaw) * out, potH + 0.16 + 0.36 * t + rand() * 0.05, Math.sin(yaw) * out] as const;
      leaves.push(bar([Math.cos(yaw) * 0.02, potH * 0.85, Math.sin(yaw) * 0.02], tip, 0.006, 0.004, GREENS[2], 5));
      leaves.push(leaf(clamp(reach * 0.85, 0.06, 0.26), 0.66, tip, yaw, 0.75 + t * 0.35, 1.3, green()));
    }
  } else {
    const trunk = 0.72;
    for (let i = 0; i < 5; i++) leaves.push(turned([[0.044, 0], [0.034, trunk / 5]], 0, potH * 0.85 + (i * trunk) / 5, 0, i % 2 ? PALETTE.oakDark : PALETTE.walnut, 10));
    const length = clamp(r * 2.2, 0.12, 0.78);
    for (let i = 0; i < 16; i++) {
      const t = i / 15;
      leaves.push(leaf(length * (1 - 0.25 * t), 0.44, [0, potH * 0.85 + trunk - 0.02, 0], i * GOLDEN, 0.75 + t * 0.7, 2.1 - 0.7 * t, GREENS[i % 2 ? 0 : 2], 12));
    }
  }
  // Leaves reach where they like, and are then drawn back inside the footprint.
  fitAcross(leaves, w / 2 - 0.0015, d / 2 - 0.0015);
  return [...pot, ...leaves];
}

/** A bordered field with a woven pattern: rings on a round rug; on a long one a second border line,
 *  a centre medallion where it is wide enough and fringe at its short ends. Each layer lies a
 *  millimetre over the last, so none z-fights. */
function rug(w: number, d: number, round: boolean, f: Finish): Part[] {
  const line = new Color(f.fabric).lerp(new Color(PALETTE.paper), 0.55).getHex();
  const field = f.cushion;
  const woven = (parts: Part[]) => parts.map((part): Part => ({ ...part, finish: "fabric" }));
  if (round) {
    const r = Math.min(w, d) / 2;
    const rings = r > 0.3 ? [1, 0.93, 0.88, 0.62, 0.58, 0.34, 0.3] : [1, 0.86];
    return woven(rings.map((share, i) => rod(r * share, r * share, 0.01 + i * 0.001, 0, 0, 0, i % 4 === 0 ? f.fabricDeep : i % 2 ? line : field, 48)));
  }
  const border = Math.min(0.09, Math.min(w, d) * 0.08);
  const fringe = Math.min(0.045, Math.max(w, d) * 0.02);
  const long = w >= d;
  const bw = long ? w - 2 * fringe : w;
  const bd = long ? d : d - 2 * fringe;
  const parts: Part[] = [];
  const layer = (inset: number, colour: number) => parts.push(block(bw - 2 * inset, 0.01 + parts.length * 0.001, bd - 2 * inset, 0, 0, 0, colour, 0));
  layer(0, f.fabricDeep);
  if (Math.min(bw, bd) > 0.3) {
    layer(border * 0.8, line);
    layer(border * 0.95, field);
    layer(border * 2, line);
    layer(border * 2.12, f.fabric);
  }
  const m = (Math.min(bw, bd) - 4.24 * border) * 0.5;
  if (m > 0.15) {
    for (const [share, colour] of [[1, line], [0.93, f.fabricDeep], [0.55, line], [0.48, field]] as const) {
      const medallion = block(m * share, 0.01 + parts.length * 0.001, m * share, 0, 0, 0, colour, 0);
      medallion.geometry.rotateY(Math.PI / 4);
      medallion.geometry.scale(long ? Math.min(1.6, bw / bd) : 1, 1, long ? 1 : Math.min(1.6, bd / bw));
      parts.push(medallion);
    }
  }
  // Fringe: short threads off both ends of the long side's run.
  const ends = long ? bd : bw;
  const threads = Math.max(2, Math.floor(ends / 0.035));
  for (const side of SIDES) {
    for (let i = 0; i < threads; i++) {
      const at = -ends / 2 + (ends * (i + 0.5)) / threads;
      const reach = side * ((long ? bw : bd) / 2 + fringe / 2);
      parts.push(long ? block(fringe, 0.005, 0.014, reach, 0, at, PALETTE.pillowCream, 0) : block(0.014, 0.005, fringe, at, 0, reach, PALETTE.pillowCream, 0));
    }
  }
  return woven(parts);
}

/** A bar stool: a domed pad on four splayed legs held by a foot ring. */
function stool(w: number, d: number, f: Finish): Part[] {
  const r = Math.min(w, d) / 2 - 0.004;
  const foot = r * 0.94;
  const top = r * 0.6;
  const parts: Part[] = [
    turned([[0, 0], [r * 0.9, 0], [r, 0.016], [r * 0.98, 0.034], [r * 0.8, 0.052], [0, 0.06]], 0, 0.69, 0, f.fabric, 32),
    turned(disc(r * 0.92, 0.018, 0.005), 0, 0.674, 0, PALETTE.walnut, 28),
  ];
  for (const [sx, sz] of CORNERS) parts.push(bar([(sx * foot) / Math.SQRT2, 0.004, (sz * foot) / Math.SQRT2], [(sx * top) / Math.SQRT2, 0.676, (sz * top) / Math.SQRT2], 0.01, 0.013, PALETTE.metal));
  const at = foot + (top - foot) * 0.36;
  parts.push(ring(at - 0.008, at + 0.004, 0.012, 0, 0.24, 0, PALETTE.metalSoft, 32));
  return parts;
}

/** A beanbag: a slumped pear of cloth in six gores, its peak behind and a hollow where one sits. */
function beanbag(w: number, d: number, f: Finish): Part[] {
  const body = ball(1, 0, 0, 0, f.fabric, 48);
  const position = body.geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const [x, y, z] = [position.getX(i), position.getY(i), position.getZ(i)];
    const t = (y + 1) / 2;
    const gore = 1 - 0.05 * Math.abs(Math.cos(Math.atan2(z, x) * 3)) ** 16;
    // Heavy at the foot, narrowing to the peak that leans over the back.
    const wide = gore * (1 - 0.42 * t * t);
    const hollow = Math.exp(-((x / 0.5) ** 2) - ((z + 0.52) / 0.42) ** 2) * t;
    position.setXYZ(i, (x * wide * w) / 2, 0.64 * t ** 0.9 * (1 - 0.4 * hollow), ((z * wide * 0.88 + 0.3 * t * t - 0.02) * d) / 2);
  }
  body.geometry.computeVertexNormals();
  // Filled out to its footprint, which a pear's waist would leave short.
  body.geometry.computeBoundingBox();
  const { min, max } = body.geometry.boundingBox!;
  body.geometry.translate(-(min.x + max.x) / 2, 0, -(min.z + max.z) / 2);
  body.geometry.scale(w / (max.x - min.x), 1, d / (max.z - min.z));
  return [body, ball(0.02, 0, 0.59, d * 0.15, f.fabricDeep, 8)];
}

/** A chest of drawers: three rows of fronts, a pull on each, on short legs. */
function dresser(w: number, d: number, f: Finish): Part[] {
  return [
    ...legs(w, d, 0.13, 0.022, f.leg, 0.025, 0.03),
    carcass(w - 0.012, d - 0.006, 0.12, 0.78, shade(f.wood, CARCASS)),
    block(w, 0.024, d, 0, 0.896, 0, shade(f.wood, TOP), 0.008),
    ...fronts(-w / 2 + 0.01, w - 0.02, d, 0.13, 0.755, w > 0.7 ? 2 : 1, 3, f.wood, "pull"),
  ];
}

/** Base cabinets under a stone worktop with a basin let into it, a tap, and on a long run a hob over an
 *  oven; an island's top runs over its front (−z) far enough to sit at, its doors on the cook's side. */
function counter(w: number, d: number, island: boolean, f: Finish): Part[] {
  const kick = 0.1;
  const topY = 0.88;
  const overhang = island ? Math.min(0.28, d * 0.3) : 0;
  const bodyD = Math.max(d - overhang - 0.012, Math.min(0.2, d * 0.6));
  const bodyZ = d / 2 - bodyD / 2 - (island ? 0.006 : 0);
  const satin = (part: Part): Part => ({ ...part, finish: "satin" });
  const cols = Math.max(1, Math.round(w / 0.6));
  const hob = w >= 1.8 ? Math.min(Math.floor(cols * 0.72), cols - 1) : -1;
  // The island's fronts are turned round below, end for end: the oven goes in from the other one.
  const oven = island && hob >= 0 ? cols - 1 - hob : hob;
  const run: Part[] = [];
  for (let i = 0; i < cols; i++) {
    const cw = (w - 0.02) / cols;
    const x = -w / 2 + 0.01 + cw * i;
    if (i === oven) {
      const y = kick + 0.03;
      run.push(satin(block(cw - 0.008, topY - y - 0.01, FRONT, x + cw / 2, y, -bodyD / 2 + REACH + FRONT / 2, PALETTE.metalSoft, 0.004)));
      run.push(satin(block(cw - 0.07, 0.4, 0.006, x + cw / 2, y + 0.08, -bodyD / 2 + REACH - 0.001, PALETTE.glassBlack, 0)));
      run.push(satin(block(cw - 0.1, 0.014, REACH, x + cw / 2, y + 0.53, -bodyD / 2 + REACH / 2, PALETTE.steel, 0.005)));
    } else {
      // A drawer over a cupboard, the drawers' line running the length of the kitchen.
      run.push(...fronts(x, cw, bodyD, kick + 0.52, topY - kick - 0.53, 1, 1, f.wood, "pull"), ...fronts(x, cw, bodyD, kick, 0.52, 1, 1, f.wood, "pull"));
    }
  }
  run.push(carcass(w - 0.01, bodyD, kick, topY - kick, shade(f.wood, 0.7)), block(w - 0.03, kick + 0.01, bodyD - 0.09, 0, 0, 0.03, PALETTE.floorGap, 0));
  if (island) {
    for (const part of run) part.geometry.rotateY(Math.PI);
    // Panelled where the stools stand.
    const panels = Math.max(2, Math.round(w / 0.3));
    for (let i = 0; i < panels; i++) run.push(block((w - 0.02) / panels - 0.006, topY - kick - 0.004, 0.012, -w / 2 + 0.01 + ((w - 0.02) * (i + 0.5)) / panels, kick, -bodyD / 2 - 0.004, f.wood, 0.003));
  }
  for (const part of run) part.geometry.translate(0, 0, bodyZ);
  const stone = (sw: number, sd: number, x: number, z: number) => satin(block(sw, 0.04, sd, x, topY, z, PALETTE.stone, 0));
  if (w < 1.2 || bodyD < 0.3) return [...run, stone(w, d, 0, 0)];
  // The basin is a real hollow: four pieces of worktop round it, its sides and floor below.
  const sinkX = -w * 0.2;
  const sinkW = Math.min(0.55, w * 0.25);
  const sinkD = Math.min(0.4, bodyD - 0.16);
  const sinkZ = bodyZ - (island ? -1 : 1) * 0.02;
  const [left, right, front, back] = [sinkX - sinkW / 2 + w / 2, w / 2 - sinkX - sinkW / 2, sinkZ - sinkD / 2 + d / 2, d / 2 - sinkZ - sinkD / 2];
  const tapZ = sinkZ + (island ? -1 : 1) * (sinkD / 2 + 0.035);
  const spout = strap(rounded([[0, 0], [0, 0.27], [0.15, 0.27], [0.15, 0.2]], 0.07, 6), 0.02, 0.02, 0, PALETTE.steel, 0.008);
  spout.geometry.rotateY(island ? -Math.PI / 2 : Math.PI / 2);
  spout.geometry.translate(sinkX, topY + 0.04, tapZ);
  const parts = [
    ...run,
    stone(left, d, -w / 2 + left / 2, 0),
    stone(right, d, w / 2 - right / 2, 0),
    stone(sinkW, front, sinkX, -d / 2 + front / 2),
    stone(sinkW, back, sinkX, d / 2 - back / 2),
    satin(block(sinkW, 0.004, sinkD, sinkX, topY + 0.002, sinkZ, PALETTE.metalSoft, 0)),
    satin(rod(0.03, 0.03, 0.004, sinkX, topY + 0.005, sinkZ, PALETTE.handle, 14)),
    satin(ring(0, 0.03, 0.012, sinkX, topY + 0.04, tapZ, PALETTE.steel, 14)),
    satin(spout),
  ];
  for (const side of SIDES) {
    parts.push(satin(block(0.008, 0.045, sinkD, sinkX + side * (sinkW / 2 - 0.004), topY - 0.002, sinkZ, PALETTE.steel, 0)));
    parts.push(satin(block(sinkW, 0.045, 0.008, sinkX, topY - 0.002, sinkZ + side * (sinkD / 2 - 0.004), PALETTE.steel, 0)));
  }
  if (hob >= 0) {
    const hobX = w * 0.22;
    const [hobW, hobD] = [Math.min(0.6, w * 0.25), Math.min(0.5, bodyD - 0.1)];
    parts.push(satin(block(hobW, 0.006, hobD, hobX, topY + 0.04, bodyZ, PALETTE.glassBlack, 0.003)));
    for (const [sx, sz] of CORNERS) {
      const zone = hobD * (sx === sz ? 0.19 : 0.15);
      parts.push(satin(ring(zone - 0.004, zone, 0.0015, hobX + sx * hobW * 0.24, topY + 0.046, bodyZ + sz * hobD * 0.24, PALETTE.metalSoft, 28)));
    }
  }
  return parts;
}

/** A fridge-freezer: two doors proud of a darker body with a gap between and long recessed grips, a
 *  vent at its foot and its works behind. */
function fridge(w: number, d: number, colour: number): Part[] {
  const h = 1.85;
  const split = 0.68;
  const reach = Math.min(0.03, d / 6);
  const door = Math.min(0.055, d / 5);
  const face = -d / 2 + reach;
  const deep = d - reach - door - 0.006;
  const grip = Math.max(w / 2 - 0.05, 0.02);
  const parts = [
    block(w - 0.004, h - 0.05, deep, 0, 0.045, d / 2 - deep / 2 - 0.012, shade(colour, 0.84), 0.012),
    block(w - 0.03, 0.05, deep, 0, 0, d / 2 - deep / 2 - 0.02, PALETTE.metal, 0),
    block(w, split - 0.07, door, 0, 0.06, face + door / 2, colour, 0.014),
    block(w, h - split - 0.01, door, 0, split, face + door / 2, colour, 0.014),
    block(0.02, 0.62, reach, grip, split + 0.06, -d / 2 + reach / 2, PALETTE.metalSoft, 0.008),
    block(0.02, 0.3, reach, grip, split - 0.38, -d / 2 + reach / 2, PALETTE.metalSoft, 0.008),
    block(Math.min(0.1, w * 0.2), 0.045, 0.004, 0, h - 0.42, face - 0.001, PALETTE.glassBlack, 0),
  ];
  for (let i = 0; i < 9; i++) parts.push(block(w * 0.72, 0.012, 0.01, 0, 0.5 + i * 0.11, d / 2 - 0.006, PALETTE.metal, 0));
  return parts.map((part): Part => ({ ...part, finish: "satin" }));
}

/** Anything else: a plain lidded crate, braced across its lid as the plan crosses it. */
function crate(w: number, d: number, f: Finish): Part[] {
  const h = 0.72;
  const rail = Math.min(0.06, w / 5, d / 5);
  const parts: Part[] = [block(w - 0.03, h - 0.02, d - 0.03, 0, 0.01, 0, shade(f.wood, CARCASS), 0.006)];
  for (const [sx, sz] of CORNERS) parts.push(block(rail, h, rail, sx * (w / 2 - rail / 2), 0, sz * (d / 2 - rail / 2), f.wood, 0.006));
  for (const y of [0.01, h - rail - 0.01]) {
    for (const side of SIDES) {
      parts.push(block(w - 2 * rail, rail, 0.02, 0, y, side * (d / 2 - 0.012), f.wood, 0.005));
      parts.push(block(0.02, rail, d - 2 * rail, side * (w / 2 - 0.012), y, 0, f.wood, 0.005));
    }
  }
  parts.push(block(w, 0.022, d, 0, h, 0, shade(f.wood, TOP), 0.007));
  for (const side of SIDES) {
    const brace = block(Math.hypot(w, d) * 0.8, 0.012, rail * 0.8, 0, h + 0.016, 0, f.woodDark, 0.004);
    brace.geometry.rotateY(side * Math.atan2(d, w));
    parts.push(brace);
  }
  return parts;
}
