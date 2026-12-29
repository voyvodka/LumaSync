// The lamps that none of the fixtures of `lamps.ts` looks like: wall panels, light lines, neon rope, a glowing column, a
// square ceiling panel, a wall washer. In a chunk of their own, as the accents are, which `needsLooks` asks for: nothing
// is imported here but types, the shapes come in the kit. Sizes in metres: a maker's or a shop's where one is given,
// else a guess. The shapes are our own.
import type { LampLook } from "../../model/lampLooks";
import type { AccentKit } from "./accentKit";
import type { Part } from "./parts";

type At = readonly [number, number, number];

export interface Look {
  body: Part[];
  /** The lit parts, zone by zone in the order the light runs. */
  zones: Part[][];
  /** Past 1 it burns out toward white and glows more; a broad face stays under it to keep its colour. */
  gain: number;
  /** It lies on the wall behind it, which has to stand as high as it does. */
  onWall?: true;
  /** Where its real light stands, and how strong it is beside a lamp's. */
  at: At;
  strength: number;
  beam?: { aim: At; spread: number };
  /** What it leaves on the wall: a soft patch round `at`, as large as `radii`, in the mean of the zones `from` up to `to`. */
  spill: { at: At; radii: At; from: number; to: number; share: number }[];
  /** What it leaves on the top under it, drawn with its own lit parts: a small thing lights no wall and no ceiling. */
  cast?: { part: Part; from: number; to: number }[];
  /** The boxes it is picked by, where it is more than one thing. */
  apart?: { at: At; half: At }[];
}

/** Where it stands: `y` the light's own height, `surface` the top under it, `wall` how far the wall is behind it. */
export interface LookPlace {
  y: number;
  surface: number;
  ceiling: number;
  wall: number;
}

const WHITE = 0xffffff;
const CASE = 0xe6e1d8;
const DARK = 0x1d1e21;

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const lit = (part: Part): Part => ({ ...part, castShadow: false });
const matte = (part: Part): Part => ({ ...part, finish: "matte" });
const flat = (part: Part): Part => ({ ...part, finish: "matte", castShadow: false });

/** Everything is drawn about x 0 with the wall behind it at -z and the room in front at +z. */
export function look(k: AccentKit, kind: LampLook, place: LookPlace): Look {
  const { block, turned, strap, surface, shaded, PALETTE: P } = k;
  const { y, surface: top, ceiling, wall } = place;
  const back = -wall;

  /** A flat many-sided tile lying on the wall, `r` to its corners. */
  const tile = (sides: number, r: number, thick: number, x: number, up: number, z: number, spin: number, color: number): Part => {
    const part = turned([[0, 0], [r, 0], [r, thick * 0.55], [r - thick * 0.45, thick], [0, thick]], 0, 0, 0, color, sides);
    part.geometry.rotateY(spin).rotateX(Math.PI / 2).translate(x, up, z);
    return part;
  };
  /** Tiles of one kind and what they leave on the wall. Each is a little brighter in its middle, as a diffuser is. */
  const panels = (at: readonly (readonly [number, number, number])[], sides: number, r: number, thick: number): Look => {
    const order = [...at].sort((a, b) => a[0] - b[0]);
    const square = sides === 4;
    const plate = (x: number, up: number, spin: number, half: number, z: number, t: number, color: number) =>
      square ? block(half * 2, half * 2, t, x, up - half, z + t / 2, color, 0.012) : tile(sides, half, t, x, up, z, spin, color);
    const ends = [order[0]![0], order[order.length - 1]![0]] as const;
    const third = order.length / 3;
    return {
      body: order.map(([x, up, spin]) => flat(plate(x, y + up, spin, r, back + 0.002, 0.008, CASE))),
      zones: order.map(([x, up, spin]) => [
        lit(shaded(plate(x, y + up, spin, r - 0.006, back + 0.008, thick, WHITE), (px, py) => 1.12 - 0.42 * Math.min(1, Math.hypot(px - x, py - y - up) / r) ** 2)),
      ]),
      gain: 0.9,
      onWall: true,
      at: [0, y, back + 0.1],
      strength: 0.14,
      spill: range(3).map((i) => {
        const [from, to] = [Math.round(i * third), Math.round((i + 1) * third)];
        const own = order.slice(from, to);
        const mean = (n: 0 | 1) => own.reduce((sum, each) => sum + each[n], 0) / own.length;
        return { at: [mean(0), y + mean(1), back + 0.02], radii: [(ends[1] - ends[0]) / 6 + r, r * 1.5, 0.01], from, to, share: 0.26 };
      }),
    };
  };
  switch (kind) {
    case "hexPanels": {
      // 23 cm from corner to corner, 20 cm from side to side; ten in an arch.
      const r = 0.115;
      const cells = [[-3, -0.5], [-2, 0], [-2, 1], [-1, 0.5], [0, 0], [0, 1], [1, 0.5], [2, 0], [2, 1], [3, -0.5]] as const;
      return panels(cells.map(([q, up]) => [q * 1.5 * r, (up - 0.35) * Math.sqrt(3) * r, Math.PI / 6]), 6, r, 0.007);
    }
    case "squarePanels": {
      const pitch = 0.152;
      const cells = [[-2, 0], [-1, 0], [-1, 1], [0, -1], [0, 0], [0, 1], [1, -1], [1, 0], [2, 0]] as const;
      return panels(cells.map(([q, up]) => [q * pitch, up * pitch, 0]), 4, 0.075, 0.009);
    }
    case "trianglePanels": {
      // 23 cm a side, point up and point down by turns.
      const side = 0.23;
      const r = side / Math.sqrt(3);
      const row = range(7).map((i) => [(i - 3) * (side / 2), i % 2 ? r / 4 : -r / 4, i % 2 ? 0 : Math.PI] as const);
      const high = side * (Math.sqrt(3) / 2);
      return panels([...row, [-side, high - r / 4, Math.PI], [side, high - r / 4, Math.PI]].map(([x, up, spin]) => [x!, up! - 0.05, spin!] as const), 3, r - 0.002, 0.007);
    }
    case "lightLines": {
      // Bars 28 cm long between small joints on a grid of 60°.
      const pitch = 0.3;
      const point = (a: number, b: number) => [pitch * (a + b / 2), pitch * b * (Math.sqrt(3) / 2)] as const;
      const joints = [point(-1, 0), point(-1, 1), point(0, 1), point(1, 0), point(1, -1), point(0, -1), point(-2, 0), point(2, 0), point(-3, 1), point(3, -1)] as const;
      const runs = [[8, 6], [6, 0], [0, 1], [0, 5], [1, 2], [5, 4], [2, 3], [4, 3], [3, 7], [7, 9]] as const;
      const body: Part[] = joints.map(([x, up]) => flat(tile(6, 0.021, 0.021, x, y + up, back, 0, CASE)));
      const zones: Part[][] = [];
      for (const [a, b] of runs) {
        const [ax, ay] = joints[a]!;
        const [bx, by] = joints[b]!;
        const on = (t: number) => [ax + (bx - ax) * t, y + ay + (by - ay) * t] as const;
        const run = (from: number, to: number, thick: number, z: number, color: number) => strap([on(from), on(to)], thick, 0.008, back + z, color, 0.004);
        body.push(flat(run(0.06, 0.94, 0.02, 0.006, CASE)));
        // Two zones a bar.
        zones.push([lit(run(0.065, 0.5, 0.015, 0.0125, WHITE))], [lit(run(0.5, 0.935, 0.015, 0.0125, WHITE))]);
      }
      const n = zones.length;
      return {
        body,
        zones,
        gain: 1.45,
        onWall: true,
        at: [0, y, back + 0.1],
        strength: 0.18,
        spill: [
          { at: [-0.55, y, back + 0.02], radii: [0.25, 0.12, 0.01], from: 0, to: n * 0.3, share: 0.62 },
          { at: [0, y, back + 0.02], radii: [0.3, 0.26, 0.01], from: n * 0.3, to: n * 0.7, share: 0.7 },
          { at: [0.55, y, back + 0.02], radii: [0.25, 0.12, 0.01], from: n * 0.7, to: n, share: 0.62 },
        ],
      };
    }
    case "neonRope": {
      // About 2.4 m of an 11 by 21 mm rope, laid as a cloud.
      const puffs = [[-0.3, 0, 0.15, 270, 80], [-0.09, 0.13, 0.19, 165, 25], [0.2, 0.09, 0.15, 125, -10], [0.33, -0.03, 0.12, 60, -90]] as const;
      const points = puffs.flatMap(([x, up, r, from, to]) => range(10).map((i) => {
        const angle = ((from + ((to - from) * i) / 9) * Math.PI) / 180;
        return [x + r * Math.cos(angle), y + up + r * Math.sin(angle)] as const;
      }));
      // Closed along its flat foot.
      const path = [...points, points[0]!];
      const count = 14;
      const zones = range(count).map((i) => {
        const [from, to] = [Math.floor((i * (path.length - 1)) / count), Math.floor(((i + 1) * (path.length - 1)) / count)];
        return [lit(strap(path.slice(from, to + 1), 0.011, 0.014, back + 0.014, WHITE, 0.0045))];
      });
      return {
        body: [flat(strap(path, 0.012, 0.007, back + 0.0045, CASE, 0.002))],
        zones,
        gain: 1.55,
        onWall: true,
        at: [0, y, back + 0.1],
        strength: 0.16,
        spill: [
          { at: [-0.2, y + 0.05, back + 0.02], radii: [0.22, 0.2, 0.01], from: 0, to: count / 2, share: 0.7 },
          { at: [0.2, y, back + 0.02], radii: [0.22, 0.2, 0.01], from: count / 2, to: count, share: 0.7 },
        ],
      };
    }
    case "glowColumn": {
      // A lit cylinder 13 cm wide on a dark foot, 27 cm in all.
      const [r, foot, high] = [0.065, 0.032, 0.232];
      const count = 12;
      const profile = (t: number) => {
        const h = t * high;
        const near = Math.min(1, (high - h) / 0.03);
        return [r - 0.03 * (1 - Math.sqrt(1 - (1 - near) ** 2)), top + foot + h] as const;
      };
      return {
        body: [
          matte(turned([[0, 0], [r - 0.004, 0], [r, 0.004], [r, 0.02], [r - 0.012, 0.024], [r - 0.012, foot]], 0, top, 0, DARK, 32)),
          matte(turned([[0.038, -0.004], [0.036, 0.003], [0.033, 0.004], [0, 0.004]], 0, top + foot + high, 0, P.metalSoft, 24)),
        ],
        zones: range(count).map((i) => [lit(turned(range(4).map((s) => profile((i + s / 3) / count)), 0, 0, 0, WHITE, 32))]),
        gain: 0.66,
        at: [0, top + foot + high + 0.16, 0],
        strength: 0.4,
        spill: [
          { at: [0, top + 0.1, 0], radii: [0.06, 0.06, 0.06], from: 0, to: count / 2, share: 0.5 },
          { at: [0, top + 0.24, 0], radii: [0.06, 0.06, 0.06], from: count / 2, to: count, share: 0.5 },
        ],
      };
    }
    case "wallWasher": {
      // A shell 16 cm high, its top cut on a slant, open to the wall it lights.
      const [rx, rz, high] = [0.046, 0.066, 0.157];
      const sweep = Math.PI * 1.06;
      const [columns, rows] = [20, 6];
      const shell = (inset: number, from: number, to: number, inward: boolean, color: number): Part => {
        const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
        for (let j = 0; j <= rows; j++) {
          for (let i = 0; i <= columns; i++) {
            const angle = -sweep / 2 + (sweep * i) / columns;
            const [nx, nz] = [Math.sin(angle), Math.cos(angle)];
            // Highest in front, lowest beside the wall.
            const lip = high - 0.05 * ((1 - nz) / 2);
            const t = from + ((to - from) * j) / rows;
            position.push(nx * (rx - inset), top + inset + (lip - inset * 2) * t, nz * (rz - inset) - 0.012);
            normal.push(inward ? -nx : nx, 0, inward ? -nz : nz);
            if (i === columns || j === rows) continue;
            const a = j * (columns + 1) + i;
            const b = a + columns + 1;
            if (inward) index.push(a, b, a + 1, a + 1, b, b + 1);
            else index.push(a, a + 1, b, a + 1, b + 1, b);
          }
        }
        return surface(position, normal, index, color);
      };
      // Its foot, cut off straight on the wall's side as the shell is.
      const edge = range(columns + 1).map((i) => -sweep / 2 + (sweep * i) / columns);
      const foot = surface([0, top + 0.004, -0.012, ...edge.flatMap((angle) => [Math.sin(angle) * rx, top + 0.004, Math.cos(angle) * rz - 0.012])], range(columns + 2).flatMap(() => [0, 1, 0]), range(columns).flatMap((i) => [0, i + 1, i + 2]), CASE);
      const zones = 3;
      return {
        body: [matte(shell(0, 0, 1, false, CASE)), matte(foot)],
        zones: range(zones).map((i) => [lit(shell(0.003, i / zones, (i + 1) / zones, true, WHITE))]),
        gain: 1.2,
        at: [0, top + high * 0.55, -0.03],
        strength: 0.8,
        beam: { aim: [0, 0.34, -0.94], spread: 1.0 },
        spill: [
          { at: [0, top + 0.12, back + 0.05], radii: [0.09, 0.12, 0.01], from: 0, to: 1, share: 0.5 },
          { at: [0, top + 0.42, back + 0.05], radii: [0.1, 0.2, 0.01], from: 1, to: 3, share: 0.75 },
        ],
      };
    }
    default: {
      // The diffuser stands proud of its rim, as the round one does: the camera sees it from above.
      const half = 0.2;
      const rim = 0.008;
      return {
        body: [-1, 1].flatMap((side) => [
          flat(block(half * 2, 0.02, rim, 0, ceiling - 0.022, side * (half - rim / 2), CASE, 0.003)),
          flat(block(rim, 0.02, half * 2, side * (half - rim / 2), ceiling - 0.022, 0, CASE, 0.003)),
        ]),
        zones: [[lit(shaded(block((half - rim) * 2, 0.02, (half - rim) * 2, 0, ceiling - 0.02, 0, WHITE, 0.003), (x, _, z) => 1.1 - 0.35 * (Math.max(Math.abs(x), Math.abs(z)) / half) ** 2))]],
        gain: 1.1,
        at: [0, ceiling - 0.03, 0],
        strength: 1,
        beam: { aim: [0, -1, 0], spread: 1.15 },
        spill: [],
      };
    }
  }
}
