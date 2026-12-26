// A piece drawn from above, the way the 3D room builds it: the same model, the same parts in the
// same places and the same colours, so the two read as one. Unrotated, a seat faces
// the TV wall (the top), and a bed's head and a cabinet's back are at the bottom.
import type { ReactElement } from "react";

import {
  armWidth,
  cornerFits,
  cornerRun,
  FURNITURE_TONE_COLORS,
  type FurnitureColours,
  type FurnitureModel,
  hexCss,
  tvUnitBay,
  wardrobeDoors,
} from "@/features/room-view/model/furnitureModel";
import { deskOutline, deskPlan } from "@/features/room-view/model/deskPlan";
import { monitorHold } from "@/features/room-view/model/screenHold";
import { cx } from "@/shared/lib/cx";

import styles from "./FurnitureGlyph.module.css";
import { ScreenGlyph } from "./ScreenGlyph";

const METAL = 0x2b2d31;
const METAL_SOFT = 0x5c6168;
const DARK = 0x1d1e21;
const BASIN = 0x8d949c;
const CREAM = 0xe4dacb;
const CAMEL = 0xcf9f6c;
const PAPER = 0xefe9de;
const SAGE = 0x7d8b78;
const WALNUT = 0x6b4a33;
const LACQUER = 0xddd5c9;
const MUG = 0xf2eee7;
const BOOK_RED = 0xb4513e;
const BOOK_BLUE = 0x3f679a;
const LEAVES = [0x55744a, 0x67875a, 0x4a6640];
const BOOKS = [0xb4513e, 0x3f679a, 0xd8c9a8, 0x5d7d52, 0xc49a3c, 0x7b4f6e, 0x2f3b4d];
const STONE = 0xd9d6cf;
const STEEL = 0xc4c8cd;
const GLASS_BLACK = 0x18191c;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** `colour` scaled towards black (< 1) or white (> 1). */
function shade(colour: number, factor: number): number {
  const channel = (shift: number) => {
    const c = (colour >> shift) & 0xff;
    const v = factor <= 1 ? c * factor : c + (255 - c) * (factor - 1);
    return clamp(Math.round(v), 0, 255) << shift;
  };
  return channel(16) | channel(8) | channel(0);
}

/** A black piece takes a lighter outline: a darker one was lost on the ground it is drawn on. */
const edgeOf = (fill: number): number | undefined => (fill === FURNITURE_TONE_COLORS.black ? METAL_SOFT : undefined);

interface Shape {
  key: string;
  fill: number;
  /** The outline is the fill a shade darker unless given. */
  line?: number | null;
  /** Seen through what is over it: a faint fill in a broken outline. */
  through?: boolean;
}

/** Collects one glyph's shapes, each outlined a shade darker than its fill unless told otherwise. */
class Pen {
  readonly shapes: ReactElement[] = [];

  private outline(s: Shape): string | undefined {
    return s.line === null ? undefined : hexCss(s.line ?? shade(s.fill, 0.62));
  }

  rect(s: Shape, x: number, y: number, w: number, h: number, r = 0.03) {
    if (w <= 0 || h <= 0) return;
    this.shapes.push(
      <rect key={s.key} x={x} y={y} width={w} height={h} rx={Math.min(r, w / 2, h / 2)} fill={hexCss(s.fill)} stroke={this.outline(s)} {...(s.through ? { fillOpacity: 0.35, strokeDasharray: "4 3" } : {})} />,
    );
  }

  /** A closed outline, in the drawing's own metres. */
  shape(s: Shape, points: ReadonlyArray<readonly [number, number]>) {
    const d = `M${points.map(([x, y]) => `${x.toFixed(4)} ${y.toFixed(4)}`).join("L")}Z`;
    this.shapes.push(<path key={s.key} d={d} fill={hexCss(s.fill)} stroke={this.outline(s)} />);
  }

  ellipse(s: Shape, cx: number, cy: number, rx: number, ry: number, rotate = 0) {
    if (rx <= 0 || ry <= 0) return;
    this.shapes.push(
      <ellipse
        key={s.key}
        cx={cx}
        cy={cy}
        rx={rx}
        ry={ry}
        transform={rotate === 0 ? undefined : `rotate(${rotate} ${cx} ${cy})`}
        fill={hexCss(s.fill)}
        stroke={this.outline(s)}
      />,
    );
  }

  line(key: string, colour: number, x1: number, y1: number, x2: number, y2: number) {
    this.shapes.push(<line key={key} x1={x1} y1={y1} x2={x2} y2={y2} stroke={hexCss(colour)} />);
  }

  group(key: string, transform: string, shapes: (pen: Pen) => void) {
    const inner = new Pen();
    shapes(inner);
    this.shapes.push(
      <g key={key} transform={transform}>
        {inner.shapes}
      </g>,
    );
  }
}

function turnedRect(pen: Pen, shape: Shape, cx: number, cy: number, w: number, h: number, degrees: number, r = 0.03) {
  pen.group(`${shape.key}-g`, `rotate(${degrees} ${cx} ${cy})`, (inner) => inner.rect(shape, cx - w / 2, cy - h / 2, w, h, r));
}

function upholstered(pen: Pen, w: number, d: number, seats: number, arms: boolean, c: FurnitureColours, y0 = 0) {
  const armW = arms ? armWidth(w) : 0;
  const backD = clamp(d * 0.2, 0.05, 0.17);
  pen.rect({ key: "frame", fill: shade(c.fabric, 0.84) }, 0, y0, w, d, 0.05);
  pen.rect({ key: "back", fill: c.fabric }, 0, y0 + d - backD, w, backD, 0.05);
  if (arms) {
    pen.rect({ key: "arm-l", fill: c.fabric }, 0, y0, armW, d - backD * 0.5, 0.05);
    pen.rect({ key: "arm-r", fill: c.fabric }, w - armW, y0, armW, d - backD * 0.5, 0.05);
  }
  const seatW = (w - 2 * armW) / Math.max(seats, 1);
  const seatD = Math.max(d - backD, 0.02);
  const cushion = shade(c.fabric, 1.12);
  for (let i = 0; i < seats; i++) {
    const x = armW + i * seatW + 0.006;
    pen.rect({ key: `seat-${i}`, fill: cushion }, x, y0 + 0.004, seatW - 0.012, seatD, 0.05);
    if (d >= 0.45) pen.rect({ key: `behind-${i}`, fill: cushion }, x + 0.004, y0 + d - backD - 0.13, seatW - 0.02, 0.13, 0.05);
  }
  if (seats >= 2 && d >= 0.6) {
    const size = Math.min((w - 2 * armW) * 0.24, 0.4);
    const y = y0 + d - backD - 0.24;
    turnedRect(pen, { key: "scatter-l", fill: CAMEL }, armW + size * 0.62, y, size * 0.9, 0.15, 17);
    turnedRect(pen, { key: "scatter-r", fill: CREAM }, w - armW - size * 0.62, y, size * 0.9, 0.15, -17);
  }
  if (arms && seats >= 3 && d >= 0.75) pen.rect({ key: "throw", fill: CREAM }, w - armW - 0.012, y0 + d / 2 - 0.21, armW + 0.012, 0.34, 0.01);
}

/** A tub chair: one shell round the back, square at the arms' ends. */
function armchair(pen: Pen, w: number, d: number, c: FurnitureColours) {
  const shell = Math.min(0.11, w * 0.14, d * 0.2);
  pen.rect({ key: "shell", fill: c.fabric }, 0, 0, w, d, Math.min(w, d) * 0.4);
  for (const [key, x] of [["arm-l", 0], ["arm-r", w - shell]] as const) pen.rect({ key, fill: c.fabric, line: null }, x, 0, shell, d * 0.5, 0.03);
  pen.rect({ key: "seat", fill: shade(c.fabric, 1.12) }, shell, 0.005, w - 2 * shell, d - shell * 1.4, Math.min(w, d) * 0.2);
  if (d >= 0.45) pen.rect({ key: "behind", fill: shade(c.fabric, 1.18) }, w * 0.2, d - shell - 0.14, w * 0.6, 0.13, 0.05);
}

/** An L sectional: a run along the back and a chaise forward on the sitter's `side`. */
function cornerSofa(pen: Pen, w: number, d: number, side: "left" | "right", c: FurnitureColours) {
  const { runD, chaiseW } = cornerRun(w, d);
  upholstered(pen, w, runD, clamp(Math.round((w - 2 * armWidth(w)) / 0.62), 1, 5), true, c, d - runD);
  const x = side === "left" ? 0 : w - chaiseW;
  pen.rect({ key: "chaise", fill: shade(c.fabric, 1.12) }, x, 0, chaiseW, d - runD, 0.05);
}

function diningChair(pen: Pen, w: number, d: number, c: FurnitureColours) {
  pen.rect({ key: "frame", fill: WALNUT, line: null }, 0.007, 0.004, w - 0.014, d - 0.03, 0.03);
  pen.rect({ key: "seat", fill: shade(c.fabric, 1.05) }, 0.02, 0.018, w - 0.04, d - 0.08, 0.04);
  pen.rect({ key: "back", fill: WALNUT }, 0.01, d - 0.05, w - 0.02, 0.05, 0.02);
}

function officeChair(pen: Pen, w: number, d: number, c: FurnitureColours) {
  const cx = w / 2;
  const cy = d / 2;
  const reach = Math.max(Math.min(w, d) / 2 - 0.03, 0.02);
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 2;
    pen.line(`leg-${k}`, METAL, cx, cy, cx + Math.cos(a) * reach, cy + Math.sin(a) * reach);
    pen.ellipse({ key: `caster-${k}`, fill: DARK, line: null }, cx + Math.cos(a) * reach, cy + Math.sin(a) * reach, 0.022, 0.022);
  }
  const seatW = w * 0.82;
  pen.rect({ key: "seat", fill: shade(c.fabric, 1.05) }, cx - seatW / 2, d * 0.03, seatW, d * 0.8, 0.06);
  pen.rect({ key: "back", fill: shade(c.fabric, 0.85) }, cx - seatW * 0.46, d * 0.86, seatW * 0.92, Math.min(0.07, d * 0.12), 0.035);
  if (w >= 0.5) {
    for (const [key, x] of [["arm-l", 0.005], ["arm-r", w - 0.065]] as const) pen.rect({ key, fill: METAL }, x, cy - 0.155, 0.06, Math.min(0.27, d * 0.5), 0.02);
  }
}

function bench(pen: Pen, w: number, d: number, c: FurnitureColours) {
  pen.rect({ key: "frame", fill: c.wood }, 0, 0, w, d, 0.02);
  const pads = Math.max(1, Math.round(w / 0.62));
  for (let i = 0; i < pads; i++) pen.rect({ key: `pad-${i}`, fill: c.fabric }, (w * i) / pads + 0.01, 0.015, w / pads - 0.02, d - 0.03, 0.025);
}

function desk(pen: Pen, w: number, depth: number, { screenX: followed, keys, look }: Extract<FurnitureModel, { kind: "desk" }>, c: FurnitureColours) {
  const screenX = followed ?? keys?.x ?? null;
  const plan = deskPlan(w, depth, look?.shape);
  const curved = plan.shape === "curved";
  if (curved || plan.wing !== 0) pen.shape({ key: "top", fill: c.wood }, deskOutline(w, depth, plan).map(([x, y]) => [x + w / 2, y + depth / 2] as const));
  else pen.rect({ key: "top", fill: c.wood }, 0, 0, w, depth, 0.015);
  if (screenX === null || look?.screenOnWing) return;
  // On the run along its back, where the 3D room lays them.
  const d = plan.runD;
  const kw = Math.min(0.44, w * 0.5);
  const kx = clamp(w / 2 + screenX, kw / 2 + 0.02, w - kw / 2 - 0.02);
  const kd = Math.min(0.14, d * 0.3);
  const ky = d / 2 - (curved ? 0.03 : 0);
  // The mouse at the sitter's right, as they have it.
  const hand = look?.flipped ? -1 : 1;
  const mat = Math.min(kw + 0.34, w - 0.04);
  const matD = Math.min(0.32, d * 0.5);
  pen.rect({ key: "mat", fill: 0x5c6168, line: null }, clamp(kx + hand * 0.06 - mat / 2, 0.01, w - mat - 0.01), Math.max(ky - matD / 2, 0.005), mat, matD, 0.01);
  pen.rect({ key: "keyboard", fill: shade(DARK, 1.3) }, kx - kw / 2, ky - kd / 2, kw, kd, 0.01);
  pen.rect({ key: "mouse", fill: shade(DARK, 1.3) }, clamp(kx - 0.03 + hand * (kw / 2 + 0.1), 0.02, w - 0.08), ky - Math.min(0.045, d * 0.1), 0.06, Math.min(0.09, d * 0.2), 0.03);
}

function coffeeTable(pen: Pen, w: number, d: number, c: FurnitureColours) {
  pen.rect({ key: "top", fill: c.wood }, 0, 0, w, d, 0.03);
  const bw = Math.min(0.24, w * 0.3);
  const bd = Math.min(0.17, d * 0.35);
  const bx = w * 0.38;
  const by = d * 0.48;
  pen.group("books", `rotate(12 ${bx} ${by})`, (books) => {
    books.rect({ key: "red", fill: BOOK_RED }, bx - bw / 2, by - bd / 2, bw, bd, 0.006);
    books.rect({ key: "blue", fill: BOOK_BLUE }, bx - bw * 0.4, by - bd * 0.4, bw * 0.8, bd * 0.8, 0.006);
  });
  pen.ellipse({ key: "mug", fill: MUG }, clamp(w * 0.7, 0.06, w - 0.06), clamp(d * 0.42, 0.06, d - 0.06), 0.04, 0.04);
}

function sideTable(pen: Pen, w: number, d: number, round: boolean, c: FurnitureColours) {
  if (round) {
    const r = Math.min(w, d) / 2 - 0.005;
    pen.ellipse({ key: "top", fill: c.wood }, w / 2, d / 2, r, r);
    pen.ellipse({ key: "rim", fill: shade(c.wood, 1.08), line: null }, w / 2, d / 2, r * 0.82, r * 0.82);
    return;
  }
  pen.rect({ key: "top", fill: c.wood }, 0, 0, w, d, 0.015);
}

function diningTable(pen: Pen, w: number, d: number, c: FurnitureColours) {
  pen.rect({ key: "top", fill: c.wood }, 0, 0, w, d, 0.02);
  if (w < 1.1 || d < 0.6) return;
  pen.ellipse({ key: "bowl", fill: LACQUER }, w / 2, d / 2, 0.14, 0.14);
  pen.ellipse({ key: "hollow", fill: shade(LACQUER, 0.88), line: null }, w / 2, d / 2, 0.1, 0.1);
}

/** A top seen from above, with the seams of its doors or drawers along the front edge (the top). */
/** A closed top, a tick at its front for each line between two fronts. */
function cabinetTop(pen: Pen, w: number, d: number, fill: number, fronts: number) {
  seamedTop(pen, w, d, fill, Array.from({ length: Math.max(fronts - 1, 0) }, (_, i) => (w * (i + 1)) / fronts));
}

function seamedTop(pen: Pen, w: number, d: number, fill: number, seams: readonly number[]) {
  pen.rect({ key: "top", fill }, 0, 0, w, d, 0.012);
  const seamD = Math.min(0.06, d * 0.3);
  seams.forEach((x, i) => pen.line(`seam-${i}`, shade(fill, 0.55), x, 0, x, seamD));
}

function bookshelf(pen: Pen, w: number, d: number, c: FurnitureColours) {
  pen.rect({ key: "top", fill: c.wood }, 0, 0, w, d, 0.01);
  // Book tops along the open front, as a fixed rhythm rather than the room's seed.
  const inner = w - 0.06;
  let x = 0.03;
  for (let i = 0; x < 0.03 + inner - 0.02; i++) {
    const bookW = 0.025 + ((i * 7) % 5) * 0.006;
    const bookD = Math.min(d - 0.05, 0.16 + ((i * 3) % 4) * 0.015);
    pen.rect({ key: `book-${i}`, fill: BOOKS[i % BOOKS.length] ?? BOOK_RED, line: null }, x, 0.02, Math.min(bookW, 0.03 + inner - x), bookD, 0.004);
    x += bookW + 0.004;
  }
}

function bed(pen: Pen, w: number, d: number, c: FurnitureColours) {
  const headD = Math.min(0.1, d * 0.07);
  const mattressD = Math.max(d - headD - 0.03, 0.08);
  pen.rect({ key: "frame", fill: WALNUT }, 0, 0, w, d, 0.03);
  pen.rect({ key: "mattress", fill: PAPER }, 0.035, 0.02, w - 0.07, mattressD, 0.05);
  pen.rect({ key: "head", fill: c.fabric }, 0, d - headD, w, headD, 0.03);
  const channels = Math.max(2, Math.round(w / 0.2));
  for (let i = 1; i < channels; i++) pen.line(`channel-${i}`, shade(c.fabric, 0.62), (w * i) / channels, d - headD, (w * i) / channels, d);
  const sleepers = w >= 1.2 ? 2 : 1;
  const pillowW = Math.max(Math.min(0.62, (w - 0.14) / sleepers - 0.04), 0.05);
  const pillowD = Math.min(0.4, mattressD * 0.22);
  const headY = d - headD;
  for (let i = 0; i < sleepers; i++) {
    const x = sleepers === 1 ? w / 2 : w / 2 + (i === 0 ? -1 : 1) * (w / 4 - 0.015);
    pen.rect({ key: `pillow-${i}`, fill: PAPER }, x - pillowW / 2, headY - pillowD * 0.65, pillowW, pillowD * 0.6, 0.05);
    pen.rect({ key: `front-${i}`, fill: CREAM }, x - pillowW / 2 + 0.025, headY - pillowD * 1.05, pillowW - 0.05, pillowD * 0.75, 0.05);
  }
  if (w >= 0.8 && mattressD > 0.8) pen.rect({ key: "lumbar", fill: SAGE }, w / 2 - Math.min(0.25, w * 0.17), headY - pillowD * 1.3, Math.min(0.5, w * 0.34), 0.2, 0.05);
  const duvetD = mattressD * 0.66;
  const fold = Math.min(0.2, duvetD * 0.25);
  const throwD = Math.min(0.42, duvetD * 0.4);
  pen.rect({ key: "duvet", fill: c.fabric }, 0.013, 0.012, w - 0.026, duvetD, 0.05);
  pen.rect({ key: "fold", fill: PAPER }, 0.006, 0.022 + duvetD - fold, w - 0.012, fold, 0.03);
  pen.rect({ key: "throw", fill: CAMEL }, 0, 0.012 + throwD * 0.12, w, throwD, 0.01);
}

function plant(pen: Pen, w: number, d: number, style: "topiary" | "leafy" | "palm", c: FurnitureColours) {
  const cx = w / 2;
  const cy = d / 2;
  const r = Math.min(w, d) / 2;
  const potR = Math.min(r * 0.62, 0.21);
  pen.ellipse({ key: "pot", fill: c.fabric }, cx, cy, potR, potR);
  const [mid, light, deep] = LEAVES as [number, number, number];
  if (style === "topiary") {
    pen.ellipse({ key: "ball", fill: mid }, cx, cy, Math.min(r * 0.82, 0.3), Math.min(r * 0.82, 0.3));
    pen.ellipse({ key: "shine", fill: light, line: null }, cx - r * 0.18, cy - r * 0.18, Math.min(r * 0.4, 0.14), Math.min(r * 0.4, 0.14));
    return;
  }
  // The outer leaves first, a second turn of shorter ones over them.
  const fronds = style === "palm" ? 9 : 7;
  for (const [ring, share] of [[0, 1], [1, 0.68]] as const) {
    for (let i = 0; i < fronds; i++) {
      const a = ((i + ring / 2) / fronds) * 360 + 15;
      const rad = (a * Math.PI) / 180;
      const len = r * 0.98 * share;
      pen.ellipse(
        { key: `leaf-${ring}-${i}`, fill: [mid, deep, light][(i + ring) % 3]! },
        cx + (Math.cos(rad) * len) / 2,
        cy + (Math.sin(rad) * len) / 2,
        len / 2,
        r * (style === "palm" ? 0.13 : 0.24),
        a,
      );
    }
  }
}

function rug(pen: Pen, w: number, d: number, round: boolean, c: FurnitureColours) {
  const deep = shade(c.fabric, 0.84);
  const field = shade(c.fabric, 1.1);
  const line = shade(c.fabric, 1.45);
  if (round) {
    // Round whatever its box, as the room lays it.
    const r = Math.min(w, d) / 2 - 0.004;
    for (const [key, share, fill] of [["rug", 1, deep], ["ring-a", 0.9, field], ["ring-b", 0.6, deep], ["ring-c", 0.32, field]] as const) {
      pen.ellipse({ key, fill, line: key === "rug" ? undefined : line }, w / 2, d / 2, r * share, r * share);
    }
    return;
  }
  const long = w >= d;
  const fringe = Math.min(0.045, Math.max(w, d) * 0.02);
  const [fx, fy] = long ? [fringe, 0] : [0, fringe];
  const border = Math.min(0.09, Math.min(w, d) * 0.08);
  const [bw, bd] = [w - 2 * fx, d - 2 * fy];
  for (const [key, inset, fill] of [["rug", 0, deep], ["border", border * 0.87, field], ["field", border * 2.06, c.fabric]] as const) {
    pen.rect({ key, fill, line: key === "rug" ? undefined : line }, fx + inset, fy + inset, bw - 2 * inset, bd - 2 * inset, 0.01);
  }
  const m = (Math.min(bw, bd) - 4.24 * border) * 0.5;
  if (m > 0.15) {
    const stretch = Math.min(1.6, Math.max(bw / bd, bd / bw));
    const [sx, sy] = long ? [stretch, 1] : [1, stretch];
    pen.group("medallion", `translate(${w / 2} ${d / 2}) scale(${sx} ${sy}) rotate(45)`, (inner) => {
      inner.rect({ key: "outer", fill: deep, line }, -m / 2, -m / 2, m, m, 0);
      inner.rect({ key: "inner", fill: field, line }, -m / 4, -m / 4, m / 2, m / 2, 0);
    });
  }
  const threads = Math.max(4, Math.round((long ? d : w) / 0.05));
  for (let i = 0; i <= threads; i++) {
    const at = ((long ? d : w) * i) / threads;
    if (long) {
      pen.line(`fringe-l-${i}`, CREAM, 0, at, fringe, at);
      pen.line(`fringe-r-${i}`, CREAM, w - fringe, at, w, at);
    } else {
      pen.line(`fringe-l-${i}`, CREAM, at, 0, at, fringe);
      pen.line(`fringe-r-${i}`, CREAM, at, d - fringe, at, d);
    }
  }
}

function draw(pen: Pen, model: FurnitureModel, w: number, d: number, c: FurnitureColours) {
  switch (model.kind) {
    case "upholstered":
      return model.corner && cornerFits(w, d)
        ? cornerSofa(pen, w, d, model.corner, c)
        : model.arms && model.seats === 1
          ? armchair(pen, w, d, c)
          : upholstered(pen, w, d, model.seats, model.arms, c);
    case "diningChair":
      return diningChair(pen, w, d, c);
    case "officeChair":
      return officeChair(pen, w, d, c);
    case "bench":
      return bench(pen, w, d, c);
    case "desk":
      return desk(pen, w, d, model, c);
    case "coffeeTable":
      return coffeeTable(pen, w, d, c);
    case "sideTable":
      return sideTable(pen, w, d, model.round, c);
    case "diningTable":
      return diningTable(pen, w, d, c);
    case "cabinet":
      return cabinetTop(pen, w, d, c.wood, model.doors);
    case "bookshelf":
      return bookshelf(pen, w, d, c);
    case "wardrobe":
      return cabinetTop(pen, w, d, c.wood, wardrobeDoors(w));
    case "nightstand":
      return cabinetTop(pen, w, d, c.wood, 1);
    case "tvUnit": {
      const bay = tvUnitBay(w);
      return seamedTop(pen, w, d, c.wood, bay > 0 ? [(w - bay) / 2, (w + bay) / 2] : []);
    }
    case "bed":
      return bed(pen, w, d, c);
    case "plant":
      return plant(pen, w, d, model.style, c);
    case "rug":
      return rug(pen, w, d, model.round, c);
    case "stool": {
      const r = Math.min(w, d) / 2 - 0.01;
      pen.ellipse({ key: "seat", fill: c.fabric }, w / 2, d / 2, r, r);
      pen.ellipse({ key: "rim", fill: shade(c.fabric, 1.1), line: null }, w / 2, d / 2, r * 0.7, r * 0.7);
      return;
    }
    case "beanbag":
      pen.ellipse({ key: "body", fill: c.fabric }, w / 2, d / 2, w / 2 - 0.01, d / 2 - 0.01);
      // The hollow someone sat into, and the knot at its peak behind it.
      pen.ellipse({ key: "hollow", fill: shade(c.fabric, 0.88), line: null }, w / 2, d * 0.46, w * 0.25, d * 0.17);
      pen.ellipse({ key: "knot", fill: shade(c.fabric, 0.7), line: null }, w / 2, d * 0.62, 0.022, 0.022);
      return;
    case "dresser":
      return cabinetTop(pen, w, d, shade(c.wood, 1.06), w > 0.7 ? 2 : 1);
    case "counter":
    case "island":
      return worktop(pen, w, d, model.kind === "island");
    case "fridge":
      pen.rect({ key: "body", fill: c.woodToned ? c.wood : STEEL }, 0, 0, w, d, 0.025);
      pen.rect({ key: "handle", fill: shade(STEEL, 0.6), line: null }, w - 0.11, 0.005, 0.03, 0.04, 0.008);
      return;
    case "computer":
      pen.rect({ key: "body", fill: c.wood, line: edgeOf(c.wood), through: model.under !== null }, 0, 0, w, d, 0.01);
      if (model.under) return;
      pen.rect({ key: "front", fill: METAL_SOFT, line: null }, 0.02, 0.006, w - 0.04, 0.02, 0.004);
      for (const at of [0.42, 0.52, 0.62, 0.72]) pen.line(`vent-${at}`, METAL_SOFT, w * 0.22, d * at, w * 0.78, d * at);
      return;
    case "speaker":
      pen.rect({ key: "body", fill: c.wood, line: edgeOf(c.wood) }, 0, 0, w, d, 0.012);
      pen.rect({ key: "front", fill: METAL_SOFT, line: null }, 0.02, 0.006, w - 0.04, 0.016, 0.004);
      return;
    case "laptop":
      pen.rect({ key: "body", fill: c.wood, line: edgeOf(c.wood) }, 0, 0, w, d * 0.72, 0.01);
      pen.rect({ key: "keys", fill: METAL_SOFT, line: null }, w * 0.08, d * 0.3, w * 0.84, d * 0.34, 0.006);
      pen.rect({ key: "lid", fill: shade(c.wood, 0.55), line: null }, 0, d * 0.72, w, d * 0.28, 0.008);
      return;
    case "mirror":
      pen.rect({ key: "frame", fill: c.wood, line: edgeOf(c.wood) }, 0, 0, w, d, 0.006);
      pen.rect({ key: "glass", fill: STEEL, line: null }, 0.03, 0, w - 0.06, d * 0.45, 0);
      return;
    case "wallShelf":
      pen.rect({ key: "board", fill: c.wood, line: edgeOf(c.wood) }, 0, 0, w, d, 0.008);
      pen.rect({ key: "books", fill: shade(c.wood, 0.6), line: null }, 0.05, d * 0.35, w * 0.35, d * 0.55, 0.004);
      return;
    case "radiator":
      pen.rect({ key: "body", fill: c.wood, line: edgeOf(c.wood) }, 0, 0, w, d, 0.008);
      for (let x = 0.1; x < w - 0.05; x += 0.1) pen.line(`rib-${x.toFixed(1)}`, shade(c.wood, 0.7), x, d * 0.2, x, d * 0.8);
      return;
    case "monitor":
      // As the followed one is drawn, turned to where it faces, with its glass dark.
      pen.shapes.push(
        <g key="monitor" transform={`rotate(180 ${w / 2} ${d / 2})`}>
          <ScreenGlyph width={w} depth={d} kind="monitor" aspect={model.aspect} bent={model.curve} hold={monitorHold(model)} dark />
        </g>,
      );
      return;
    case "box":
      pen.rect({ key: "box", fill: c.wood }, 0, 0, w, d, 0.02);
      pen.line("cross-a", shade(c.wood, 0.6), 0.04, 0.04, w - 0.04, d - 0.04);
      pen.line("cross-b", shade(c.wood, 0.6), w - 0.04, 0.04, 0.04, d - 0.04);
      return;
    default: {
      // `draw` returns nothing, so a model left out here drew blank with no compile error.
      const unhandled: never = model;
      return unhandled;
    }
  }
}

/** A stone worktop with its sink and hob, as `counter` lets them into it in the 3D room. */
function worktop(pen: Pen, w: number, d: number, island: boolean) {
  pen.rect({ key: "top", fill: STONE }, 0, 0, w, d, 0.012);
  const overhang = island ? Math.min(0.28, d * 0.3) : 0;
  const bodyD = Math.max(d - overhang - 0.02, Math.min(0.2, d * 0.6));
  const midY = overhang + 0.01 + bodyD / 2;
  if (w >= 1.2) {
    const sinkW = Math.min(0.55, w * 0.25);
    const sinkD = Math.min(0.42, bodyD - 0.14);
    pen.rect({ key: "sink", fill: BASIN }, w * 0.3 - sinkW / 2, midY - sinkD / 2, sinkW, sinkD, 0.03);
  }
  if (w >= 1.8) {
    const hobW = Math.min(0.6, w * 0.25);
    const hobD = Math.min(0.5, bodyD - 0.1);
    pen.rect({ key: "hob", fill: GLASS_BLACK, line: null }, w * 0.72 - hobW / 2, midY - hobD / 2, hobW, hobD, 0.01);
  }
}

/**
 * One piece from above, in a box of its own width and depth (metres). In the flat picture it fills the
 * piece's rectangle; `fit` keeps its proportions inside any box, for a tile or a preview.
 */
export function FurnitureGlyph({
  model,
  colours,
  width,
  depth,
  fit = false,
  className,
}: {
  model: FurnitureModel;
  colours: FurnitureColours;
  width: number;
  depth: number;
  fit?: boolean;
  className?: string;
}) {
  const w = Math.max(width, 0.05);
  const d = Math.max(depth, 0.05);
  const pen = new Pen();
  draw(pen, model, w, d, colours);
  return (
    <svg
      className={cx(styles.glyph, className)}
      viewBox={`0 0 ${w} ${d}`}
      preserveAspectRatio={fit ? "xMidYMid meet" : "none"}
      aria-hidden="true"
      focusable="false"
    >
      {pen.shapes}
    </svg>
  );
}
