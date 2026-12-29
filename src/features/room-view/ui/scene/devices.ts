// The devices with lights in them: what lies on a desk, a computer's case and a chair. In a chunk of their own beside the
// looks', which a room with one of them fetches: nothing is imported here but types, the shapes come in the kit. Sizes in
// metres, of common models; the shapes are our own.
import type { DeviceLook } from "../../model/deviceLooks";
import type { AccentKit } from "./accentKit";
import type { Look } from "./looks";
import type { Part, Path } from "./parts";

export interface DevicePlace {
  /** The top it stands on. */
  surface: number;
  /** Which of its few shapes it has: any whole number. */
  variant: number;
  /** How far each of a pair of speakers stands from their middle. */
  apart?: number;
}

type Spot = readonly [number, number, number];
interface Turn {
  /** Its far side up, its right side up, and to the left on the desk, in radians. */
  tip?: number;
  roll?: number;
  yaw?: number;
}

const WHITE = 0xffffff;
const DARK = 0x26282d;
const BLACK = 0x15161a;
const GREY = 0x3d4047;
const STEEL = 0x8b9097;
const PALE = 0xdcdad4;

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const matte = (part: Part): Part => ({ ...part, finish: "matte" });
const satin = (part: Part): Part => ({ ...part, finish: "satin" });
const steel = (part: Part): Part => ({ ...part, finish: "metal" });
const lit = (part: Part): Part => ({ ...part, finish: "matte", castShadow: false });

/** Turned about its own origin and put at `at`. */
function put(part: Part, at: Spot, { tip = 0, roll = 0, yaw = 0 }: Turn = {}): Part {
  part.geometry.rotateX(tip).rotateZ(roll).rotateY(yaw).translate(...at);
  return part;
}

const circle = (r: number, from: number, to: number, steps: number, cx = 0, cy = 0): Path => range(steps + 1).map((i) => {
  const angle = from + ((to - from) * i) / steps;
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)] as const;
});

/** Rows of keys from the far one: a key's width in units, a gap below 0. */
type Keys = readonly (readonly number[])[];
const ones = (n: number) => range(n).map(() => 1);
const SIXTY: Keys = [[...ones(13), 2], [1.5, ...ones(12), 1.5], [1.75, ...ones(11), 2.25], [2.25, ...ones(10), 2.75], [1.25, 1.25, 1.25, 6.25, 1.25, 1.25, 1.25, 1.25]];
const FULL: Keys = [
  [1, -1, ...ones(4), -0.5, ...ones(4), -0.5, ...ones(4), -0.25, ...ones(3)],
  [...SIXTY[0]!, -0.25, ...ones(3), -0.25, ...ones(4)],
  [...SIXTY[1]!, -0.25, ...ones(3), -0.25, ...ones(4)],
  [...SIXTY[2]!, -3.5, ...ones(4)],
  [...SIXTY[3]!, -1.25, 1, -1.25, ...ones(4)],
  [...SIXTY[4]!, -0.25, ...ones(3), -0.25, 2, 1, 1],
];
const SEVENTY_FIVE: Keys = [[1, -0.25, ...ones(4), -0.25, ...ones(4), -0.25, ...ones(4), -1.25], ...SIXTY.map((row) => [...row, 1])];
const NUMBERS: Keys = [ones(4), ones(4), ones(4), ones(4), [2, 1, 1]];

/** Drawn about x 0 as it stands before its owner, who sits at +z and looks to -z. */
export function device(k: AccentKit, kind: DeviceLook, { surface: top, variant, apart = 0.42 }: DevicePlace): Look {
  const { block, turned, bar, strap, ball, ring, surface, shaded } = k;
  const pick = <T,>(...of: readonly T[]): T => of[variant % of.length]!;

  /** What a light leaves on the top beside it: a soft patch, gone at its edge. */
  const patch = (x: number, z: number, w: number, d: number, strength: number): Part => {
    const [columns, rows] = [12, 10];
    const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= columns; i++) {
        // Over the pad that a keyboard or a mouse may lie on.
        position.push(x + (i / columns - 0.5) * w, top + 0.0062, z + (j / rows - 0.5) * d);
        normal.push(0, 1, 0);
        if (i === columns || j === rows) continue;
        const a = j * (columns + 1) + i;
        index.push(a, a + columns + 1, a + 1, a + 1, a + columns + 1, a + columns + 2);
      }
    }
    const fall = (at: number, middle: number, side: number) => Math.max(1 - ((at - middle) / (side / 2)) ** 2, 0) ** 1.6;
    return shaded(surface(position, normal, index, WHITE), (px, _y, pz) => 0.62 * strength * fall(px, x, w) * fall(pz, z, d));
  };
  const cast = (part: Part, from = 0, to = 1) => ({ part, from, to });
  const made = (body: Part[], zones: Part[][], more: Pick<Look, "cast"> & Partial<Look>): Look => ({ body, zones, gain: 1.3, at: [0, top + 0.05, 0], strength: 0, spill: [], ...more });

  /** The caps, each a pyramid cut short: five faces, or a hundred of them were half the desk's points. */
  const caps = (rows: Keys, pitch: number, x0: number, z0: number, color: number, h: number): Part => {
    const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
    const face = (n: Spot, ...points: readonly Spot[]) => {
      const at = position.length / 3;
      for (const p of points) {
        position.push(...p);
        normal.push(...n);
      }
      index.push(at, at + 1, at + 2, at, at + 2, at + 3);
    };
    rows.forEach((row, r) => {
      // The row of functions stands a little apart from the others.
      const z = z0 + pitch * (r + (rows.length > 5 && r > 0 ? 0.25 : 0));
      let x = x0;
      for (const key of row) {
        const next = x + Math.abs(key) * pitch;
        if (key > 0) {
          const [l, e, b, f] = [x + 0.0015, next - 0.0015, z + 0.0015, z + pitch - 0.0015];
          const [tl, te, tb, tf] = [l + 0.0024, e - 0.0024, b + 0.0014, f - 0.0026];
          face([0, 1, 0], [tl, h, tb], [tl, h, tf], [te, h, tf], [te, h, tb]);
          face([0, 0.3, 0.95], [l, 0, f], [e, 0, f], [te, h, tf], [tl, h, tf]);
          face([0, 0.3, -0.95], [e, 0, b], [l, 0, b], [tl, h, tb], [te, h, tb]);
          face([-0.95, 0.3, 0], [l, 0, b], [l, 0, f], [tl, h, tf], [tl, h, tb]);
          face([0.95, 0.3, 0], [e, 0, f], [e, 0, b], [te, h, tb], [te, h, tf]);
        }
        // The case closes over where there is no key.
        else face([0, 1, 0], [x, 0.003, z], [x, 0.003, z + pitch], [next, 0.003, z + pitch], [next, 0.003, z]);
        x = next;
      }
    });
    return matte(surface(position, normal, index, color));
  };
  /** A case on its feet with its keys, and the light between them in zones from left to right. */
  const board = (rows: Keys, pitch: number, count: number, { rim = 0.007, color = DARK, key = 0x2f3238, far = 0, near = 0, lean = 0.09 }: { rim?: number; color?: number; key?: number; far?: number; near?: number; lean?: number } = {}) => {
    const wide = Math.max(...rows.map((row) => row.reduce((sum, one) => sum + Math.abs(one), 0))) * pitch;
    const deep = (rows.length + (rows.length > 5 ? 0.25 : 0)) * pitch;
    const [w, d] = [wide + 2 * rim, deep + 2 * rim + far + near];
    const middle = (far - near) / 2;
    const up = (d / 2) * Math.sin(lean) + 0.002;
    const lie = (part: Part, x = 0, y = 0, z = 0) => {
      part.geometry.translate(x, y, z);
      return put(part, [0, top + up, 0], { tip: lean });
    };
    return {
      w,
      d,
      lie,
      body: [lie(satin(block(w, 0.014, d, 0, 0, 0, color, 0.005))), lie(caps(rows, pitch, -wide / 2, -deep / 2 + middle, key, 0.0085), 0, 0.0152, 0)],
      zones: range(count).map((i) => [lie(lit(block(wide / count + (i === count - 1 ? 0 : 0.0002), 0.0016, deep, wide * ((i + 0.5) / count - 0.5), 0.0136, middle, WHITE, 0)))]),
      cast: range(3).map((i) => cast(patch((i - 1) * (w / 3), 0, w * 0.8, d + 0.16, 0.22), (i * count) / 3, ((i + 1) * count) / 3)),
    };
  };

  /** A smooth hump over an outline round the origin, as a mouse is. `crown`: how high it is at a depth, from 0 to 1. */
  const hump = (outline: Path, h: number, color: number, crown: (z: number) => number): Part => {
    const steps = 9;
    const n = outline.length;
    const [position, index]: [number[], number[]] = [[], []];
    for (let s = 0; s <= steps; s++) {
      const r = Math.cos(((s / steps) * Math.PI) / 2);
      const rise = (1 - r ** 3) ** (1 / 2.4);
      outline.forEach(([x, z], i) => {
        position.push(x * r, h * rise * crown(z * r), z * r);
        if (s === steps) return;
        const [a, b] = [s * n + i, s * n + ((i + 1) % n)];
        index.push(a, b, a + n, b, b + n, a + n);
      });
    }
    const part = surface(position, position.map(() => 0), index, color);
    part.geometry.computeVertexNormals();
    return satin(part);
  };

  /** A fan seen from its front, which is up: a lit ring and blades that take some of its light. */
  const fan = (r: number, at: Spot, turn: Turn): { body: Part[]; glow: Part[] } => ({
    body: [
      put(matte(turned([[0, 0], [r * 1.12, 0], [r * 1.12, 0.012], [r * 1.02, 0.012], [r * 1.02, 0.003], [0, 0.003]], 0, 0, 0, BLACK, 28)), at, turn),
      put(matte(turned([[r * 0.3, 0.003], [r * 0.28, 0.012], [0, 0.013]], 0, 0, 0, DARK, 18)), at, turn),
    ],
    glow: [
      put(lit(ring(r * 0.9, r * 1.02, 0.0125, 0, 0, 0, WHITE, 32)), at, turn),
      ...range(7).map((i) => {
        const blade = shaded(block(r * 0.6, 0.002, r * 0.3, r * 0.58, 0.006, 0, WHITE, 0), () => 0.42);
        blade.geometry.rotateY((i * Math.PI * 2) / 7);
        return put(lit(blade), at, turn);
      }),
    ],
  });

  switch (kind) {
    case "keyboard": {
      // 104 keys on 19 mm.
      const form = pick("plain", "rest", "pale");
      const { w, d, lie, body, zones, cast: patches } = board(FULL, 0.019, 9, form === "pale" ? { color: PALE, key: 0xf1efe9 } : form === "rest" ? { rim: 0.009 } : {});
      const rest = put(matte(block(w, 0.016, 0.07, 0, 0, 0, BLACK, 0.007)), [0, top, d / 2 + 0.037]);
      return made([...body, lie(satin(block(0.05, 0.004, 0.009, w / 2 - 0.05, 0.013, -d / 2 + 0.012, GREY, 0.002))), ...(form === "rest" ? [rest] : [])], zones, { gain: 0.95, cast: patches });
    }
    case "keyboardCompact": {
      const form = pick("sixty", "knob", "pale");
      if (form !== "knob") {
        const { body, zones, cast: patches } = board(SIXTY, 0.019, 6, form === "pale" ? { color: PALE, key: 0xf1efe9 } : {});
        return made(body, zones, { gain: 0.95, cast: patches });
      }
      const { w, d, lie, body, zones, cast: patches } = board(SEVENTY_FIVE, 0.0185, 6);
      return made([...body, lie(steel(turned([[0, 0], [0.0085, 0], [0.0085, 0.011], [0.007, 0.0125], [0, 0.0125]], 0, 0, 0, STEEL, 20)), w / 2 - 0.0175, 0.014, -d / 2 + 0.017)], zones, { gain: 0.95, cast: patches });
    }
    case "keypad": {
      if (pick("numbers", "macros") === "numbers") {
        const { body, zones, cast: patches } = board(NUMBERS, 0.019, 3);
        return made(body, zones, { gain: 0.95, cast: patches });
      }
      // Nine large keys under a knob.
      const { d, lie, body, zones, cast: patches } = board([ones(3), ones(3), ones(3)], 0.024, 3, { rim: 0.009, far: 0.028 });
      return made([...body, lie(steel(turned([[0, 0], [0.012, 0], [0.012, 0.014], [0.01, 0.016], [0, 0.016]], 0, 0, 0, STEEL, 24)), 0.022, 0.014, -d / 2 + 0.02), lie(satin(block(0.034, 0.002, 0.018, -0.016, 0.014, -d / 2 + 0.02, BLACK, 0.001)))], zones, { gain: 0.95, cast: patches });
    }
    case "mouse": {
      const pale = pick(false, false, true);
      const long = 0.0625;
      const outline: Path = range(36).map((i) => {
        const angle = (i / 36) * Math.PI * 2;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        // Drawn in where the thumb is.
        return [Math.sign(c) * Math.abs(c) ** 0.72 * (0.0325 - 0.0035 * Math.cos(s * 3.2)), -s * long] as const;
      });
      const crown = (z: number) => 1 - 0.42 * ((z - 0.012) / 0.07) ** 2;
      const shell = hump(outline, 0.04, pale ? PALE : DARK, crown);
      shell.geometry.translate(0, 0.004, 0);
      const foot = strap([...outline.map(([x, z]) => [x * 1.0, z] as const), [outline[0]![0], outline[0]![1]]], 0.004, 0.0045, 0, WHITE, 0.0015);
      foot.geometry.rotateX(Math.PI / 2).translate(0, 0.0045, 0);
      const wheel = turned([[0, -0.0035], [0.0095, -0.0035], [0.0105, -0.002], [0.0105, 0.002], [0.0095, 0.0035], [0, 0.0035]], 0, 0, 0, WHITE, 24);
      const seam = (x: number) => put(matte(block(0.0012, 0.002, 0.045, 0, 0, 0, BLACK, 0)), [x, 0.0372, -0.035], { tip: -0.24 });
      const logo = put(lit(turned([[0, 0], [0.0085, 0], [0.0085, 0.0012], [0, 0.0014]], 0, 0, 0, WHITE, 6)), [0, 0.0425, 0.03], { tip: 0.2 });
      const up = (part: Part) => put(part, [0, top, 0]);
      return made([shell, matte(block(0.0125, 0.012, 0.028, 0, 0.0262, -0.036, BLACK, 0.004)), seam(-0.0075), seam(0.0075), matte(block(0.003, 0.009, 0.034, -0.0305, 0.018, -0.004, BLACK, 0.0015))].map(up), [[up(lit(foot))], [up(put(lit(wheel), [0, 0.0352, -0.037], { roll: Math.PI / 2 })), up(logo)]], { gain: 1.35, cast: [cast(patch(0, 0, 0.2, 0.26, 0.24))] });
    }
    case "mousePad": {
      const [w, d, r] = [0.8, 0.32, 0.014];
      const count = 14;
      const corners = [[w / 2, -d / 2, -90], [w / 2, d / 2, 0], [-w / 2, d / 2, 90], [-w / 2, -d / 2, 180]] as const;
      const edge: Path = corners.flatMap(([x, z, from]) => circle(r, (from * Math.PI) / 180, ((from + 90) * Math.PI) / 180, 4, x - Math.sign(x) * r, z - Math.sign(z) * r));
      // Even steps along the edge, for its zones to be as long as one another.
      const closed = [...edge, edge[0]!];
      const lengths = closed.slice(1).map(([x, z], i) => Math.hypot(x - closed[i]![0], z - closed[i]![1]));
      const whole = lengths.reduce((sum, length) => sum + length, 0);
      const at = (share: number): readonly [number, number] => {
        let left = share * whole;
        const i = Math.max(lengths.findIndex((length) => (left -= length) <= 1e-9), 0);
        const t = 1 + left / lengths[i]!;
        const [a, b] = [closed[i]!, closed[i + 1]!];
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      };
      const zones = range(count).map((i) => {
        const run = strap(range(13).map((s) => at((i + s / 12) / count)), 0.0045, 0.0042, 0, WHITE, 0.002);
        run.geometry.rotateX(Math.PI / 2).translate(0, top + 0.0032, 0);
        return [lit(run)];
      });
      const mean = (i: number) => at((i + 0.5) / count);
      return made(
        [
          matte(block(w - 0.004, 0.0035, d - 0.004, 0, top, 0, pick(BLACK, 0x20242c, 0x1b1f22), r)),
          // What it is plugged in by.
          satin(block(0.06, 0.012, 0.02, -w / 2 + 0.09, top, -d / 2 - 0.002, DARK, 0.005)),
        ],
        zones,
        { gain: 1.35, cast: range(count).map((i) => cast(patch(mean(i)[0], mean(i)[1], 0.24, 0.18, 0.11), i, i + 1)) },
      );
    }
    case "headset":
    case "headsetStand": {
      const color = pick(DARK, BLACK, PALE);
      const cup = (): Part[] => [
        matte(turned([[0, 0], [0.036, 0], [0.043, 0.005], [0.043, 0.014], [0.038, 0.018]], 0, 0, 0, BLACK, 32)),
        satin(turned([[0.042, 0.015], [0.045, 0.02], [0.043, 0.034], [0.034, 0.04], [0.024, 0.041], [0, 0.041]], 0, 0, 0, color, 32)),
        satin(turned([[0.02, 0.041], [0.018, 0.0435], [0, 0.0435]], 0, 0, 0, GREY, 24)),
      ];
      const glow = () => lit(turned([[0.0245, 0.0405], [0.0335, 0.0395], [0.0335, 0.042], [0.0245, 0.043]], 0, 0, 0, WHITE, 36));
      const r = 0.087;
      const band = (thick: number, deep: number, at: number, tone: number) => strap(circle(r + at, 0, Math.PI, 20), thick, deep, 0, tone, thick * 0.45);
      if (kind === "headset") {
        // On its side, the cups turned flat and the band on the desk behind them.
        const flat = (part: Part) => put(part, [0, top + 0.022, 0.03], { tip: -Math.PI / 2 + 0.1 });
        const boom = strap(circle(0.075, Math.PI * 1.02, Math.PI * 0.52, 10, -0.02, 0.062), 0.006, 0.005, 0, BLACK, 0.002);
        boom.geometry.rotateX(Math.PI / 2).translate(0, top + 0.02, 0);
        const sides = [-1, 1].map((side) => [side * r, top, 0.045] as const);
        return made([...sides.flatMap((at) => cup().map((part) => put(part, at))), flat(satin(band(0.007, 0.026, 0.004, color))), flat(matte(band(0.011, 0.024, -0.005, BLACK))), matte(boom), put(matte(ball(0.0085, 0, 0, 0, GREY, 12)), [-0.022, top + 0.02, 0.137])], sides.map((at) => [put(glow(), at)]), {
          gain: 1.35,
          cast: sides.map(([x, , z], i) => cast(patch(x, z, 0.26, 0.26, 0.24), i, i + 1)),
        });
      }
      const high = 0.262;
      const hung = high - r + 0.002;
      const square = pick(false, true);
      const foot = square ? satin(block(0.12, 0.018, 0.11, 0, top, 0, DARK, 0.008)) : satin(turned([[0, 0], [0.056, 0], [0.058, 0.004], [0.056, 0.016], [0.05, 0.019], [0, 0.019]], 0, top, 0, DARK, 40));
      const rim = square ? block(0.123, 0.004, 0.113, 0, top + 0.004, 0, WHITE, 0.002) : ring(0.05, 0.0592, 0.004, 0, top + 0.004, 0, WHITE, 40);
      const cups = [-1, 1].map((side) => ({ at: [side * (r - 0.012), top + hung - 0.028, 0] as const, turn: { roll: -side * (Math.PI / 2 - 0.06) } }));
      return made(
        [
          foot,
          steel(bar([0, top + 0.015, -0.012], [0, top + high - 0.02, -0.012], 0.009, 0.009, square ? DARK : STEEL, 16)),
          steel(block(0.05, 0.012, 0.045, 0, top + high - 0.026, 0, square ? DARK : STEEL, 0.005)),
          ...cups.flatMap(({ at, turn }) => cup().map((part) => put(part, at, turn))),
          put(satin(band(0.007, 0.03, 0.004, color)), [0, top + hung, 0]),
          put(matte(band(0.011, 0.027, -0.005, BLACK)), [0, top + hung, 0]),
          // The rods that the cups hang by.
          ...[-1, 1].map((side) => steel(bar([side * (r + 0.003), top + hung + 0.004, 0], [side * (r + 0.001), top + hung - 0.03, 0], 0.005, 0.004, STEEL, 10))),
        ],
        [[put(glow(), cups[0]!.at, cups[0]!.turn)], [put(glow(), cups[1]!.at, cups[1]!.turn)], [lit(rim)]],
        { gain: 1.35, at: [0, top + 0.15, 0], cast: [cast(patch(0, 0, 0.3, 0.3, 0.26), 2, 3)] },
      );
    }
    case "speakers": {
      const form = pick("box", "tall");
      const [w, h, d] = form === "box" ? [0.105, 0.19, 0.12] : [0.075, 0.25, 0.09];
      const sides = [-1, 1].map((side) => ({ at: [side * apart, top, 0] as const, turn: { yaw: -side * 0.22 } }));
      const cone = (r: number, y: number) => put(matte(turned([[0, 0.004], [r * 0.25, 0.006], [r * 0.3, 0.002], [r * 0.85, 0.006], [r * 0.95, 0.008], [r, 0.006], [r, 0]], 0, 0, 0, BLACK, 28)), [0, y, d / 2], { tip: Math.PI / 2 });
      const halo = (r: number, y: number) => put(lit(ring(r, r + 0.006, 0.006, 0, 0, 0, WHITE, 36)), [0, y, d / 2], { tip: Math.PI / 2 });
      const r = form === "box" ? 0.036 : 0.026;
      const woofer = h * (form === "box" ? 0.4 : 0.34);
      const cabinet = () => [satin(block(w, h - 0.012, d, 0, 0.012, 0, pick(DARK, DARK, PALE), 0.012)), matte(block(w * 0.84, 0.014, d * 0.84, 0, 0, 0, BLACK, 0.004)), cone(r, woofer), cone(r * 0.45, h * 0.78), ...(form === "tall" ? [cone(r, woofer + 0.062)] : [])];
      const glow = () => [halo(r, woofer), ...(form === "tall" ? [halo(r, woofer + 0.062)] : []), lit(block(w * 0.88, 0.004, d * 0.88, 0, 0.0085, 0, WHITE, 0.002))];
      return made(sides.flatMap(({ at, turn }) => cabinet().map((part) => put(part, at, turn))), sides.map(({ at, turn }) => glow().map((part) => put(part, at, turn))), {
        apart: sides.map(({ at }) => ({ at: [at[0], top + h / 2, 0], half: [w / 2 + 0.012, h / 2, d / 2 + 0.012] })),
        cast: sides.map(({ at }, i) => cast(patch(at[0], 0.02, 0.28, 0.3, 0.24), i, i + 1)),
      });
    }
    case "microphone": {
      const round = pick(false, true);
      const y = top + (round ? 0.16 : 0.205);
      const foot = satin(turned([[0, 0], [0.052, 0], [0.054, 0.005], [0.05, 0.011], [0.012, 0.015], [0, 0.015]], 0, top, 0, DARK, 36));
      if (round) {
        // A ball on three legs' worth of foot, its light a belt.
        const r = 0.052;
        return made(
          [foot, steel(bar([0, top + 0.012, 0], [0, y - r, 0], 0.007, 0.007, STEEL, 14)), steel(ball(r, 0, y, 0, GREY, 26)), put(matte(turned([[0, 0], [0.012, 0], [0.01, 0.004], [0, 0.005]], 0, 0, 0, BLACK, 18)), [0, y - 0.03, r * 0.8], { tip: Math.PI / 2 + 0.6 })],
          [[lit(ring(r - 0.004, r + 0.0025, 0.009, 0, y - 0.0045, 0, WHITE, 40))]],
          { gain: 1.4, at: [0, y, 0], cast: [cast(patch(0, 0, 0.28, 0.28, 0.16))] },
        );
      }
      const r = 0.027;
      const yoke = strap([[-0.041, 0.052], ...circle(0.041, Math.PI, Math.PI * 2, 12), [0.041, 0.052]], 0.005, 0.014, 0, GREY, 0.002);
      return made(
        [
          foot,
          steel(bar([0, top + 0.012, 0], [0, y - 0.05 - 0.038, 0], 0.008, 0.008, GREY, 14)),
          put(steel(yoke), [0, y - 0.05, 0]),
          satin(turned([[0, -0.075], [r - 0.004, -0.075], [r, -0.07], [r, -0.02]], 0, y, 0, BLACK, 32)),
          steel(turned([[r, 0.012], [r + 0.0005, 0.045], [r - 0.004, 0.062], [r - 0.014, 0.071], [0, 0.074]], 0, y, 0, STEEL, 32)),
          ...range(4).map((i) => matte(ring(r - 0.002, r + 0.001, 0.0016, 0, y + 0.018 + i * 0.008, 0, GREY, 32))),
          steel(bar([-0.044, y + 0.002, 0], [0.044, y + 0.002, 0], 0.006, 0.006, GREY, 12)),
        ],
        [[lit(ring(r - 0.004, r + 0.0012, 0.016, 0, y - 0.02, 0, WHITE, 36))], [lit(ring(r - 0.004, r + 0.0012, 0.016, 0, y - 0.004, 0, WHITE, 36))]],
        { gain: 1.4, at: [0, y, 0], cast: [cast(patch(0, 0, 0.28, 0.28, 0.16))] },
      );
    }
    case "gamepad": {
      const color = pick(DARK, PALE, 0x2b3547);
      const grip = (side: number) => {
        const part = ball(1, 0, 0, 0, color, 22);
        part.geometry.scale(0.0235, 0.021, 0.046);
        return put(satin(part), [side * 0.054, top + 0.021, 0.019], { yaw: side * 0.34, tip: 0.1 });
      };
      const y = top + 0.0385;
      const stick = (x: number, z: number) => [put(matte(turned([[0.011, 0], [0.0125, 0.0015], [0.0085, 0.003], [0.005, 0.004], [0.005, 0.01], [0.0085, 0.0115], [0.009, 0.014], [0, 0.013]], 0, 0, 0, BLACK, 24)), [x, y - 0.002, z])];
      const halo = (x: number, z: number) => lit(ring(0.0118, 0.0145, 0.0026, x, y - 0.0015, z, WHITE, 28));
      const buttons = [[0, -1], [1, 0], [0, 1], [-1, 0]] as const;
      return made(
        [
          satin(block(0.112, 0.036, 0.062, 0, top + 0.004, -0.012, color, 0.017)),
          grip(-1),
          grip(1),
          ...stick(-0.021, 0.004),
          ...stick(0.021, 0.004),
          matte(block(0.018, 0.0035, 0.006, -0.041, y - 0.001, -0.018, BLACK, 0.001)),
          matte(block(0.006, 0.0035, 0.018, -0.041, y - 0.001, -0.018, BLACK, 0.001)),
          ...buttons.map(([x, z]) => matte(turned([[0, 0], [0.0042, 0], [0.0042, 0.003], [0.003, 0.004], [0, 0.004]], 0.041 + x * 0.0085, y - 0.0015, -0.018 + z * 0.0085, color === PALE ? GREY : STEEL, 16))),
          // Triggers over its far edge.
          ...[-1, 1].map((side) => put(matte(block(0.026, 0.014, 0.018, 0, 0, 0, BLACK, 0.006)), [side * 0.04, top + 0.02, -0.044])),
        ],
        [[halo(-0.021, 0.004)], [lit(block(0.03, 0.0025, 0.0065, 0, y - 0.0005, -0.026, WHITE, 0.001))], [halo(0.021, 0.004)]],
        { gain: 1.45, cast: [cast(patch(0, 0, 0.26, 0.22, 0.18))] },
      );
    }
    case "wheel": {
      const back = 0.3;
      const [r, y, z] = [0.138, top + 0.18, 0.075];
      // Its face to the driver, a little up.
      const face: Turn = { tip: Math.PI / 2 - back };
      const on = (part: Part) => put(part, [0, y, z], face);
      const rim = turned(range(13).map((i) => [r + 0.0145 * Math.cos((i / 12) * Math.PI * 2), 0.0145 * Math.sin((i / 12) * Math.PI * 2)] as const), 0, 0, 0, BLACK, 48);
      const spoke = (angle: number) => bar([0.03 * Math.cos(angle), 0.002, 0.03 * Math.sin(angle)], [(r - 0.006) * Math.cos(angle), 0.004, (r - 0.006) * Math.sin(angle)], 0.013, 0.009, STEEL, 10);
      const count = 9;
      return made(
        [
          // The motor, on the clamp that holds it to the desk.
          satin(block(0.19, 0.13, 0.17, 0, top + 0.035, -0.065, DARK, 0.03)),
          satin(block(0.12, 0.045, 0.2, 0, top, -0.04, GREY, 0.01)),
          steel(bar([0, top + 0.115, 0], [0, y - 0.01, z - 0.012], 0.024, 0.02, GREY, 18)),
          on(matte(rim)),
          ...[0, Math.PI, Math.PI / 2].map((angle) => on(steel(spoke(angle)))),
          on(satin(turned([[0, -0.004], [0.05, -0.004], [0.053, 0.004], [0.047, 0.014], [0.02, 0.016], [0, 0.016]], 0, 0, 0, DARK, 32))),
          on(satin(turned([[0.0195, 0.015], [0.017, 0.0185], [0, 0.0185]], 0, 0, 0, pick(0xa3302b, STEEL, 0x2f5f9a), 24))),
          // The mark at the top of the rim.
          on(matte(block(0.016, 0.0305, 0.03, 0, -0.0152, -r, pick(0xc23b34, 0xe0c04a, 0x3f7fc4), 0.012))),
        ],
        range(count).map((i) => {
          const angle = -Math.PI / 2 + (i - (count - 1) / 2) * 0.2;
          return [on(lit(turned([[0, 0], [0.005, 0], [0.0045, 0.003], [0, 0.0035]], 0.04 * Math.cos(angle) * 1.02, 0.0125, 0.04 * Math.sin(angle) * 1.02, WHITE, 12))), ...(i === 4 ? [on(lit(ring(0.0205, 0.0245, 0.003, 0, 0.0145, 0, WHITE, 32)))] : [])];
        }),
        { gain: 1.5, at: [0, y, z], cast: [cast(patch(0, 0.05, 0.3, 0.3, 0.13))] },
      );
    }
    case "laptop": {
      const pale = pick(false, true);
      const [w, d, count] = [0.355, 0.24, 6];
      const color = pale ? 0xb4b7bc : DARK;
      const pitch = 0.0188;
      const rows: Keys = SEVENTY_FIVE.map((row) => (row[0] === 1 ? [...ones(16)] : row));
      const wide = 16 * pitch;
      const deep = 6.25 * pitch;
      const far = -d / 2 + 0.022;
      const lid = (part: Part) => put(part, [0, top + 0.014, -d / 2 + 0.004], { tip: -0.32 });
      const screen = block(w - 0.016, 0.205, 0.002, 0, 0.014, 0.0035, 0x18243a, 0);
      return made(
        [
          satin(block(w, 0.016, d, 0, top + 0.001, 0, color, 0.006)),
          matte(block(wide + 0.004, 0.001, deep + 0.004, 0, top + 0.0168, far + deep / 2, BLACK, 0)),
          put(caps(rows, pitch, -wide / 2, far, pale ? 0x2a2c31 : 0x34373d, 0.0032), [0, top + 0.0185, 0]),
          satin(block(0.12, 0.0012, 0.066, 0, top + 0.0165, d / 2 - 0.042, pale ? 0xa2a5ab : GREY, 0.0005)),
          lid(satin(block(w, 0.232, 0.006, 0, 0, 0, color, 0.003))),
          lid(matte(block(w - 0.006, 0.222, 0.001, 0, 0.005, 0.003, BLACK, 0))),
          // Asleep, with the room's sky in it.
          lid(satin(shaded(screen, (x, y2) => 0.55 + 0.9 * Math.max(y2 / 0.22 + x / w - 0.35, 0)))),
          steel(bar([-w * 0.38, top + 0.015, -d / 2 + 0.004], [w * 0.38, top + 0.015, -d / 2 + 0.004], 0.005, 0.005, GREY, 10)),
        ],
        range(count).map((i) => [lit(block(wide / count, 0.0012, deep, wide * ((i + 0.5) / count - 0.5), top + 0.0174, far + deep / 2, WHITE, 0))]),
        { gain: 1.1, at: [0, top + 0.05, 0], cast: range(3).map((i) => cast(patch((i - 1) * 0.12, 0.05, 0.28, 0.36, 0.15), i * 2, i * 2 + 2)) },
      );
    }
    case "pcTower": {
      const [w, h, d, foot] = [0.215, 0.45, 0.45, 0.016];
      const [base, head] = [top + foot, top + foot + h];
      const color = pick(DARK, BLACK, PALE);
      const x = w / 2;
      // Its side in glass on the right: the parts stand in a hollow there.
      const hollow = 0.036;
      const fans = range(3).map((i) => fan(0.056, [0, base + 0.082 + i * 0.137, d / 2 - 0.0005], { tip: Math.PI / 2 }));
      const inside = (part: Part) => put(part, [x - hollow, 0, 0]);
      const cooler = fan(0.052, [x - hollow + 0.004, base + 0.3, -0.05], { roll: -Math.PI / 2 });
      const rear = fan(0.05, [x - hollow + 0.002, base + 0.33, -d / 2 + 0.085], { roll: -Math.PI / 2 });
      return made(
        [
          satin(block(w - hollow, h, d, -hollow / 2, base, 0, color, 0.008)),
          // The frame round the glass.
          satin(block(hollow, 0.03, d, x - hollow / 2, head - 0.03, 0, color, 0.006)),
          satin(block(hollow, 0.085, d, x - hollow / 2, base, 0, color, 0.006)),
          satin(block(hollow, h, 0.045, x - hollow / 2, base, d / 2 - 0.0225, color, 0.006)),
          satin(block(hollow, h, 0.02, x - hollow / 2, base, -d / 2 + 0.01, color, 0.006)),
          inside(matte(block(0.003, 0.24, 0.23, 0, base + 0.17, -0.05, 0x1f2a2c, 0))),
          // The card across the board.
          inside(satin(block(0.026, 0.042, 0.26, 0.014, base + 0.165, -0.03, GREY, 0.006))),
          matte(block(w - 0.02, 0.4, 0.004, 0, base + 0.02, d / 2, BLACK, 0.002)),
          ...fans.flatMap(({ body }) => body),
          ...cooler.body,
          ...rear.body,
          ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => matte(block(0.03, foot + 0.002, 0.05, sx * (x - 0.025), top, sz * (d / 2 - 0.045), BLACK, 0.004)))),
          steel(block(0.012, 0.003, 0.012, 0.05, head, d / 2 - 0.03, STEEL, 0.004)),
        ],
        [
          ...fans.map(({ glow }) => glow),
          cooler.glow,
          rear.glow,
          [inside(lit(block(0.004, 0.006, 0.23, 0.026, base + 0.184, -0.03, WHITE, 0.001))), ...range(4).map((i) => inside(lit(block(0.012, 0.075, 0.006, 0.006, base + 0.26, 0.022 + i * 0.012, WHITE, 0.001)))), inside(lit(block(0.004, 0.005, d - 0.09, 0.012, head - 0.036, -0.012, WHITE, 0.001)))],
          // Its light on what is behind the glass.
          [inside(lit(shaded(block(0.001, h - 0.12, d - 0.07, 0.0005, base + 0.086, -0.012, WHITE, 0), () => 0.1)))],
        ],
        { gain: 1.3, at: [0, base + h / 2, 0], cast: [cast(patch(0.05, d / 2 + 0.06, 0.5, 0.5, 0.17), 0, 3), cast(patch(x + 0.07, 0, 0.42, 0.62, 0.17), 3, 7)] },
      );
    }
    case "pcShowcase": {
      const [w, h, d, foot] = [0.285, 0.44, 0.43, 0.014];
      const [base, head] = [top + foot, top + foot + h];
      const color = pick(PALE, DARK);
      const [floor, roof] = [0.06, 0.035];
      const [x, z] = [w / 2, d / 2];
      const wall = -x + 0.05;
      const below = range(3).map((i) => fan(0.055, [0.03, base + floor, -0.13 + i * 0.13], {}));
      const beside = range(3).map((i) => fan(0.05, [wall, base + floor + 0.062 + i * 0.113, z - 0.075], { roll: -Math.PI / 2 }));
      const behind = fan(0.052, [0.02, head - roof - 0.075, -z + 0.022], { tip: Math.PI / 2 });
      const cooler = turned([[0, 0], [0.034, 0], [0.034, 0.03], [0.03, 0.034], [0, 0.034]], 0, 0, 0, BLACK, 28);
      const at = [wall + 0.006, base + 0.29, -0.07] as const;
      const toward: Turn = { roll: -Math.PI / 2 };
      return made(
        [
          satin(block(w, floor, d, 0, base, 0, color, 0.01)),
          satin(block(w, roof, d, 0, head - roof, 0, color, 0.01)),
          satin(block(0.05, h, d, -x + 0.025, base, 0, color, 0.008)),
          satin(block(w, h, 0.02, 0, base, -z + 0.01, color, 0.006)),
          matte(block(0.004, h - floor - roof - 0.02, 0.25, wall + 0.002, base + floor + 0.01, -0.075, 0x1f2a2c, 0)),
          put(satin(cooler), at, toward),
          // The card stands out from the board into the room of the case.
          satin(block(0.12, 0.045, 0.24, wall + 0.064, base + floor + 0.08, -0.07, GREY, 0.008)),
          ...[...below, ...beside, behind].flatMap(({ body }) => body),
          // Where the two panes meet the rest: their edges are all that is seen of clean glass.
          satin(block(0.004, h - floor - roof, 0.004, x - 0.002, base + floor, z - 0.002, 0xaebfc4, 0)),
          ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => matte(block(0.035, foot + 0.002, 0.05, sx * (x - 0.03), top, sz * (z - 0.045), BLACK, 0.004)))),
        ],
        [
          ...below.map(({ glow }) => glow),
          ...beside.map(({ glow }) => glow),
          behind.glow,
          [put(lit(ring(0.026, 0.0335, 0.003, 0, 0.0335, 0, WHITE, 32)), at, toward), lit(block(0.003, 0.009, 0.22, wall + 0.1245, base + floor + 0.1, -0.07, WHITE, 0.001)), lit(block(0.09, 0.009, 0.003, wall + 0.066, base + floor + 0.1, 0.0505, WHITE, 0.001)), ...range(4).map((i) => lit(block(0.03, 0.085, 0.006, wall + 0.018, base + 0.25, -0.01 + i * 0.012, WHITE, 0.001)))],
          [lit(shaded(block(0.001, h - floor - roof, d - 0.05, wall + 0.0055, base + floor, 0, WHITE, 0), () => 0.12)), lit(shaded(block(w - 0.06, h - floor - roof, 0.001, 0.025, base + floor, -z + 0.0215, WHITE, 0), () => 0.12))],
        ],
        { gain: 1.3, at: [0, base + h / 2, 0], cast: [cast(patch(0, z + 0.06, 0.56, 0.5, 0.2), 0, 6), cast(patch(x + 0.07, 0, 0.42, 0.62, 0.2), 0, 9)] },
      );
    }
    case "gamingChair": {
      const color = pick(DARK, BLACK, 0x33363c);
      const accent = pick(0x8f2f2b, 0x2f5f9a, 0xd9d6cf);
      const seat = top + 0.44;
      const lean = 0.16;
      // The back leans away from the desk, about its foot.
      const back = (part: Part) => put(part, [0, seat + 0.06, 0.2], { tip: lean });
      const shell: Path = [[-0.19, 0], [-0.235, 0.2], [-0.265, 0.42], [-0.25, 0.56], [-0.17, 0.64], [-0.14, 0.78], [0.14, 0.78], [0.17, 0.64], [0.25, 0.56], [0.265, 0.42], [0.235, 0.2], [0.19, 0]];
      const piping = (side: number, from: number, to: number) => shell.slice(from, to).map(([x, y]) => [side * Math.abs(x), y] as const);
      const slab = (path: Path, thick: number, z: number, tone: number): Part => {
        // A sheet cut to the outline, thick by a second one behind it and a rim between.
        const n = path.length;
        const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
        for (const [face, nz] of [[z + thick / 2, 1], [z - thick / 2, -1]] as const) {
          const first = position.length / 3;
          for (const [x, y] of path) {
            position.push(x, y, face);
            normal.push(0, 0, nz);
          }
          for (let i = 1; i < n - 1; i++) index.push(first, nz > 0 ? first + n - i : first + i, nz > 0 ? first + n - i - 1 : first + i + 1);
        }
        return satin(surface(position, normal, index, tone));
      };
      const edge = (path: Path, thick: number, deep: number, tone: number) => strap([...path, path[0]!], thick, deep, 0, tone, thick * 0.4);
      return made(
        [
          ...range(5).flatMap((i) => {
            const angle = (i / 5) * Math.PI * 2 + 0.3;
            const [c, s] = [Math.cos(angle), Math.sin(angle)];
            return [satin(bar([0.03 * c, top + 0.1, 0.03 * s], [0.31 * c, top + 0.068, 0.31 * s], 0.026, 0.017, GREY, 10)), matte(ball(0.03, 0.31 * c, top + 0.031, 0.31 * s, BLACK, 14))];
          }),
          steel(bar([0, top + 0.09, 0], [0, seat - 0.05, 0], 0.028, 0.02, STEEL, 16)),
          matte(block(0.24, 0.035, 0.26, 0, seat - 0.055, 0, BLACK, 0.01)),
          satin(block(0.5, 0.085, 0.5, 0, seat - 0.02, 0, color, 0.035)),
          matte(block(0.33, 0.03, 0.44, 0, seat + 0.052, -0.02, BLACK, 0.014)),
          ...[-1, 1].map((side) => put(satin(block(0.085, 0.07, 0.46, 0, 0, 0, color, 0.03)), [side * 0.215, seat + 0.028, 0], { roll: side * 0.35 })),
          back(slab(shell, 0.075, 0, color)),
          back(satin(edge(shell, 0.03, 0.09, color))),
          back(matte(block(0.3, 0.54, 0.03, 0, 0.06, -0.045, BLACK, 0.014))),
          ...[-1, 1].map((side) => back(put(satin(block(0.075, 0.46, 0.075, 0, 0, 0, color, 0.03)), [side * 0.2, 0.09, -0.05], { yaw: side * 0.4 }))),
          back(matte(block(0.27, 0.12, 0.075, 0, 0.6, -0.055, accent, 0.036))),
          back(matte(block(0.3, 0.17, 0.08, 0, 0.09, -0.075, accent, 0.038))),
          ...[-1, 1].flatMap((side) => [steel(bar([side * 0.27, seat + 0.01, 0.03], [side * 0.3, seat + 0.2, 0.03], 0.018, 0.016, GREY, 12)), matte(block(0.09, 0.032, 0.27, side * 0.3, seat + 0.195, -0.01, BLACK, 0.014))]),
        ],
        [
          ...[-1, 1].map((side) => [back(lit(strap(piping(side, 0, 6).map(([x, y]) => [x + side * 0.018, y] as const), 0.012, 0.026, 0, WHITE, 0.004)))]),
          [lit(block(0.504, 0.008, 0.504, 0, seat + 0.012, 0, WHITE, 0.034))],
        ],
        { gain: 1.4, at: [0, seat + 0.3, 0.2], cast: [cast(patch(0, 0, 0.95, 0.95, 0.12), 2, 3)] },
      );
    }
    default: {
      // Nothing is known of it but that it lights: a small box with a belt of light.
      const form = pick("box", "puck", "cube");
      const color = pick(DARK, GREY, PALE);
      if (form === "puck") {
        return made([satin(turned([[0, 0], [0.043, 0], [0.047, 0.004], [0.047, 0.008]], 0, top, 0, color, 36)), satin(turned([[0.047, 0.015], [0.047, 0.026], [0.041, 0.034], [0, 0.036]], 0, top, 0, color, 36))], [[lit(ring(0.04, 0.0475, 0.0075, 0, top + 0.0078, 0, WHITE, 36))]], { cast: [cast(patch(0, 0, 0.24, 0.24, 0.24))] });
      }
      const [w, h] = form === "cube" ? [0.07, 0.07] : [0.094, 0.044];
      return made([satin(block(w, h * 0.3, w, 0, top, 0, color, 0.008)), satin(block(w, h * 0.55, w, 0, top + h * 0.45, 0, color, 0.012)), matte(turned([[0, 0], [0.006, 0], [0.005, 0.0015], [0, 0.002]], w * 0.28, top + h - 0.0005, w * 0.28, BLACK, 16))], [[lit(block(w - 0.004, h * 0.2, w - 0.004, 0, top + h * 0.28, 0, WHITE, 0.004))]], { cast: [cast(patch(0, 0, 0.24, 0.24, 0.24))] });
    }
  }
}
