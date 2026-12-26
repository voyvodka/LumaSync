// The models few rooms have, in a chunk of their own that only a room with one of them fetches
// (`needsAccents`). Nothing is imported here but types; the shapes come in the kit (`accentKit.ts`).
import type { PictureStructure, WindowStructure } from "@/shared/contracts/roomMap";

import type { CurtainRun } from "../../model/curtains";
import type { ScreenHold } from "../../model/screenHold";
import type { StandPole } from "../../model/sharedStand";
import type { AccentKit } from "./accentKit";
import type { Part } from "./parts";

export { desk } from "./deskParts";

const steel = (part: Part): Part => ({ ...part, finish: "metal" });
const wood = (part: Part): Part => ({ ...part, finish: "wood" });
/** A broad plate with no grain: the brushed one drew hatching across it. */
const satin = (part: Part): Part => ({ ...part, finish: "satin" });
/** Bare aluminium in shade, between the palette's gunmetal and its steel. */
const GREY = 0x8b9097;
/** A foot's top. In the palette's steel it was the brightest thing in the room and read as paper. */
const PLATE = 0xa9aeb6;

const RAIL = 0.034;
/** How far a frame runs behind the panel's middle, and the gap it leaves to the wall for the strip's light. */
const RAIL_BACK = 0.036;
const RAIL_CLEAR = 0.012;
const RAIL_FRONT = 0.014;

/**
 * What a picked style draws, about the screen's middle: a plate, a disc or an arm in place of its own
 * stand, or a frame round it, `rail` wide. `rear` is how far behind the panel its case ends (negative),
 * `curve` the radius a wide monitor is bent to. Null for what the room draws anyway.
 */
export function screenStyle(k: AccentKit, hold: ScreenHold, rear: number, curve: number | null): { parts: Part[]; rail?: number } | null {
  const { PALETTE: P, ball, bar, block, turned } = k;
  const { by, support, gap, mount, width, height, toWall } = hold;
  const bottom = mount - height / 2;
  if (hold.style === "frame") {
    const low = gap < 0 ? RAIL : Math.min(RAIL, Math.max(gap - 0.002, 0.004));
    const deep = Math.max(Math.min(RAIL_BACK, toWall - RAIL_CLEAR), 0.004) + RAIL_FRONT;
    const z = RAIL_FRONT - deep / 2;
    return {
      parts: [
        ...[-1, 1].map((side) => wood(block(RAIL, height + RAIL + low, deep, side * (width / 2 + RAIL / 2), bottom - low, z, P.oak, 0.004))),
        wood(block(width, RAIL, deep, 0, bottom + height, z, P.oak, 0.004)),
        wood(block(width, low, deep, 0, bottom - low, z, P.oak, 0.004)),
      ],
      rail: RAIL,
    };
  }
  if (by === "plate") {
    const wide = Math.min(0.46, width * 0.42);
    const back = Math.max(Math.min(0.09, toWall - 0.01), 0.03);
    return {
      parts: [
        // Lit from one end, as brushed metal is.
        satin(k.shaded(block(wide, 0.008, back + 0.14, 0, support, (0.14 - back) / 2, PLATE, 0.003), (x) => 0.86 - (0.28 * x) / wide)),
        steel(block(0.07, gap + height * 0.16, 0.014, 0, support, rear * 0.55, GREY, 0.005)),
      ],
    };
  }
  if (by === "disc") {
    const r = curve === null ? Math.min(0.12, width * 0.2) : 0.14;
    // On the desk whichever way it leans: its middle no nearer the back edge than its own radius.
    const z = Math.max(-0.025, r - 0.134);
    const foot = [0, support + 0.006, -0.03] as const;
    return {
      parts: [
        // Two bright fans across it, as spun metal shows.
        satin(k.shaded(turned([[0, 0], [r - 0.003, 0], [r, 0.002], [r, 0.005], [r - 0.004, 0.009], [0, 0.009]], 0, support, z, PLATE, 48), (x, _y, dz) => 0.84 + 0.16 * Math.cos(2 * Math.atan2(dz - z, x) - 1.2))),
        steel(turned([[0.02, 0], [0.019, 0.004], [0.013, 0.006], [0, 0.006]], 0, support + 0.009, foot[2], GREY, 24)),
        steel(bar(foot, [0, mount - 0.01, rear - 0.014], 0.011, 0.011, GREY, 16)),
        steel(block(0.076, 0.076, 0.022, 0, mount - 0.038, rear - 0.008, P.steel, 0.01)),
      ],
    };
  }
  if (by === "pole" && hold.pole) return { parts: poleAndArm(k, hold, rear, hold.pole) };
  if (by !== "arm") return null;
  const at = k.armPost(hold);
  if (!at) return null;
  const { dx: x, dy: z, turn, clamped } = at;
  const joint = Math.max(support + 0.12, mount - 0.02);
  const head = rear - 0.014;
  // The elbow swings out past the post, as an arm folded behind its screen does, where the wall lets it.
  const elbow = [x * 0.42, joint - 0.02, Math.max(Math.min((z + head) / 2 - 0.045, head - 0.02), 0.02 - toWall)] as const;
  const clamp = [block(0.075, 0.03, 0.058, 0, 0, 0, P.metal, 0.008)];
  if (clamped) {
    // Its jaw under the top, and the spine between, where the wall leaves a gap for it.
    clamp.push(block(0.05, 0.012, 0.05, 0, -0.056, 0, P.metal, 0.004), bar([0, -0.075, 0], [0, -0.05, 0], 0.011, 0.011, P.metalSoft, 12));
    if (toWall + z > 0.045) clamp.push(block(0.05, 0.08, 0.01, 0, -0.054, -0.036, P.metal, 0.003));
  }
  for (const { geometry } of clamp) {
    geometry.rotateY((-turn * Math.PI) / 180);
    geometry.translate(x, support, z);
  }
  return {
    parts: [
      ...clamp,
      bar([x, support + 0.02, z], [x, joint, z], 0.0165, 0.0165, GREY, 16),
      ball(0.0165, x, joint, z, P.steel, 14),
      bar([x, joint - 0.034, z], elbow, 0.0145, 0.0125, GREY, 14),
      ball(0.0175, ...elbow, GREY, 14),
      bar(elbow, [0, mount, head], 0.0125, 0.011, GREY, 14),
      ball(0.016, 0, mount, head, GREY, 12),
      block(0.1, 0.1, 0.014, 0, mount - 0.05, rear - 0.004, P.metal, 0.006),
    ].map(steel),
  };
}

const POLE_R = 0.0175;
/** The least an arm's two links are long, each; longer where the pole is further off. */
const LINK = 0.2;

/** One arm of a pole's two, and the pole with the first of them. The arm is two links that lie level, on a collar
 *  each: the first swings on the pole, the second on its elbow, and the head tilts and turns the panel. */
function poleAndArm(k: AccentKit, { mount, support, toWall }: ScreenHold, rear: number, pole: StandPole): Part[] {
  const { PALETTE: P, bar, block, turned } = k;
  const { dx: x, dy: z, turn, foot, draws, arm } = pole;
  const parts: Part[] = [];
  const post = (r: number, h: number, px: number, py: number, pz: number, color: number) => turned([[0, 0], [r - 0.002, 0], [r, 0.002], [r, h - 0.002], [r - 0.002, h], [0, h]], px, py, pz, color, 28);
  if (draws) {
    const base: Part[] = [];
    if (foot) base.push(block(0.34, 0.012, 0.24, 0, 0, 0.05, P.metal, 0.012), post(0.036, 0.022, 0, 0.012, 0, P.metal));
    else {
      base.push(block(0.09, 0.03, 0.07, 0, 0, 0.006, P.metal, 0.008), block(0.055, 0.012, 0.055, 0, -0.06, 0.004, P.metal, 0.004), bar([0, -0.085, 0.004], [0, -0.05, 0.004], 0.011, 0.011, P.metalSoft, 12));
      if (toWall + z > 0.05) base.push(block(0.055, 0.09, 0.01, 0, -0.06, -0.036, P.metal, 0.003));
    }
    for (const { geometry } of base) {
      geometry.rotateY((-turn * Math.PI) / 180);
      geometry.translate(x, support, z);
    }
    parts.push(...base, post(POLE_R, pole.top, x, support + 0.01, z, PLATE), post(POLE_R + 0.002, 0.012, x, support + pole.top + 0.006, z, P.metal));
  }
  // Two at one height sit on collars over each other.
  const level = Math.max(mount - 0.02 - arm * 0.052, support + 0.05 + (1 - arm) * 0.052);
  const headZ = rear - 0.06;
  const away = Math.hypot(x, z - headZ);
  const long = Math.max(LINK, (away / 2) * 1.06);
  const bow = Math.sqrt(Math.max(long * long - (away / 2) ** 2, 0));
  const [ux, uz] = away > 1e-6 ? [(z - headZ) / away, -x / away] : [1, 0];
  // The elbow swings to the back, where the wall lets it, and never into the panel.
  const elbowAt = (side: number) => [x / 2 + side * ux * bow, (z + headZ) / 2 + side * uz * bow] as const;
  const [ex, ez] = [elbowAt(1), elbowAt(-1)].filter(([, at]) => at < rear - 0.04).sort((a, b) => a[1] - b[1]).find(([, at]) => at > 0.05 - toWall) ?? elbowAt(uz > 0 ? 1 : -1);
  const link = (from: readonly [number, number], to: readonly [number, number], at: number, r: number) => {
    const reach = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const body = block(reach, r * 2.1, r * 1.7, 0, at - r * 1.05, 0, GREY, r * 0.8);
    body.geometry.rotateY(-Math.atan2(to[1] - from[1], to[0] - from[0]));
    body.geometry.translate((from[0] + to[0]) / 2, 0, (from[1] + to[1]) / 2);
    return satin(body);
  };
  parts.push(
    post(0.029, 0.046, x, level - 0.023, z, P.metal),
    post(0.023, 0.05, ex, level - 0.024, ez, P.metal),
    link([x, z], [ex, ez], level, 0.0165),
    link([ex, ez], [0, headZ], level + 0.004, 0.0145),
    post(0.02, Math.abs(mount - level) + 0.044, 0, Math.min(mount, level) - 0.022, headZ, P.metal),
    // The tilt's own pin, across, and the plate on the case.
    bar([-0.03, mount, headZ + 0.018], [0.03, mount, headZ + 0.018], 0.013, 0.013, P.metalSoft, 18),
    block(0.05, 0.05, 0.034, 0, mount - 0.025, headZ + 0.034, P.metal, 0.008),
    block(0.115, 0.115, 0.007, 0, mount - 0.0575, rear - 0.005, P.metal, 0.003),
  );
  return parts.map((part) => (part.finish ? part : steel(part)));
}

/** A monitor the lights do not follow, as the followed one is built and with a dark glass. Its front is at −z, as
 *  a speaker's is. */
export function monitor(k: AccentKit, hold: ScreenHold, curve: number | null): Part[] {
  const { parts, rear, depth } = k.screenBody(hold, curve);
  const { geometry, width, height, midY } = k.screenGlass(hold, depth, curve);
  const [at, uv] = [geometry.getAttribute("position"), geometry.getAttribute("uv")];
  // What the glass's own shader reads: metres over it, and how far up it is.
  const glass = k.shaded({ geometry, color: 0xffffff, finish: "glass" }, (_x, y) => (y - midY) / height + 0.5);
  for (let i = 0; i < uv.count; i++) uv.setXY(i, at.getX(i) + width / 2, at.getY(i) - midY);
  if (hold.tilt) for (const { geometry: each } of [...parts, glass]) each.translate(0, -hold.mount, 0).rotateX((-hold.tilt * Math.PI) / 180).translate(0, hold.mount, 0);
  const all = [...parts, ...(screenStyle(k, hold, rear, curve)?.parts ?? []), ...k.screenStand(hold, rear, curve), glass];
  for (const part of all) part.geometry.rotateY(Math.PI);
  return all;
}

/** Low enough that no wall shows under it from the corner the room opens at. */
/** A window's curtains, along x from its middle and out into the room along z: a rod at `rodY` on two
 *  brackets, and its cloth in folds down to `foot`. */
export function curtains(k: AccentKit, window: WindowStructure, run: CurtainRun, rodY: number, foot: number): Part[] {
  const { PALETTE: P, CURTAIN_FOLD: fold, CURTAIN_OUT: out } = k;
  const { from, to } = run.rod;
  const top = rodY - 0.012;
  const parts: Part[] = [steel(k.bar([from, rodY, out], [to, rodY, out], 0.011, 0.011, P.metal, 12))];
  for (const x of [from, to]) parts.push(steel(k.ball(0.019, x, rodY, out, P.metal, 12)));
  for (const x of [from + 0.02, to - 0.02]) parts.push(steel(k.block(0.012, 0.03, out, x, rodY - 0.015, out / 2, P.metal, 0.003)));
  const picked = window.curtainTone ?? "cream";
  const [tone, dark] = picked === "cream" ? [k.LINEN, 0.76] : [k.TONES[picked], 0.62];
  for (const { from: a, to: b, folds } of run.panels) {
    // No two folds alike: evenly spaced and equally deep, they read as a ribbed board.
    const turns = folds * 2;
    const at = (i: number) => a + ((b - a) * (i + (i % turns ? 0.34 * Math.sin(i * 2.4 + a) : 0))) / turns;
    const path = Array.from({ length: turns + 1 }, (_, i) => [at(i), (i % 2 ? -fold : fold) * (0.8 + 0.2 * Math.sin(i * 1.7 + b))] as const);
    const cloth = k.strap(k.rounded(path, fold * 0.9, 3), 0.006, top - foot, 0, tone, 0.002);
    cloth.geometry.rotateX(-Math.PI / 2);
    // A fold's depth is in shade: the cloth casts none of its own, and lit evenly it read as a board.
    const hung = k.shaded(cloth, (_x, _y, z) => dark + (1 - dark) * Math.min(Math.max((z / fold + 1) / 2, 0), 1));
    hung.geometry.translate(0, (top + foot) / 2, out);
    parts.push({ ...hung, finish: "fabric", castShadow: false });
  }
  return parts;
}

/** Smoked glass, lighter than a black case: as dark as one, the side was a hole beside the lit wood. */
const SMOKED = 0x8a929e;

/** A tower case, its front at −z: a dark face with three fans behind it, and glass on both sides, since the
 *  room is seen from either. */
export function computer(k: AccentKit, w: number, d: number, body: number): Part[] {
  const { PALETTE: P, block, ring, turned } = k;
  const h = 0.46;
  const foot = 0.014;
  const front = -d / 2;
  const parts: Part[] = [
    block(w - 0.006, h - foot, d - 0.012, 0, foot, 0.006, body, 0.008),
    satin(block(w - 0.014, h - foot - 0.014, 0.012, 0, foot + 0.007, front + 0.0095, P.bezel, 0.004)),
    ...[-1, 1].map((side) =>
      // The room's light along its upper edge, gone before the foot.
      satin(k.shaded(block(0.006, (h - foot) * 0.86, d * 0.86, side * (w / 2 - 0.003), foot + (h - foot) * 0.07, 0.006, SMOKED, 0), (_x, y, z) => 0.3 + 0.7 * Math.max(y / h + z / d - 0.2, 0))),
    ),
    satin(block(w * 0.7, 0.003, d * 0.6, 0, h - 0.001, d * 0.06, P.bezel, 0)),
  ];
  for (const side of [-1, 1]) parts.push(block(0.022, foot, d * 0.8, side * (w / 2 - 0.035), 0, 0, P.bezel, 0.003));
  const r = Math.min(w * 0.34, 0.064);
  for (let i = 0; i < 3; i++) {
    const y = foot + (h - foot) * (0.19 + 0.31 * i);
    const rim = ring(r * 0.88, r, 0.004, 0, 0, 0, P.metalSoft, 28);
    const hub = turned([[0, 0.004], [r * 0.2, 0.004], [r * 0.24, 0]], 0, 0, 0, P.metalSoft, 16);
    for (const part of [rim, hub]) {
      part.geometry.rotateX(-Math.PI / 2);
      part.geometry.translate(0, y, front + 0.0045);
      parts.push(steel(part));
    }
  }
  return parts;
}

/** A desk speaker, its front at −z: a baffle with a woofer under a tweeter. */
export function speaker(k: AccentKit, w: number, d: number, body: number): Part[] {
  const { PALETTE: P, block, turned } = k;
  const h = 0.27;
  const front = -d / 2;
  const cone = (y: number, r: number) =>
    ([
      [P.metalSoft, [[0.84 * r, 0], [r, 0], [r, 0.005], [0.84 * r, 0.004]]],
      [P.keyboard, [[0, 0.003], [r * 0.28, 0.005], [r * 0.36, 0.001], [r * 0.84, 0.004]]],
    ] as const).map(([colour, profile]) => {
      const part = turned(profile, 0, 0, 0, colour, 28);
      part.geometry.rotateX(-Math.PI / 2);
      part.geometry.translate(0, y, front + 0.004);
      return part;
    });
  return [
    block(w, h, d - 0.006, 0, 0, 0.003, body, 0.01),
    satin(block(w - 0.014, h - 0.014, 0.005, 0, 0.007, front + 0.0045, P.bezel, 0.002)),
    ...cone(h * 0.36, Math.min(w * 0.37, h * 0.25)),
    ...cone(h * 0.77, Math.min(w * 0.19, h * 0.12)),
  ];
}

/** A laptop open at its hinge, which is at the back: +z. */
export function laptop(k: AccentKit, w: number, d: number, body: number): Part[] {
  const { PALETTE: P, block } = k;
  const lid = [satin(block(w, 0.215, 0.007, 0, 0, 0, body, 0.003)), block(w - 0.014, 0.196, 0.002, 0, 0.012, -0.004, P.bezel, 0)];
  // Open past upright, as it is to who sits before it.
  for (const { geometry } of lid) geometry.rotateX(0.32).translate(0, 0.014, d / 2 - 0.075);
  const deep = d - 0.075;
  return [
    satin(block(w, 0.014, deep, 0, 0.001, -d / 2 + deep / 2, body, 0.005)),
    block(w * 0.86, 0.0015, deep * 0.44, 0, 0.0148, -d / 2 + deep * 0.68, P.keyboard, 0),
    satin(block(w * 0.34, 0.001, deep * 0.27, 0, 0.0148, -d / 2 + deep * 0.22, P.metalSoft, 0)),
    ...lid,
  ];
}

/** A tall mirror in a thin frame, its back at +z. */
export function mirror(k: AccentKit, w: number, d: number, frame: number): Part[] {
  const { block } = k;
  const h = 1.7;
  const rail = 0.026;
  const deep = d * 0.9;
  const z = d / 2 - deep / 2;
  return [
    ...[-1, 1].map((side) => wood(block(rail, h, deep, side * (w / 2 - rail / 2), 0, z, frame, 0.005))),
    ...[0, h - rail].map((y) => wood(block(w - 2 * rail, rail, deep, 0, y, z, frame, 0.005))),
    // Brighter up one side, as the room is seen in one from where it is looked at.
    satin(k.shaded(block(w - 2 * rail, h - 2 * rail, deep * 0.5, 0, rail, z, SILVERED, 0), (x, y) => 0.62 + 0.38 * Math.min(Math.max((y / h) * 0.7 + (x / w + 0.5) * 0.45, 0), 1))),
  ];
}

const SILVERED = 0xc3d2dc;

/** A board on its wall with a few books and a pot on it, its back at +z and its top at 0.026. */
export function wallShelf(k: AccentKit, w: number, d: number, board: number): Part[] {
  const { PALETTE: P, block, turned } = k;
  const books = [P.bookBlue, P.paper, P.bookRed, P.pillowCamel, P.slate];
  const step = Math.min(0.034, (w * 0.4) / books.length);
  return [
    wood(block(w, 0.026, d, 0, 0, 0, board, 0.004)),
    ...[-1, 1].map((side) => steel(block(0.022, 0.05, d * 0.7, side * w * 0.34, -0.05, d * 0.15, P.metal, 0.003))),
    ...books.map((colour, i) => block(step - 0.003, 0.15 + 0.04 * Math.sin(i * 2.1 + 1), Math.min(d * 0.7, 0.15), -w / 2 + 0.05 + step * (i + 0.5), 0.026, d * 0.08, colour, 0.002)),
    turned([[0, 0], [0.032, 0], [0.044, 0.07], [0.039, 0.07], [0, 0.06]], w * 0.3, 0.026, 0, P.mug, 20),
    ...[0, 1, 2, 3, 4].map((i): Part => ({ ...k.ball(0.026, w * 0.3 + 0.026 * Math.cos(i * 1.26), 0.118 + 0.014 * (i % 2), 0.026 * Math.sin(i * 1.26), LEAF, 8), finish: "leaf" })),
  ];
}

const LEAF = 0x5d7d52;

/** A panel radiator on its feet, its back at +z. */
export function radiator(k: AccentKit, w: number, d: number, body: number): Part[] {
  const { PALETTE: P, block } = k;
  const h = 0.6;
  const [foot, wide] = [0.09, w - 0.1];
  const ribs = Math.max(Math.round(wide / 0.045), 3);
  const front = -d / 2;
  return [
    ...[-1, 1].map((side) => block(0.03, foot + 0.02, d * 0.6, side * w * 0.36, 0, 0, P.metalSoft, 0.003)),
    satin(block(wide, h - foot - 0.02, d - 0.014, 0, foot, 0.006, body, 0.006)),
    // One pressed rib after another, which is what says radiator and not cupboard.
    ...Array.from({ length: ribs }, (_, i) => satin(block((wide / ribs) * 0.55, h - foot - 0.07, 0.01, -wide / 2 + (wide / ribs) * (i + 0.5), foot + 0.025, front + 0.006, body, 0.004))),
    satin(k.shaded(block(wide, 0.022, d, 0, h - 0.022, 0, body, 0.004), () => 0.9)),
    // Its valve, at one end.
    k.bar([wide / 2 - 0.02, foot + 0.04, 0], [w / 2 - 0.02, foot + 0.04, 0], 0.012, 0.012, P.metalSoft, 10),
    block(0.034, 0.05, 0.034, w / 2 - 0.017, foot + 0.02, 0, P.paper, 0.008),
  ];
}

/** Whiter than any wall, or the mount was lost on a white one. */
const SHEET = 0xfffcf5;
/** What is painted in each frame: its colour, how far up the sheet it starts and how much of that it fills. */
const ART = [
  [0x3f679a, 0.08, 0.58],
  [0xb8892f, 0.24, 0.52],
  [0xb4513e, 0.36, 0.36],
] as const;

/** Three framed pictures from the wall out along z, their lowest edge at 0: a tall one and two beside it. */
export function picture(k: AccentKit, item: PictureStructure, w: number, h: number): Part[] {
  const { block } = k;
  const gap = Math.min(0.07, w * 0.1, h * 0.12);
  const big = (w - gap) * 0.55;
  const small = w - gap - big;
  const upper = (h - gap) * 0.56;
  const frames = [
    [big / 2 - w / 2, 0, big, h],
    [w / 2 - small / 2, h - upper, small, upper],
    [w / 2 - small / 2, 0, small, h - gap - upper],
  ] as const;
  const tone = item.tone ?? "walnut";
  const finish = tone === "white" || tone === "black" ? satin : wood;
  return frames.flatMap(([x, y, fw, fh], i) => {
    const [colour, up, tall] = ART[i]!;
    const rail = Math.min(0.018, fw * 0.08, fh * 0.08);
    const mount = Math.min(fw, fh) * 0.13;
    const [iw, ih] = [fw - 2 * rail, fh - 2 * rail];
    const [aw, ah] = [iw - 2 * mount, ih - 2 * mount];
    return [
      finish(block(rail, fh, 0.022, x - (fw - rail) / 2, y, 0.012, k.TONES[tone], 0.003)),
      finish(block(rail, fh, 0.022, x + (fw - rail) / 2, y, 0.012, k.TONES[tone], 0.003)),
      finish(block(iw, rail, 0.022, x, y, 0.012, k.TONES[tone], 0.003)),
      finish(block(iw, rail, 0.022, x, y + fh - rail, 0.012, k.TONES[tone], 0.003)),
      // The sheet lies a little back in its frame, which then shades it.
      block(iw, ih, 0.004, x, y + rail, 0.013, SHEET, 0),
      block(aw, ah * tall, 0.002, x, y + rail + mount + ah * up, 0.0158, colour, 0),
    ];
  });
}
