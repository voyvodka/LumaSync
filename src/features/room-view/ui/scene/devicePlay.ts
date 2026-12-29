// What one plays on: the pad under the mouse, a gamepad, a wheel and the chair, and the small one nothing is known of.
import type { DeviceTools } from "./devices";
import { cloth, corners, matte, metal, oval, put, range, satin, type Spot, through, type Turn } from "./deviceShapes";
import type { Look } from "./looks";
import type { Part, Path } from "./parts";

/** A smooth closed line through `points`. */
function smooth(points: Path, steps = 4): Path {
  const n = points.length;
  return points.flatMap((p, i) => {
    const [a, b, c] = [points[(i + n - 1) % n]!, points[(i + 1) % n]!, points[(i + 2) % n]!];
    return range(steps).map((s) => {
      const t = s / steps;
      const mix = (k: 0 | 1) => 0.5 * (2 * p[k] + (b[k] - a[k]) * t + (2 * a[k] - 5 * p[k] + 4 * b[k] - c[k]) * t * t + (3 * p[k] - a[k] - 3 * b[k] + c[k]) * t ** 3);
      return [mix(0), mix(1)] as const;
    });
  });
}

export function mousePad({ shapes, top, pick, lit, patch, cast, made }: DeviceTools): Look {
  const [w, d] = [0.8, 0.32];
  const count = 14;
  const edge = corners(w, d, 0.016, 6);
  // Even steps along the edge, for its zones to be as long as one another.
  const closed = [...edge, edge[0]!];
  const lengths = closed.slice(1).map(([x, z], i) => Math.hypot(x - closed[i]![0], z - closed[i]![1]));
  const whole = lengths.reduce((sum, length) => sum + length, 0);
  const at = (share: number): readonly [number, number] => {
    let left = share * whole;
    const i = Math.max(lengths.findIndex((length) => (left -= length) <= 1e-9), 0);
    const t = 1 + left / (lengths[i] || 1);
    const [a, b] = [closed[i]!, closed[i + 1]!];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  return made(
    [
      cloth(put(shapes.slab(edge, 0.0038, 0.0014, pick(0x1b1c20, 0x23272f, 0x1d2224)), [0, top, 0])),
      // What it is plugged in by.
      satin(put(shapes.slab(corners(0.062, 0.022, 0.006), 0.0125, 0.003, 0x202226), [-w / 2 + 0.09, top, -d / 2 - 0.003])),
      matte(shapes.sweep([[-w / 2 + 0.09, top + 0.005, -d / 2 - 0.012], [-w / 2 + 0.088, top + 0.004, -d / 2 - 0.025], [-w / 2 + 0.075, top + 0.0025, -d / 2 - 0.04]], [0, 1, 0.1], () => [0.0042, 0.0042], 0x141518, { round: 8 })),
    ],
    range(count).map((i) => [lit(shapes.sweep(range(13).map((s) => at((i + s / 12) / count)).map(([x, z]) => [x, top + 0.0032, z] as const), [0, 1, 0], () => [0.0022, 0.0026], 0xffffff, { round: 8 }))]),
    { cast: range(count).map((i) => cast(patch(...at((i + 0.5) / count), 0.2, 0.09, 0.02), i, i + 1)) },
  );
}

export function gamepad({ shapes, top, pick, lit, patch, cast, made }: DeviceTools): Look {
  const color = pick(0x23252a, 0xe4e2dc, 0x2c3a52);
  const dark = 0x131417;
  const half: Path = [[0, -0.037], [0.026, -0.038], [0.049, -0.041], [0.067, -0.033], [0.0755, -0.01], [0.0795, 0.018], [0.079, 0.045], [0.07, 0.059], [0.057, 0.054], [0.0455, 0.036], [0.033, 0.0245], [0.015, 0.0215]];
  const outline = smooth([...half, [0, 0.021], ...half.slice(1).reverse().map(([x, z]) => [-x, z] as const)]);
  const base = top + 0.0215;
  // The horns go down to the table, the middle of it stays up.
  const droop = (x: number, z: number) => -0.0135 * Math.max(z / 0.055, 0) ** 1.5 * Math.min(Math.abs(x) / 0.05, 1);
  /** The case, cut across its width: each cut a full oval from its far edge to its near one. */
  const across = 0.0794;
  const edges = (x: number): readonly [number, number] => {
    const met = outline.flatMap(([a, z], i) => {
      const [b, end] = outline[(i + 1) % outline.length]!;
      return (a - x) * (b - x) <= 0 && a !== b ? [z + ((end - z) * (x - a)) / (b - a)] : [];
    });
    return [Math.min(...met), Math.max(...met)];
  };
  const cuts = range(49).map((i) => {
    const x = across * Math.sin((i / 48 - 0.5) * Math.PI);
    return [x, ...edges(x)] as const;
  });
  const bent = (v: number) => Math.sign(v) * Math.abs(v) ** 0.72;
  const shell = shapes.skin(28, 48, (u, v) => {
    const [x, far, near] = cuts[Math.round(v * 48)]!;
    const a = u * Math.PI * 2;
    const z = (far + near) / 2 + ((near - far) / 2) * bent(Math.cos(a));
    const horn = Math.min(Math.max((Math.abs(x) - 0.03) / 0.03, 0), 1);
    const full = (1 - Math.min(Math.abs(x) / across, 1) ** 7) ** 0.42;
    return [x, base + droop(x, z) + full * (Math.sin(a) > 0 ? 0.0165 - 0.001 * horn : 0.0135 + 0.003 * horn) * bent(Math.sin(a)), z];
  }, color);
  const face = base + 0.0163;
  const stick = (x: number, z: number): Part[] => [
    satin(put(shapes.solid(oval(0.0285, 0.0285, 2, 32), [[0, -0.003], [0, 0.0006], [0.001, 0.0014], [0.0028, 0.0012], [0.0036, -0.002]], dark, true), [x, face, z])),
    matte(put(shapes.solid(oval(0.0212, 0.0212, 2, 28), [[0, -0.003], [0.0022, 0.001], [0.0062, 0.0026]], 0x0c0d0f), [x, face, z])),
    matte(put(shapes.solid(oval(0.0098, 0.0098, 2, 20), [[0, 0.002], [0, 0.009]], 0x1a1b1e, true), [x, face, z])),
    matte(put(shapes.solid(oval(0.0176, 0.0176, 2, 32), [[0.0034, 0.0076], [0.0006, 0.0084], [0, 0.0098], [0.0004, 0.0112], [0.0014, 0.0118], [0.0028, 0.0116], [0.0042, 0.0104], [0.007, 0.0102]], 0x202226), [x, face, z])),
  ];
  const [sx, sz] = [0.0232, 0.0065];
  const [bx, bz] = [0.0465, -0.0165];
  const halo = (x: number) => lit(put(shapes.line(oval(0.0302, 0.0302, 2, 40), 0, 0.0011, 0.0009, 0xffffff), [x, face, sz]));
  const slot = (side: number): Path => [[side * 0.0215, -0.0315], [side * 0.0222, -0.021], [side * 0.0205, -0.011]];
  return made(
    [
      satin(shell),
      ...stick(-sx, sz),
      ...stick(sx, sz),
      // The pad in its middle and the small keys beside it.
      matte(put(shapes.slab(corners(0.0385, 0.0215, 0.004), 0.0022, 0.0007, dark), [0, face - 0.0008, -0.0215])),
      ...[-1, 1].map((side) => satin(put(shapes.slab(corners(0.0032, 0.0075, 0.0015, 3), 0.0022, 0.0006, 0x3a3d44), [side * 0.0277, face - 0.0006, -0.0285], { yaw: side * 0.12 }))),
      // The cross, in its dish.
      matte(put(shapes.solid(oval(0.0272, 0.0272, 2, 28), [[0, -0.003], [0.0008, 0.0004], [0.003, -0.0002]], dark), [-bx, face - 0.0004, bz])),
      ...[[0.0225, 0.0076], [0.0076, 0.0225]].map(([a, b]) => satin(put(shapes.slab(corners(a!, b!, 0.0014, 3), 0.0044, 0.001, 0x2c2f35), [-bx, face - 0.0006, bz]))),
      ...([[0, -1], [1, 0], [0, 1], [-1, 0]] as const).map(([x, z]) => satin(put(shapes.solid(oval(0.0098, 0.0098, 2, 22), [[0, -0.002], [0, 0.0022], [0.0008, 0.0032], [0.0024, 0.0037]], pick(0x3a3d44, 0x8d929a, 0x9fb0c8)), [bx + x * 0.0092, face, bz + z * 0.0092]))),
      // The shoulders over its far edge, and the triggers under them.
      ...[-1, 1].flatMap((side) => [
        satin(shapes.sweep(through([[side * 0.024, base + 0.0085, -0.0375], [side * 0.037, base + 0.009, -0.041], [side * 0.052, base + 0.0075, -0.0405], [side * 0.064, base + 0.0045, -0.034]]), [0, 0.2, 1], () => [0.011, 0.0095], dark, { square: 3, round: 14 })),
        satin(shapes.sweep(through([[side * 0.047, base + 0.001, -0.037], [side * 0.0475, base - 0.001, -0.0475], [side * 0.048, base - 0.0075, -0.0535], [side * 0.048, base - 0.0135, -0.0545]]), [1, 0, 0], (t) => [0.0235 - 0.004 * t, 0.0105 - 0.005 * t], dark, { square: 3, round: 14 })),
      ]),
    ],
    [[halo(-sx)], [-1, 1].map((side) => lit(shapes.sweep(slot(side).map(([x, z]) => [x, face + 0.0004, z] as const), [0, 1, 0], () => [0.0008, 0.0013], 0xffffff, { round: 8 }))), [halo(sx)]],
    { cast: [cast(patch(0, 0, 0.2, 0.16, 0.025))] },
  );
}

export function wheel({ shapes, top, pick, lit, patch, cast, made }: DeviceTools): Look {
  const [r, y, z] = [0.138, top + 0.178, 0.085];
  const accent = pick(0xb23a33, 0xd9b545, 0x3f77b4);
  // Its face to the driver, a little up.
  const face: Turn = { tip: Math.PI / 2 - 0.3 };
  const on = (part: Part, at: Spot = [0, 0, 0]) => put(put(part, at), [0, y, z], face);
  // Held at a quarter to three, thicker there, and straight at its foot.
  const run = (a: number, out = 0): Spot => {
    const [x, back] = [Math.cos(a) * (r + out), Math.sin(a) * (r + out)];
    return [x, 0, Math.min(back, 0.118 + out)];
  };
  const rim = shapes.skin(72, 14, (u, v) => {
    const a = u * Math.PI * 2;
    const b = v * Math.PI * 2;
    const grip = 1 + 0.13 * Math.exp(-((Math.sin(a) / 0.42) ** 2));
    const [x, , back] = run(a);
    return [x + Math.cos(a) * 0.0148 * grip * Math.cos(b), 0.0165 * grip * Math.sin(b), back + Math.sin(a) * 0.0148 * grip * Math.cos(b)];
  }, 0x17181b);
  const spoke = (a: number, wide: number) => {
    const end = run(a, -0.008);
    const dir: Spot = [end[0] / Math.hypot(end[0], end[2]), 0, end[2] / Math.hypot(end[0], end[2])];
    const side: Spot = [-dir[2], 0, dir[0]];
    const from: Spot = [dir[0] * 0.03, 0.005, dir[2] * 0.03];
    const mid: Spot = [(from[0] + end[0]) / 2, 0.003, (from[2] + end[2]) / 2];
    return [
      on(metal(shapes.sweep([from, mid, end], side, (t) => [wide * (1 - 0.25 * t), 0.0045], 0x8b9097, { square: 6, round: 16 }))),
      ...[-0.17, 0.17].map((off) =>
        on(matte(shapes.sweep([[mid[0] - dir[0] * 0.02 + side[0] * wide * off, 0.0058, mid[2] - dir[2] * 0.02 + side[2] * wide * off], [mid[0] + dir[0] * 0.022 + side[0] * wide * off, 0.0044, mid[2] + dir[2] * 0.022 + side[2] * wide * off]], side, () => [wide * 0.17, 0.0024], 0x0e0f11, { square: 5, round: 12 }))),
      ),
    ];
  };
  const count = 9;
  const buttons = [[-0.037, -0.017, 0x3f7fc4], [-0.041, 0.002, 0xe0c04a], [-0.036, 0.021, 0xd8d6d0], [0.037, -0.017, 0xc23b34], [0.041, 0.002, 0x4da568], [0.036, 0.021, 0xd8d6d0]] as const;
  return made(
    [
      // The motor's housing, the clamp under it, and the shaft.
      satin(put(shapes.slab(corners(0.205, 0.19, 0.035, 7), 0.135, 0.02, 0x23252a, 5), [0, top + 0.045, -0.06])),
      matte(put(shapes.solid(corners(0.15, 0.13, 0.02), [[0, 0], [0, 0.0006]], 0x131417), [0, top + 0.18, -0.065])),
      ...range(9).map((i) => satin(put(shapes.slab(corners(0.135, 0.0045, 0.002, 2), 0.0016, 0.0006, 0x2f3238), [0, top + 0.1804, -0.117 + i * 0.013]))),
      satin(put(shapes.slab(corners(0.13, 0.21, 0.014), 0.048, 0.006, 0x3a3d44), [0, top, -0.045])),
      metal(put(shapes.solid(oval(0.112, 0.112, 2, 40), [[0, 0], [0, 0.016], [0.003, 0.02], [0.02, 0.022]], 0x4a4e57), [0, top + 0.118, 0.022], face)),
      metal(shapes.sweep([[0, top + 0.12, 0.028], [0, y - 0.006, z - 0.006]], [1, 0, 0], () => [0.044, 0.044], 0x5a5e66, { round: 28 })),
      on(satin(rim)),
      // Leather sewn at the back of the rim's inside, and the mark at its top.
      on(matte(shapes.sweep(range(73).map((i) => run((i / 72) * Math.PI * 2, -0.0135)).map(([x, , back]) => [x, 0.0075, back] as const), [0, 1, 0], () => [0.0012, 0.0024], accent, { round: 6 }))),
      on(satin(shapes.sweep(range(5).map((i) => run(-Math.PI / 2 + (i - 2) * 0.035)), [0, 1, 0], () => [0.0342, 0.0306], accent, { round: 22 }))),
      ...spoke(0, 0.042),
      ...spoke(Math.PI, 0.042),
      ...spoke(Math.PI / 2, 0.05),
      // The paddles behind it.
      ...[-1, 1].map((side) => on(metal(put(shapes.slab(corners(0.06, 0.062, 0.012), 0.0032, 0.0012, 0x6d7178), [0, 0, 0], { roll: side * 0.12 })), [side * 0.078, -0.03, -0.008])),
      on(satin(shapes.solid(corners(0.112, 0.098, 0.04, 8), [[0.004, -0.012], [0, -0.007], [0, 0.007], [0.002, 0.0115], [0.0055, 0.013]], 0x1d1f23))),
      on(satin(shapes.solid(oval(0.036, 0.036, 2, 36), [[0, 0.012], [0, 0.0155], [0.0015, 0.0172], [0.005, 0.018]], 0x2c2f35)), [0, 0, 0.006]),
      on(satin(shapes.solid(corners(0.05, 0.013, 0.003), [[0, 0.0128], [0, 0.0136]], 0x07080a)), [0, 0, -0.03]),
      ...buttons.flatMap(([x, back, tone]) => [
        on(matte(shapes.solid(oval(0.0125, 0.0125, 2, 20), [[0, 0.0125], [0, 0.0142], [0.001, 0.0148]], 0x0f1012)), [x, 0, back]),
        on(satin(shapes.solid(oval(0.0092, 0.0092, 2, 18), [[0, 0.0145], [0, 0.0168], [0.001, 0.0178]], tone)), [x, 0, back]),
      ]),
    ],
    // The lamps that say when to change up, over the hub.
    range(count).map((i) => [on(lit(shapes.solid(corners(0.0042, 0.0022, 0.0008, 2), [[0, 0.0136], [0, 0.0144]], 0xffffff)), [(i - (count - 1) / 2) * 0.0072, 0, -0.0405 + Math.abs(i - 4) * 0.0004]), ...(i === 4 ? [on(lit(shapes.line(oval(0.0395, 0.0395, 2, 40), 0, 0.0013, 0.0134, 0xffffff)), [0, 0, 0.006])] : [])]),
    { at: [0, y, z], cast: [cast(patch(0, 0.09, 0.2, 0.14, 0.02))] },
  );
}

export function gamingChair({ shapes, top, pick, lit, made }: DeviceTools): Look {
  const leather = pick(0x1c1d20, 0x1c1d20, 0xd6d4ce);
  const inset = pick(0x2a2c31, 0x232428, 0x34373d);
  const accent = pick(0xa3352f, 0x3767a3, 0x8d929a);
  const seat = top + 0.435;
  // The back leans away from the desk about its foot. It is drawn lying, its front up.
  const back = (part: Part, out = 0): Part => put(put(put(part, [0, out, 0], { yaw: Math.PI }), [0, 0, 0], { tip: -Math.PI / 2 }), [0, seat + 0.075, 0.215], { tip: 0.17 });
  const side: Path = [[0.15, -0.8], [0.172, -0.755], [0.178, -0.7], [0.205, -0.655], [0.262, -0.6], [0.274, -0.53], [0.262, -0.42], [0.236, -0.27], [0.214, -0.12], [0.2, -0.01], [0.17, 0.02]];
  // Its foot is toward the seat: up the back is away on the plan it is drawn on.
  const outline = smooth([...side, ...[...side].reverse().map(([x, z]) => [-x, z] as const)], 3);
  const along = (from: number, to: number, inwards: number, high: number, x: number): Spot[] => smooth([...side, [0, 0.03], [-0.1, 0.03]], 3).slice(from, to).map(([a, b]) => [x * (a - inwards), high, b] as const);
  const pillow = (w: number, d: number, h: number, color: number) => shapes.slab(corners(w, d, Math.min(w, d) * 0.3, 6), h, h * 0.48, color, 5);
  /** A cushion sewn across in channels. */
  const channels = (w: number, d: number, rows: number, h: number, color: number) =>
    shapes.skin(12, rows * 8, (u, v) => {
      const edge = Math.min(1, Math.min(u, 1 - u) * 9, Math.min(v, 1 - v) * d * 14);
      return [(u - 0.5) * w, h * Math.sqrt(Math.max(edge, 0)) * (0.74 + 0.26 * Math.abs(Math.sin(v * rows * Math.PI)) ** 0.5), (v - 0.5) * d];
    }, color);
  const lay = (part: Part, at: Spot, turn: Turn = {}) => put(part, at, turn);
  return made(
    [
      // Five legs on their castors.
      ...range(5).flatMap((i) => {
        const a = (i / 5) * Math.PI * 2 + 0.3;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        const at = (far: number, high: number): Spot => [far * c, top + high, far * s];
        return [
          satin(shapes.sweep([at(0.02, 0.108), at(0.1, 0.104), at(0.2, 0.088), at(0.305, 0.07), at(0.325, 0.067)], [-s, 0, c], (t) => [0.058 - 0.026 * t, 0.036 - 0.014 * t], 0x202226, { square: 3, round: 14 })),
          metal(shapes.sweep([at(0.306, 0.07), at(0.306, 0.045)], [1, 0, 0], () => [0.011, 0.011], 0x8b9097, { round: 10 })),
          ...[-1, 1].map((half) => satin(put(shapes.solid(oval(0.056, 0.056, 2, 24), [[0.006, 0], [0.001, 0.003], [0, 0.008], [0, 0.014], [0.003, 0.018], [0.012, 0.0195]], 0x131417), [0.306 * c - s * half * 0.004, top + 0.028, 0.306 * s + c * half * 0.004], { tip: (half * Math.PI) / 2, yaw: -a }))),
          satin(put(shapes.slab(corners(0.05, 0.03, 0.012), 0.014, 0.006, 0x2c2f35), at(0.306, 0.046), { yaw: -a })),
        ];
      }),
      satin(put(shapes.solid(oval(0.1, 0.1, 2, 32), [[0.008, 0], [0, 0.006], [0, 0.03], [0.012, 0.042]], 0x202226), [0, top + 0.078, 0])),
      metal(shapes.sweep([[0, top + 0.1, 0], [0, seat - 0.07, 0]], [1, 0, 0], () => [0.03, 0.03], 0x9a9ea5, { round: 20 })),
      satin(shapes.sweep([[0, top + 0.12, 0], [0, top + 0.26, 0]], [1, 0, 0], () => [0.05, 0.05], 0x17181b, { round: 20 })),
      matte(put(shapes.slab(corners(0.2, 0.25, 0.02), 0.042, 0.008, 0x17181b), [0, seat - 0.075, 0.01])),
      metal(shapes.sweep([[0.09, seat - 0.05, -0.05], [0.19, seat - 0.055, -0.06], [0.26, seat - 0.05, -0.062]], [0, 0, 1], (t) => [0.011 + 0.008 * t, 0.009], 0x2f3238, { round: 10 })),
      // The seat: a firm shell, a sewn cushion and a raised side to each thigh.
      satin(lay(shapes.slab(corners(0.52, 0.52, 0.07, 7), 0.085, 0.034, leather, 5), [0, seat - 0.035, 0])),
      satin(lay(channels(0.34, 0.49, 5, 0.036, inset), [0, seat + 0.036, -0.008])),
      ...[-1, 1].flatMap((x) => [
        satin(shapes.sweep(through([[x * 0.2, seat + 0.03, -0.25], [x * 0.21, seat + 0.05, -0.19], [x * 0.215, seat + 0.062, -0.05], [x * 0.215, seat + 0.066, 0.1], [x * 0.205, seat + 0.05, 0.23]]), [1, 0.25 * x, 0], (t) => [0.096 * Math.min(1, 0.5 + 3 * Math.min(t, 1 - t)), 0.066 * Math.min(1, 0.45 + 3 * Math.min(t, 1 - t))], leather, { square: 2.4, round: 16 })),
        satin(shapes.sweep([[x * 0.172, seat + 0.06, -0.235], [x * 0.172, seat + 0.074, -0.1], [x * 0.172, seat + 0.076, 0.1], [x * 0.172, seat + 0.064, 0.22]], [1, 0, 0], () => [0.004, 0.004], accent, { round: 8 })),
      ]),
      // The back: its shell with wings, the sewn middle, the openings for a belt and two cushions.
      back(satin(shapes.slab(outline, 0.085, 0.032, leather, 5)), -0.045),
      // Its rear face, with a seam down each side.
      back(put(satin(shapes.solid(outline.map(([x, z]) => [-x, z] as const), [[0.03, 0], [0.034, 0.0012], [0.05, 0.0024]], leather)), [0, -0.0448, 0], { roll: Math.PI })),
      ...[-1, 1].map((x) => back(satin(shapes.sweep(through([[x * 0.15, -0.0474, -0.04], [x * 0.17, -0.0474, -0.25], [x * 0.2, -0.0474, -0.46], [x * 0.17, -0.0474, -0.57], [x * 0.1, -0.0474, -0.63]]), [1, 0, 0], () => [0.004, 0.003], accent, { round: 8 })))),
      back(satin(put(channels(0.29, 0.5, 6, 0.028, inset), [0, 0, -0.27])), 0.034),
      ...[-1, 1].flatMap((x) => [
        back(satin(shapes.sweep(through([[x * 0.165, 0.03, -0.02], [x * 0.19, 0.052, -0.13], [x * 0.215, 0.062, -0.28], [x * 0.228, 0.058, -0.42], [x * 0.225, 0.04, -0.54], [x * 0.2, 0.026, -0.62]]), [1, -0.35 * x, 0], (t) => [0.085 * Math.min(1, 0.45 + 3 * Math.min(t, 1 - t)), 0.055 * Math.min(1, 0.4 + 3 * Math.min(t, 1 - t))], leather, { square: 2.4, round: 16 }))),
        back(satin(shapes.sweep(through([[x * 0.148, 0.05, -0.03], [x * 0.152, 0.058, -0.2], [x * 0.16, 0.056, -0.4], [x * 0.162, 0.046, -0.53]]), [1, 0, 0], () => [0.004, 0.005], accent, { round: 8 }))),
        // Each opening goes through: dark within, a rim round it.
        ...[1, -1].flatMap((front) => [
          back(put(matte(shapes.solid(oval(0.082, 0.034, 2.6, 28), [[0, 0], [0, 0.0012]], 0x08090a)), [x * 0.106, front > 0 ? 0.0398 : -0.0474, -0.585], { tip: front > 0 ? 0 : Math.PI, yaw: x * 0.5 * front })),
          back(put(satin(shapes.solid(oval(0.094, 0.046, 2.6, 32), [[0, 0], [0.0004, 0.0035], [0.0025, 0.005], [0.005, 0.004], [0.006, 0.001]], accent, true)), [x * 0.106, front > 0 ? 0.0385 : -0.0465, -0.585], { tip: front > 0 ? 0 : Math.PI, yaw: x * 0.5 * front })),
        ]),
      ]),
      back(satin(put(pillow(0.27, 0.155, 0.075, inset), [0, 0, -0.705])), 0.032),
      back(satin(put(pillow(0.31, 0.19, 0.085, inset), [0, 0, -0.12])), 0.052),
      ...[-0.1, 0.1].map((x) => back(matte(shapes.sweep(through([[x, 0.075, -0.775], [x * 0.98, 0.06, -0.805], [x * 0.97, 0, -0.815], [x * 0.98, -0.048, -0.78], [x, -0.05, -0.68]]), [1, 0, 0], () => [0.022, 0.003], 0x131417, { square: 5, round: 10 })))),
      // The arms: a post that slides, and a soft top.
      ...[-1, 1].flatMap((x) => [
        satin(shapes.sweep(through([[x * 0.16, seat - 0.045, 0.04], [x * 0.27, seat - 0.045, 0.04], [x * 0.312, seat - 0.02, 0.04], [x * 0.318, seat + 0.04, 0.04]]), [0, 0, 1], () => [0.06, 0.014], 0x202226, { square: 4, round: 14 })),
        satin(shapes.sweep([[x * 0.318, seat + 0.005, 0.04], [x * 0.318, seat + 0.13, 0.04]], [0, 0, 1], () => [0.062, 0.032], 0x26282d, { square: 4, round: 18 })),
        metal(shapes.sweep([[x * 0.318, seat + 0.12, 0.04], [x * 0.318, seat + 0.19, 0.04]], [0, 0, 1], () => [0.046, 0.02], 0x6d7178, { square: 4, round: 16 })),
        satin(put(shapes.slab(corners(0.098, 0.262, 0.03, 7), 0.03, 0.012, 0x17181b, 4), [x * 0.318, seat + 0.187, -0.005])),
      ]),
    ],
    [-1, 1].map((x) => [back(lit(shapes.sweep(along(9, 27, -0.0012, 0, x), [0, 1, 0], () => [0.0045, 0.0045], 0xffffff, { round: 8 })))]),
    { at: [0, seat + 0.3, 0.2] },
  );
}

/** Nothing is known of it but that it lights: a small case with a belt of light. */
export function deskDevice({ shapes, top, pick, lit, patch, cast, made }: DeviceTools): Look {
  const color = pick(0x24262b, 0x4a4e57, 0xe0ded8);
  const outline = pick(corners(0.092, 0.092, 0.018, 7), oval(0.096, 0.096, 2, 48), corners(0.074, 0.074, 0.016, 7));
  const h = pick(0.036, 0.03, 0.062);
  const belt = 0.0095;
  return made(
    [
      satin(put(shapes.solid(outline, [[0.004, 0], [0.0015, 0.001], [0, 0.0035], [0, belt - 0.0004], [0.0016, belt]], color), [0, top, 0])),
      satin(put(shapes.solid(outline, [[0.0016, belt + 0.0014], [0, belt + 0.0018], [0, h - 0.008], [0.0008, h - 0.0045], [0.003, h - 0.0016], [0.0065, h - 0.0004], [0.01, h]], color), [0, top, 0])),
      matte(put(shapes.solid(oval(0.0088, 0.0088, 2, 24), [[0, 0], [0, 0.0006], [0.001, 0.001]], pick(0x4a4e57, 0x202226, 0x8d929a)), [0, top + h - 0.0002, 0.026])),
      matte(put(shapes.solid(corners(0.012, 0.005, 0.0018, 3), [[0, 0], [0, 0.0006]], 0x0a0b0c), [0, top + h * 0.55, -0.0368 - pick(0.009, 0.011, 0)], { tip: -Math.PI / 2 })),
    ],
    [[lit(put(shapes.solid(outline, [[0.0002, belt - 0.0004], [0.0002, belt + 0.0018]], 0xffffff, true), [0, top, 0]))]],
    { cast: [cast(patch(0, 0, 0.15, 0.15, 0.05))] },
  );
}
