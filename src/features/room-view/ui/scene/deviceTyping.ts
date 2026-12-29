// What is under the hands: the keyboards, the keys of numbers, the mouse and the laptop.
import type { DeviceTools } from "./devices";
import { corners, type Keys, matte, metal, oval, put, range, satin, type Spot } from "./deviceShapes";
import type { Look } from "./looks";
import type { Part } from "./parts";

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
const SIXTY_FIVE: Keys = [[...SIXTY[0]!, 1], [...SIXTY[1]!, 1], [...SIXTY[2]!, 1], [2.25, ...ones(10), 1.75, 1, 1], [1.25, 1.25, 1.25, 6.25, 1, 1, 1, 1, 1, 1]];
const NUMBERS: Keys = [ones(4), ones(4), ones(4), ones(4), [2, 1, 1]];
/** What stands on the keys, row by row; a blank for one that says no letter. */
const LETTERS = [" 1234567890", " QWERTYUIOP", " ASDFGHJKL", " ZXCVBNM"];
const FULL_SAYS = ["", " 1234567890          ", " QWERTYUIOP      789", " ASDFGHJKL   456", " ZXCVBNM     123", "           0"];
const NUMBERS_SAYS = ["", "789", "456", "123", "0"];
const PITCH = 0.01905;

interface Board {
  rows: Keys;
  says: readonly string[];
  zones: number;
  color: number;
  key: number;
  /** Of the keys at the edges: return, shift and the like. */
  other: number;
  rim?: number;
  /** Room behind the keys. */
  far?: number;
  apart?: number;
}

/** A keyboard: a slim frame on its feet, the caps on their plate and the light that comes up between them. */
function board({ shapes, top, lit, patch, cast }: DeviceTools, { rows, says, zones, color, key, other, rim = 0.006, far = 0, apart = 0 }: Board) {
  const wide = Math.max(...rows.map((row) => row.reduce((sum, one) => sum + Math.abs(one), 0))) * PITCH;
  const deep = rows.length * PITCH + apart;
  const [w, d] = [wide + 2 * rim, deep + 2 * rim + far];
  const lean = 0.075;
  const lie = (part: Part, y: number, z = far / 2) => put(put(part, [0, y, z]), [0, top + 0.005 + (d / 2) * Math.sin(lean), 0], { tip: lean });
  const keys = shapes.laid(rows, PITCH, -wide / 2, -deep / 2, apart, says);
  const isOther = (one: (typeof keys)[number]) => one.wide > PITCH * 1.1 && one.wide < PITCH * 5;
  return {
    w,
    d,
    lie,
    body: [
      lie(satin(shapes.slab(corners(w, d, 0.006), 0.016, 0.003, color)), 0, 0),
      lie(matte(shapes.cells(keys, PITCH, 0.0162, 0x0c0d0f)), 0),
      ...shapes.caps(keys, PITCH, { h: 0.0078, slope: 0.0024, gap: 0.0014, sculpted: true }, (one) => (isOther(one) ? other : key)).map((part) => lie(matte(part), 0.0178)),
      ...[-1, 1].map((side) => put(matte(shapes.slab(corners(0.05, 0.008, 0.003), 0.012, 0.002, 0x101114)), [side * (w / 2 - 0.045), top, -d / 2 + 0.014])),
    ],
    zones: range(zones).map((i) => {
      const from = -wide / 2 + (wide * i) / zones;
      const own = keys.filter(({ x }) => x >= from && x < from + wide / zones);
      return [
        lie(lit(shapes.cells(own, PITCH, 0.0166, 0xffffff), 0.42), 0),
        lie(lit(shapes.legends(own, 0.0036, 0, 0.0026), 0.85), 0.0272),
      ];
    }),
    cast: range(3).map((i) => cast(patch((i - 1) * (w / 3), 0, w * 0.75, d + 0.06, 0.06), (i * zones) / 3, ((i + 1) * zones) / 3)),
  };
}

/** How the mouse's skin goes: `u` from its left edge over the top to its right one, `v` from its front to its back. */
function hand(u: number, v: number, out = 0): Spot {
  const [L, W] = [0.125, 0.064];
  const z = -Math.cos(Math.PI * v) * (L / 2);
  const t = z / (L / 2);
  const ends = (1 - Math.abs(t) ** (t < 0 ? 5 : 3)) ** (t < 0 ? 0.36 : 0.45);
  // Broad at the buttons and at the palm, and held between thumb and finger where it is narrow.
  const w = (W / 2) * (0.94 - 0.03 * Math.cos((t + 0.12) * 4.4) + 0.045 * Math.max(t, 0)) * ends;
  const h = (0.0395 - 0.0125 * Math.max(-(t - 0.18), 0) ** 1.9 - 0.02 * Math.max(t - 0.18, 0) ** 2.1) * Math.max(ends, 0) ** 0.5;
  const a = Math.PI * (1.08 - 1.16 * u);
  const [c, s] = [Math.cos(a), Math.sin(a)];
  const x = Math.sign(c) * Math.abs(c) ** 0.72 * w;
  const y = 0.0035 + (s < 0 ? s * 0.012 : s ** 0.8 * (h - 0.0035));
  const n = Math.hypot(c, Math.max(s, 0)) || 1;
  return [x + (out * c) / n, Math.max(y, 0.0008) + (out * Math.max(s, 0)) / n, z];
}

export function mouse({ shapes, top, pick, lit, patch, cast, made }: DeviceTools): Look {
  const shell = pick(0x202226, 0xe2e1dd, 0x34373d);
  const grip = pick(0x121316, 0x26282c, 0x15161a);
  /** A panel of the skin a hair over it, its edges turned down into the gap round it. */
  const panel = (u0: number, u1: number, v0: number, v1: number, color: number, out = 0.0011) =>
    put(
      satin(
        shapes.skin(16, 22, (u, v) => {
          // Two rows close to each edge keep its rounding to a hair.
          const share = (i: number, n: number, span: number) => (i <= 0 || i >= n ? Number(i > 0) : i === 1 ? 0 : i === n - 1 ? 1 : i === 2 ? 0.0009 / span : i === n - 2 ? 1 - 0.0009 / span : (i - 2) / (n - 4));
          const isEdge = u === 0 || u === 1 || v === 0 || v === 1;
          return hand(u0 + (u1 - u0) * share(Math.round(u * 16), 16, (u1 - u0) * 0.09), v0 + (v1 - v0) * share(Math.round(v * 22), 22, (v1 - v0) * 0.125), isEdge ? -0.0015 : out);
        }, color),
      ),
      [0, top, 0],
    );
  const at = (u: number, v: number, out: number): Spot => {
    const [x, y, z] = hand(u, v, out);
    return [x, y + top, z];
  };
  /** A narrow strip that lies on the skin. */
  const strip = (from: readonly [number, number], to: readonly [number, number], wide: number, out: number, thick: number, color: number) =>
    shapes.sweep(range(15).map((i) => at(from[0] + ((to[0] - from[0]) * i) / 14, from[1] + ((to[1] - from[1]) * i) / 14, out)), [0, 1, 0.001], () => [thick, wide], color, { round: 8, square: 3 });
  // It stands out of the slot between the buttons by a finger's hold.
  const [axle, away] = [top + hand(0.5, 0.33)[1] - 0.0066, hand(0.5, 0.33)[2]];
  const wheel = (r: number, wide: number, color: number) => put(shapes.solid(oval(r * 2, r * 2, 2, 28), [[0.0012, 0], [0, 0.0012], [0, wide - 0.0012], [0.0012, wide]], color), [-wide / 2, axle, away], { roll: -Math.PI / 2 });
  return made(
    [
      put(matte(shapes.skin(36, 40, (u, v) => hand(u, v), grip)), [0, top, 0]),
      put(matte(shapes.solid(oval(0.055, 0.112, 2.6, 28), [[0, 0], [0, 0.0012]], 0x0c0d0f)), [0, top, 0]),
      panel(0.17, 0.482, 0.05, 0.47, shell),
      panel(0.518, 0.83, 0.05, 0.47, shell),
      panel(0.17, 0.83, 0.476, 0.94, shell),
      // Between the buttons, before the wheel and behind it.
      satin(strip([0.5, 0.07], [0.5, 0.235], 0.0054, 0.0002, 0.002, grip)),
      satin(strip([0.5, 0.415], [0.5, 0.468], 0.0054, 0.0002, 0.002, grip)),
      matte(wheel(0.0118, 0.0074, 0x0f1012)),
      ...range(22).map((i) => {
        const a = (i / 22) * Math.PI * 2;
        return put(matte(shapes.slab(corners(0.0062, 0.0011, 0.0003, 1), 0.0006, 0.0002, 0x2b2d32, 1)), [0, axle + 0.0117 * Math.cos(a), away + 0.0117 * Math.sin(a)], { tip: a });
      }),
      satin(strip([0.5, 0.428], [0.5, 0.456], 0.0036, 0.0014, 0.0014, 0x4a4e56)),
      // The two under the thumb.
      ...([[0.36, 0.475], [0.495, 0.6]] as const).map(([a, b]) => satin(strip([0.115, a], [0.115, b], 0.006, 0.0008, 0.0026, shell))),
    ],
    [
      [lit(strip([0.055, 0.47], [0.075, 0.9], 0.0014, 0.0006, 0.0008, 0xffffff)), lit(strip([0.945, 0.47], [0.925, 0.9], 0.0014, 0.0006, 0.0008, 0xffffff))],
      [-1, 1].map((side) => lit(put(shapes.line(oval(0.0214, 0.0214, 2, 28), 0, 0.0011, 0, 0xffffff), [side * 0.0039, axle, away], { roll: (-side * Math.PI) / 2 }))),
    ],
    { cast: [cast(patch(0, 0.012, 0.11, 0.15, 0.07), 0, 1)] },
  );
}

export function keyboard(tools: DeviceTools): Look {
  const { shapes, top, pick, made } = tools;
  const pale = pick(false, false, true);
  const drawn = board(tools, { rows: FULL, says: FULL_SAYS, zones: 12, color: pick(0x24262b, 0x17181b, 0xc9cac9), key: pale ? 0xe9e7e1 : 0x2c2f35, other: pale ? 0xb9bcc0 : pick(0x2c2f35, 0x3f434b), far: 0.004, apart: 0.006 });
  const rest = pick(false, true);
  return made(
    [
      ...drawn.body,
      // A rest for the wrists, soft and lower than the keys.
      ...(rest ? [put(satin(shapes.slab(corners(drawn.w, 0.07, 0.01), 0.013, 0.006, 0x1c1d20, 4)), [0, top + 0.001, drawn.d / 2 + 0.037])] : []),
    ],
    drawn.zones,
    { cast: drawn.cast },
  );
}

export function keyboardCompact(tools: DeviceTools): Look {
  const { shapes, pick, made } = tools;
  const pale = pick(false, true);
  const drawn = board(tools, { rows: SIXTY_FIVE, says: LETTERS, zones: 8, color: pale ? 0xdfddd7 : pick(0x1d1f23, 0, 0x5b6068), key: pale ? 0xf0eee8 : pick(0x2c2f35, 0, 0x26282d), other: pale ? 0x8e97a3 : pick(0x3c4047, 0, 0x3a3d44), rim: 0.008 });
  const knob = pick(true, false);
  const [x, z] = [drawn.w / 2 - 0.0165, -drawn.d / 2 + 0.0175];
  return made([...drawn.body, ...(knob ? [drawn.lie(put(metal(shapes.solid(oval(0.0158, 0.0158, 2, 28), [[0, 0], [0, 0.0095], [0.0012, 0.0107]], 0x9a9ea5)), [x, 0, z]), 0.0178, 0)] : [])], drawn.zones, { cast: drawn.cast });
}

export function keypad(tools: DeviceTools): Look {
  const { pick, made } = tools;
  const pale = pick(false, true);
  const drawn = board(tools, { rows: NUMBERS, says: NUMBERS_SAYS, zones: 3, color: pale ? 0xdfddd7 : 0x1d1f23, key: pale ? 0xf0eee8 : 0x2c2f35, other: pale ? 0x8e97a3 : 0x3c4047, rim: 0.007 });
  return made(drawn.body, drawn.zones, { cast: drawn.cast });
}

/** A flat slab of aluminium and a thin lid. */
export function laptop({ k, shapes, top, pick, lit, patch, cast, made }: DeviceTools): Look {
  const metalled = pick(0x74777c, 0xc4c6c9);
  const [w, d, h] = [0.3125, 0.2212, 0.0108];
  const foot = 0.0022;
  const [pitch, rowsDeep] = [0.0187, 0.0187];
  const rows: Keys = [ones(14), [...ones(13), 1.5], [1.5, ...ones(12), 1], [1.8, ...ones(11), 1.7], [2.35, ...ones(10), 2.15], [1, 1, 1, 1.25, 5.25, 1.25, 1, 1, 1, 1]].map((row) => {
    const sum = row.reduce((all, one) => all + one, 0);
    return row.map((one) => (one * 14.5) / sum);
  });
  const wide = 14.5 * pitch;
  const deep = 6 * rowsDeep;
  const far = -d / 2 + 0.021;
  const deck = top + foot + h;
  const keys = shapes.laid(rows, pitch, -wide / 2, far, 0, ["", ...LETTERS]);
  const well = corners(wide + 0.0035, deep + 0.0035, 0.0045);
  const open = 0.33;
  const lid = (part: Part, y: number, z: number) => put(put(part, [0, y, z]), [0, deck + 0.0006, -d / 2 + 0.0035], { tip: -open });
  const upright = (part: Part) => put(part, [0, 0, 0], { tip: Math.PI / 2 });
  const tall = d - 0.004;
  const zones = 6;
  return made(
    [
      metal(put(shapes.slab(corners(w, d, 0.0115, 7), h, 0.0028, metalled, 4), [0, top + foot, 0])),
      // The foot of the case draws in underneath.
      ...[-1, 1].flatMap((x) => [-1, 1].map((z) => matte(put(shapes.solid(oval(0.017, 0.017, 2, 20), [[0.001, 0], [0, 0.0006], [0, foot + 0.001]], 0x0e0f11), [x * (w / 2 - 0.026), top, z * (d / 2 - 0.024)])))),
      matte(put(shapes.solid(well, [[0, 0], [0, 0.0003]], 0x08090a), [0, deck, far + deep / 2])),
      ...shapes.caps(keys, pitch, { h: 0.0011, slope: 0.0004, gap: 0.0027 }, () => 0x17181b).map((part) => matte(put(part, [0, deck + 0.0004, 0]))),
      // The grilles: fine rows of holes on both sides of the keys.
      ...[-1, 1].map((side) => {
        const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
        for (const [i, j] of range(7).flatMap((i) => range(52).map((j) => [i, j] as const))) {
          const [x, z, r] = [side * (wide / 2 + 0.0058 + i * 0.00155), far + 0.001 + (j + (i % 2) * 0.5) * (deep / 52.5), 0.00046];
          const at = position.length / 3;
          for (const [a, b] of [[-r, 0], [0, r], [r, 0], [0, -r]] as const) {
            position.push(x + a, deck + 0.00025, z + b);
            normal.push(0, 1, 0);
          }
          index.push(at, at + 1, at + 2, at, at + 2, at + 3);
        }
        return matte(k.surface(position, normal, index, 0x1a1b1d));
      }),
      // The pad: the same metal, with a hair of shade round it.
      ...[[0.13, 0.0805, 0.0003, 0x3a3c40], [0.1292, 0.0797, 0.00045, k.shade(metalled, 1.06)]].map(([a, b, y, tone]) => metal(put(shapes.solid(corners(a!, b!, 0.005), [[0, 0], [0, y!]], tone!), [0, deck, d / 2 - 0.0445]))),
      // The notch the lid is opened by.
      matte(put(shapes.slab(corners(0.036, 0.003, 0.0012), 0.0016, 0.0004, 0x33363a), [0, deck - 0.0012, d / 2 - 0.0011])),
      lid(metal(upright(put(shapes.slab(corners(w, tall, 0.0115, 7), 0.0042, 0.0018, metalled), [0, -0.0042, 0]))), tall / 2, 0),
      lid(satin(upright(shapes.solid(corners(w - 0.003, tall - 0.003, 0.0102, 7), [[0, 0], [0, 0.0004]], 0x060708))), tall / 2, 0),
      lid(satin(k.shaded(upright(shapes.solid(corners(w - 0.0115, tall - 0.0165, 0.005), [[0, 0], [0, 0.0002]], 0x1a2130)), (x, y) => 0.55 + 0.75 * Math.max(y / 0.2 + x / w, 0))), tall / 2 + 0.0015, 0.0005),
      lid(satin(upright(shapes.solid(corners(0.034, 0.0075, 0.0025), [[0, 0], [0, 0.0002]], 0x040405))), tall - 0.0092, 0.0008),
      matte(put(shapes.sweep([[-w * 0.4, 0, 0], [0, 0, 0], [w * 0.4, 0, 0]], [0, 0, 1], () => [0.0075, 0.0075], 0x101113, { round: 14 }), [0, deck - 0.0006, -d / 2 + 0.0036])),
    ],
    range(zones).map((i) => {
      const from = -wide / 2 + (wide * i) / zones;
      return [
        put(lit(shapes.solid(corners(wide / zones, deep, 0.0003, 1), [[0, 0], [0, 0.0001]], 0xffffff), 0.17), [from + wide / zones / 2, deck + 0.0004, far + deep / 2]),
        put(lit(shapes.legends(keys.filter(({ x }) => x >= from && x < from + wide / zones), 0.0042, 0), 0.62), [0, deck + 0.0017, 0]),
      ];
    }),
    { cast: [cast(patch(0, 0.02, 0.36, 0.28, 0.025))] },
  );
}
