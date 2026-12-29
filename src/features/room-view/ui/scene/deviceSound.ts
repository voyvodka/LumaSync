// What is worn, heard and spoken into.
import type { DeviceTools } from "./devices";
import { circle, cloth, corners, matte, metal, oval, put, range, satin, type Spot, through } from "./deviceShapes";
import type { Look } from "./looks";
import type { Part, Path } from "./parts";

/**
 * A headset as it is worn, its cups' feet at 0 and its front at +z: a shell, a cushion and a fork for each ear, a sprung band
 * and a soft one under it. `low`: how far down the microphone is turned.
 */
function headset({ shapes, pick, lit }: DeviceTools, low: number): { body: Part[]; left: Part[]; right: Part[] } {
  const shell = pick(0x23252a, 0xe7e5df, 0x2f3a4d);
  const dark = pick(0x15161a, 0x3a3d43, 0x1a1c21);
  const leather = pick(0x1a1b1e, 0x9b9da1, 0x202227);
  const [tall, broad, middle] = [0.1, 0.082, 0.052];
  const cup = oval(tall, broad, 2.5, 44);
  /** What is drawn lying, x up along the ear and y outward, stood at one ear. They lean in to the head at their feet. */
  const ear = (side: number, part: Part, out: number): Part => {
    part.geometry.rotateZ(-side * (Math.PI / 2));
    return put(put(part, [0, 0, 0], { roll: -side * 0.07 }), [side * out, middle, 0]);
  };
  const ears = [-1, 1].flatMap((side) => {
    const inner = 0.062;
    return [
      // The cushion: a full, soft ring, with cloth over the speaker inside it.
      ear(side, satin(shapes.solid(cup, [[0.026, 0.004], [0.021, 0.0005], [0.013, -0.001], [0.006, 0.0015], [0.0025, 0.007], [0.0025, 0.0125], [0.006, 0.017], [0.012, 0.0205]].map(([a, b]) => [a!, b!] as const), leather, true)), inner),
      ear(side, cloth(put(shapes.solid(cup, [[0.0245, 0], [0.0245, 0.0004]], 0x101114), [0, 0.0062, 0], { tip: Math.PI })), inner),
      // The shell: straight at the seam, then a long soft shoulder to a flat face.
      ear(side, matte(shapes.solid(cup, [[0.014, 0.0155], [0.004, 0.0165], [0.0025, 0.0185], [0.0025, 0.0205], [0.004, 0.0215]], dark, true)), inner),
      ear(side, satin(shapes.solid(cup, [[0.002, 0.0205], [0.0003, 0.0225], [0, 0.0265], [0.0007, 0.0315], [0.0028, 0.0362], [0.0068, 0.0398], [0.012, 0.0416], [0.0145, 0.0418], [0.0152, 0.0408], [0.0176, 0.0408], [0.0182, 0.0418], [0.0225, 0.0424]], shell)), inner),
      // The fork: it holds the cup by its two sides, from the band's foot.
      ...[-1, 1].map((z) =>
        satin(shapes.sweep(through([[side * 0.0835, middle + 0.066, z * 0.003], [side * 0.0865, middle + 0.0605, z * 0.018], [side * 0.0885, middle + 0.047, z * 0.0335], [side * 0.0895, middle + 0.028, z * 0.0415], [side * 0.0895, middle + 0.008, z * 0.0432], [side * 0.0895, middle - 0.001, z * 0.0432]], 4), [0, 0.5, 1], () => [0.0085, 0.0052], dark, { square: 3.4, round: 12 })),
      ),
      ...[-1, 1].map((z) => metal(put(shapes.solid(oval(0.0125, 0.0125, 2, 20), [[0, 0], [0, 0.0032], [0.001, 0.004]], 0x8b9097), [side * 0.0895, middle, z * 0.0425], { tip: (z * Math.PI) / 2 }))),
      // The slider the band is lengthened by.
      metal(shapes.sweep([[side * 0.0838, middle + 0.06, 0], [side * 0.0835, middle + 0.082, 0], [side * 0.081, middle + 0.097, 0]], [0, 0, 1], () => [0.017, 0.0028], 0x8b9097, { square: 4, round: 12 })),
    ];
  });
  const [rx, ry, foot] = [0.0815, 0.062, middle + 0.088];
  const arch = (from: number, to: number, inset: number, steps: number): Spot[] => circle(1, from, to, steps).map(([c, s]) => [c * (rx - inset), foot + s * (ry - inset), 0] as const);
  const band = [
    satin(shapes.sweep([[rx + 0.0015, foot - 0.02, 0], [rx + 0.0008, foot - 0.01, 0], ...arch(0, Math.PI, 0, 34), [-rx - 0.0008, foot - 0.01, 0], [-rx - 0.0015, foot - 0.02, 0]], [0, 0, 1], (t) => [0.025 + 0.011 * Math.sin(Math.PI * t) ** 0.7, 0.0052], shell, { square: 3.2, round: 16 })),
    // The soft one: fuller in the middle, with stitches that draw it in.
    satin(shapes.sweep(arch(0.42, Math.PI - 0.42, 0.0085, 40), [0, 0, 1], (t) => {
      const end = Math.min(1, Math.sin(Math.PI * t) * 3.4) ** 0.5;
      const stitch = 1 - 0.1 * Math.max(0, Math.cos(t * Math.PI * 14)) ** 6;
      return [0.031 * (0.6 + 0.4 * end) * stitch, 0.0145 * (0.35 + 0.65 * end) * stitch];
    }, leather, { square: 2.7, round: 16 })),
  ];
  // The microphone goes round from the left ear to the mouth.
  const [bx, by] = [-0.093, middle - 0.012];
  const bend = (t: number): Spot => {
    const reach = 0.108 * t;
    const down = low * t;
    return [bx + 0.05 * t ** 2.6, by - reach * Math.sin(down), 0.026 + reach * Math.cos(down)];
  };
  const mic = [
    satin(put(shapes.solid(oval(0.019, 0.019, 2, 24), [[0, 0], [0, 0.005], [0.0015, 0.0065]], dark), [bx + 0.0035, by, 0.026], { roll: Math.PI / 2 })),
    matte(shapes.sweep(range(19).map((i) => bend(i / 18)), [0, 1, 0], (t) => [0.0044 + 0.0012 * (1 - t), 0.0044 + 0.0012 * (1 - t)], dark, { round: 10 })),
    cloth(shapes.sweep(range(17).map((i) => bend(1.04 - 0.115 * Math.cos((i / 16) * Math.PI))), [0, 1, 0], (t) => {
      const r = 0.0125 * Math.sin(Math.PI * Math.min(Math.max(t, 0.012), 0.988)) ** 0.55;
      return [r, r];
    }, 0x17181b, { round: 14 })),
  ];
  const ring = (side: number) => [ear(side, lit(shapes.line(cup, 0.0152, 0.0024, 0.0413, 0xffffff)), 0.062)];
  return { body: [...ears, ...band, ...mic], left: ring(-1), right: ring(1) };
}

/** Put down as one puts it down: on its back, the band away from who sits there. */
export function headsetLying(tools: DeviceTools): Look {
  const { top, patch, cast, made } = tools;
  const { body, left, right } = headset(tools, 1.42);
  // As far as its band lies on the desk behind its cups.
  const tip = -1.72;
  const lay = (part: Part) => put(put(part, [0, -0.052, 0]), [0, top + 0.0425, 0.045], { tip });
  return made(body.map(lay), [left.map(lay), right.map(lay)], { cast: [-1, 1].map((side, i) => cast(patch(side * 0.118, 0.045, 0.08, 0.12, 0.045), i, i + 1)) });
}

export function headsetStand(tools: DeviceTools): Look {
  const { shapes, top, pick, lit, patch, cast, made } = tools;
  const foot: Path = pick(oval(0.125, 0.125, 2, 48), corners(0.13, 0.115, 0.014));
  const tone = pick(0x1b1c20, 0x2a2c31, 0x8b9097);
  const { body, left, right } = headset(tools, 0.85);
  const hang = 0.075;
  const lift = (part: Part) => put(part, [0, top + hang, 0]);
  const saddle = top + hang + 0.188;
  return made(
    [
      ...body.map(lift),
      satin(put(shapes.solid(foot, [[0.002, 0], [0.002, 0.0025], [0.0005, 0.0035], [0, 0.005], [0, 0.011], [0.0012, 0.0136], [0.004, 0.0145]], tone), [0, top, 0])),
      metal(shapes.sweep([[0, top + 0.012, -0.012], [0, top + 0.14, -0.012], [0, saddle - 0.012, -0.012]], [1, 0, 0], () => [0.02, 0.011], pick(0x8b9097, 0x2f3238), { square: 4, round: 16 })),
      // Where the band lies, bent as it is.
      satin(shapes.sweep(circle(1, 0.95, Math.PI - 0.95, 16).map(([c, s]) => [c * 0.06, saddle - 0.0545 + s * 0.046, 0] as const), [0, 0, 1], () => [0.034, 0.007], tone, { square: 4, round: 14 })),
    ],
    [left.map(lift), [put(lit(shapes.line(foot, -0.0002, 0.0018, 0.0036, 0xffffff), 0.8), [0, top, 0])], right.map(lift)],
    { at: [0, top + 0.12, 0], cast: [cast(patch(0, 0, 0.18, 0.18, 0.05), 1, 2)] },
  );
}

/** A pair at both sides of the screen, turned in to who listens. */
export function speakers({ shapes, top, pick, lit, patch, cast, made }: DeviceTools, apart: number): Look {
  const tall = pick(false, true);
  const pale = pick(false, false, true);
  const [w, h, d] = tall ? [0.082, 0.245, 0.1] : [0.112, 0.192, 0.13];
  const foot = 0.006;
  const r = tall ? 0.031 : 0.0435;
  const low = foot + h * (tall ? 0.27 : 0.355);
  const high = foot + h * (tall ? 0.8 : 0.775);
  const cones = tall ? [low, low + 0.074] : [low];
  const face = d / 2;
  const front = (part: Part, y: number, z = face) => put(part, [0, y, z], { tip: Math.PI / 2 });
  const cone = (y: number): Part[] => [
    satin(front(shapes.solid(oval(r * 2.2, r * 2.2, 2, 40), [[0, 0], [0, 0.0016], [0.0012, 0.0024], [r * 0.09, 0.0024], [r * 0.1, 0.0008]], 0x1b1c1f, true), y)),
    // A rubber surround, the cone that falls in to its cap.
    satin(front(shapes.solid(oval(r * 2, r * 2, 2, 40), [[0, 0.0006], [0.0012, 0.0034], [0.0036, 0.0046], [0.006, 0.0036], [0.0074, 0.0008]], 0x0d0e10, true), y)),
    matte(front(shapes.solid(oval(r * 2, r * 2, 2, 40), [[0.0074, 0.001], [r * 0.7, -0.0075]], pale ? 0xc9c5ba : 0x34373d, true), y, face + 0.0022)),
    satin(front(shapes.solid(oval(r * 0.72, r * 0.72, 2, 28), [[0, -0.0052], [0.0012, -0.0014], [0.0045, 0.0014], [0.01, 0.0024]], 0x1c1d20), y)),
  ];
  const box = (): Part[] => [
    satin(put(shapes.slab(corners(w, d, 0.014, 6), h, 0.007, pale ? 0xe3e1da : pick(0x222429, 0x2a2d33)), [0, foot, 0])),
    matte(front(shapes.solid(corners(w - 0.014, h - 0.014, 0.01), [[0, 0], [0, 0.0006]], 0x141518), foot + h / 2)),
    ...cones.flatMap(cone),
    // The high one: a small dome in a dish.
    satin(front(shapes.solid(oval(0.036, 0.036, 2, 32), [[0, 0], [0.0008, 0.0016], [0.0022, 0.0018], [0.0095, 0.0004]], 0x202226, true), high)),
    metal(front(shapes.solid(oval(0.0175, 0.0175, 2, 24), [[0, 0.0002], [0.0009, 0.0026], [0.0035, 0.0046], [0.0062, 0.0053]], 0x8b9097), high)),
    ...[-1, 1].flatMap((x) => [-1, 1].map((z) => matte(put(shapes.solid(oval(0.012, 0.012, 2, 14), [[0.001, 0], [0, 0.001], [0, foot + 0.001]], 0x0e0f11), [x * (w / 2 - 0.016), 0, z * (d / 2 - 0.018)])))),
  ];
  const ring = (y: number) => lit(front(shapes.line(oval(r * 2.2, r * 2.2, 2, 48), -0.0002, 0.0019, 0.0012, 0xffffff), y, face + 0.0014));
  const knob = [satin(put(shapes.solid(oval(0.0155, 0.0155, 2, 24), [[0, 0], [0, 0.0075], [0.001, 0.0085]], 0x3a3d44), [w / 2 - 0.02, foot + 0.018, face], { tip: Math.PI / 2 }))];
  const sides = [-1, 1].map((side) => ({ at: [side * apart, top, 0] as const, turn: { yaw: -side * 0.24 }, side }));
  return made(
    sides.flatMap(({ at, turn, side }) => [...box(), ...(side > 0 ? knob : [])].map((part) => put(part, at, turn))),
    sides.map(({ at, turn }) => cones.map(ring).map((part) => put(part, at, turn))),
    {
      apart: sides.map(({ at }) => ({ at: [at[0], top + h / 2, 0], half: [w / 2 + 0.012, h / 2 + 0.004, d / 2 + 0.012] })),
      cast: sides.map(({ at }, i) => cast(patch(at[0] - Math.sign(at[0]) * 0.02, 0.085, 0.2, 0.16, 0.04), i, i + 1)),
    },
  );
}

export function microphone({ shapes, top, pick, lit, patch, cast, made }: DeviceTools): Look {
  const tone = pick(0x1d1e22, 0xe2e0da, 0x4a4e57);
  const trim = pick(0x8b9097, 0x9a9ea5, 0x23252a);
  const mesh = pick(0x33363c, 0xa9adb3, 0xa3a7ad);
  const r = 0.0262;
  const foot = top + 0.088;
  const round = (at: number, w: number, profile: Path, color: number, steps = 40) => put(shapes.solid(oval(w, w, 2, steps), profile, color), [0, at, 0]);
  const [low, high] = [foot + 0.095, foot + 0.152];
  const dome = range(7).map((i) => {
    const a = (i / 6) * (Math.PI / 2);
    return [r * (1 - Math.cos(a)), high - low + 0.017 * Math.sin(a)] as const;
  });
  return made(
    [
      satin(round(top, 0.118, [[0.002, 0], [0.0006, 0.0015], [0, 0.004], [0, 0.0085], [0.0012, 0.011], [0.0045, 0.0125], [0.03, 0.0135]], tone, 48)),
      metal(round(top + 0.013, 0.022, [[0, 0], [0, 0.004], [0.004, 0.007], [0.0045, 0.045]], trim, 28)),
      // The fork it swings in, and the screws at its sides.
      metal(shapes.sweep([[-0.0385, foot + 0.066, 0], [-0.0385, foot + 0.02, 0], ...circle(0.0385, Math.PI, Math.PI * 2, 18, 0, 0).map(([x, y]) => [x, foot + 0.006 + y * 0.92, 0] as const), [0.0385, foot + 0.02, 0], [0.0385, foot + 0.066, 0]], [0, 0, 1], () => [0.017, 0.0044], trim, { square: 3.5, round: 14 })),
      ...[-1, 1].map((side) => metal(put(shapes.solid(oval(0.021, 0.021, 2, 24), [[0, 0], [0, 0.007], [0.0014, 0.0085]], mesh), [side * 0.0395, foot + 0.057, 0], { roll: (-side * Math.PI) / 2 }))),
      // The body, a knob on its front, and the head under its grille.
      satin(round(foot - 0.006, r * 2, [[0.007, 0], [0.0025, 0.0015], [0, 0.0055], [0, 0.0925]], tone)),
      metal(put(shapes.solid(oval(0.0185, 0.0185, 2, 28), [[0, 0], [0, 0.005], [0.0012, 0.0066]], trim), [0, foot + 0.036, r - 0.0012], { tip: Math.PI / 2 })),
      matte(put(shapes.solid(oval(0.0062, 0.0062, 2, 18), [[0, 0], [0, 0.0014]], 0x0f1012), [0, foot + 0.061, r - 0.0004], { tip: Math.PI / 2 })),
      satin(round(foot + 0.0865, r * 2 + 0.0024, [[0.0012, 0], [0, 0.001], [0, 0.0032], [0.0012, 0.0042]], trim)),
      matte(round(low - 0.002, r * 2, [[0.0016, 0], ...dome.map(([a, y]) => [a + 0.0016 * (1 - a / r), y] as const)], 0x111214)),
      ...range(19).map((i) => metal(round(low + 0.0005 + i * 0.003, r * 2, [[0.0014, 0], [0, 0.0004], [0, 0.0009], [0.0014, 0.0013]], mesh, 32))),
      ...range(28).map((i) => {
        const a = (i / 28) * Math.PI * 2;
        return metal(shapes.sweep([[Math.cos(a) * (r - 0.0004), low, Math.sin(a) * (r - 0.0004)], ...dome.map(([inset, y]) => [Math.cos(a) * (r - inset - 0.0002), low + y, Math.sin(a) * (r - inset - 0.0002)] as const)], [-Math.sin(a), 0, Math.cos(a)], () => [0.001, 0.001], mesh, { round: 4 }));
      }),
      metal(round(high + 0.0155, 0.017, [[0.001, 0], [0, 0.001], [0.002, 0.0024]], trim, 24)),
    ],
    [[lit(round(foot + 0.0905, r * 2 + 0.0008, [[0, 0], [0, 0.0024]], 0xffffff))], [lit(round(top + 0.0015, 0.1182, [[0, 0.003], [0, 0.0046]], 0xffffff, 48), 0.8)]],
    { at: [0, foot + 0.1, 0], cast: [cast(patch(0, 0, 0.17, 0.17, 0.045), 1, 2)] },
  );
}
