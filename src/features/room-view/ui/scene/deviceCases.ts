// The computers: a tower with a glass side, and a case that is glass round a corner.
import type { DeviceTools } from "./devices";
import { clear, corners, matte, metal, oval, put, range, satin, type Spot, type Turn } from "./deviceShapes";
import type { Look } from "./looks";
import type { Part } from "./parts";

const BOARD = 0x1b1e23;

/** What a computer has in it, on a board that stands at `x`, its face to +x. `z` is the board's middle, `y` its foot. */
function inside({ k, shapes, lit }: DeviceTools, x: number, y: number, z: number, pale: boolean): { body: Part[]; sticks: Part[]; card: Part[]; cooler: Part[] } {
  const { block } = k;
  const tone = pale ? 0xd9d8d3 : 0x2a2c31;
  const [wide, tall] = [0.244, 0.3];
  const fan = shapes.fan(0.12, tone, pale ? 0xf0efea : 0x565b64);
  const cool = (part: Part) => put(part, [x + 0.118, y + 0.226, z - 0.03], { roll: -Math.PI / 2 });
  const slot = y + 0.128;
  return {
    body: [
      satin(block(0.0025, tall, wide, x, y, z, BOARD, 0.001)),
      // Its shields, sockets and coolers.
      satin(block(0.022, 0.15, 0.036, x + 0.012, y + 0.138, z - 0.098, tone, 0.006)),
      satin(block(0.018, 0.026, 0.11, x + 0.01, y + 0.27, z - 0.02, tone, 0.005)),
      satin(block(0.008, 0.05, 0.08, x + 0.005, y + 0.02, z + 0.06, tone, 0.003)),
      satin(block(0.007, 0.022, 0.09, x + 0.005, y + 0.083, z - 0.02, tone, 0.003)),
      ...range(4).map((i) => satin(block(0.042, 0.135, 0.0062, x + 0.023, y + 0.152, z + 0.052 + i * 0.0105, tone, 0.001))),
      // The cooler: a stack of thin fins with its fan before it.
      ...range(13).map((i) => metal(block(0.092, 0.0016, 0.088, x + 0.06, y + 0.17 + i * 0.0085, z - 0.03, 0xa3a7ad, 0))),
      ...[-0.024, 0.024].map((at) => metal(k.bar([x + 0.012, y + 0.18, z - 0.03 + at], [x + 0.1, y + 0.28, z - 0.03 + at], 0.003, 0.003, 0xa9744f, 8))),
      ...fan.body.map(cool),
      // The graphics card, on its edge toward the glass: a plate over it and three fans under it.
      satin(put(shapes.slab(corners(0.112, 0.275, 0.006), 0.034, 0.005, tone), [x + 0.066, slot - 0.036, z + 0.012])),
      metal(put(shapes.slab(corners(0.112, 0.268, 0.004), 0.0022, 0.0006, pale ? 0xc9cac8 : 0x3f434b), [x + 0.066, slot, z + 0.012])),
      ...[-0.084, 0, 0.084].flatMap((at) => [
        matte(put(shapes.solid(oval(0.076, 0.076, 2, 28), [[0, 0], [0, 0.0008]], 0x0d0e10), [x + 0.066, slot - 0.0362, z + 0.012 + at], { tip: Math.PI })),
        ...range(9).map((b) => satin(put(block(0.0275, 0.0009, 0.012, 0.0205, 0, 0, 0x4a4e56, 0), [x + 0.066, slot - 0.0385, z + 0.012 + at], { tip: 0.35, yaw: (b / 9) * Math.PI * 2 }))),
      ]),
      ...range(3).map((i) => matte(k.bar([x + 0.1, slot + 0.004, z + 0.04 + i * 0.008], [x + 0.03, y - 0.004, z + 0.105 + i * 0.006], 0.0028, 0.0028, 0x131417, 8))),
    ],
    sticks: range(4).map((i) => lit(put(block(0.0018, 0.13, 0.0036, 0, 0, 0, 0xffffff, 0), [x + 0.0448, y + 0.1545, z + 0.052 + i * 0.0105]), 0.7)),
    card: [lit(put(block(0.0008, 0.0022, 0.12, 0, 0, 0, 0xffffff, 0), [x + 0.1224, slot - 0.012, z + 0.03]), 0.9)],
    cooler: [cool(lit(fan.glow))],
  };
}

const HALF = Math.PI / 2;

export function pcTower(tools: DeviceTools): Look {
  const { k, shapes, top, pick, lit, patch, cast, made } = tools;
  const { block } = k;
  const [w, h, d, foot] = [0.215, 0.445, 0.425, 0.018];
  const pale = pick(false, false, true);
  const tone = pale ? 0xe3e2dd : pick(0x212328, 0x34383f);
  const well = pale ? 0xc9c8c3 : 0x141518;
  const base = top + foot;
  // Its glass is at its right, which is the side one sees it from.
  const [x, z] = [w / 2, d / 2];
  const guts = inside(tools, -x + 0.028, base + 0.115, -0.035, pale);
  const fans = range(3).map((i) => {
    const one = shapes.fan(0.12, pale ? 0xdfded9 : 0x17181b, pale ? 0xf3f2ee : 0x5a5f69);
    const stand = (part: Part) => put(part, [-0.002, base + 0.075 + i * 0.1255, z - 0.036], { tip: HALF });
    return { body: one.body.map(stand), glow: stand(lit(one.glow, 0.9)) };
  });
  const rear = shapes.fan(0.12, pale ? 0xdfded9 : 0x17181b, pale ? 0xf3f2ee : 0x5a5f69);
  const back = (part: Part) => put(part, [0.01, base + 0.345, -z + 0.03], { tip: HALF });
  const mesh = pick(false, true);
  return made(
    [
      // The steel: a roof with a grille, a floor, a back and the far side.
      satin(put(shapes.slab(corners(w, d - 0.012, 0.006), 0.014, 0.004, tone), [0, base + h - 0.014, -0.006])),
      matte(put(shapes.solid(corners(w - 0.06, d - 0.12, 0.012), [[0, 0], [0, 0.0006]], well), [0, base + h, -0.02])),
      ...range(24).map((i) => satin(block(w - 0.064, 0.0012, 0.004, 0, base + h + 0.0004, -0.02 - (d - 0.13) / 2 + (i + 0.5) * ((d - 0.13) / 24), tone, 0))),
      satin(put(shapes.slab(corners(w, d - 0.012, 0.006), 0.012, 0.003, tone), [0, base, -0.006])),
      satin(block(0.0025, h - 0.02, d - 0.03, -x + 0.002, base + 0.01, -0.006, tone, 0.001)),
      matte(block(w - 0.006, h - 0.02, 0.0025, 0, base + 0.01, -z + 0.012, well, 0.001)),
      matte(block(0.002, h - 0.024, d - 0.04, -x + 0.012, base + 0.012, -0.004, well, 0)),
      // The shroud over the power supply.
      satin(block(w - 0.012, 0.092, d - 0.05, -0.002, base + 0.012, -0.012, pale ? 0xd9d8d3 : 0x1b1c20, 0.003)),
      ...range(11).map((i) => matte(block(0.0006, 0.034, 0.0045, x - 0.0078, base + 0.042, -0.15 + i * 0.011, 0x0c0d0f, 0))),
      ...guts.body,
      ...fans.flatMap((one) => one.body),
      ...rear.body.map(back),
      // The glass and the screws at its corners.
      clear(put(block(0.004, h - 0.022, d - 0.022, 0, 0, 0, 0x9fb0bd, 0.001), [x - 0.002, base + 0.011, -0.006])),
      ...[-1, 1].flatMap((a) => [0, 1].map((b) => metal(put(shapes.solid(oval(0.011, 0.011, 2, 20), [[0, 0], [0, 0.003], [0.001, 0.004]], 0x9a9ea5), [x, base + 0.026 + b * (h - 0.052), -0.006 + a * (d / 2 - 0.026)], { roll: -HALF })))),
      ...[-1, 1].map((a) => satin(block(0.005, h - 0.014, 0.012, x - 0.0025, base + 0.007, -0.006 + a * (d / 2 - 0.012), tone, 0.002))),
      // The front: a frame that stands off the case, and behind it glass or bars, the fans to be seen through both.
      ...[-1, 1].map((side) => satin(block(0.0135, h - 0.006, 0.03, side * (x - 0.00675), base + 0.003, z - 0.015, tone, 0.004))),
      ...[0, 1].map((up) => satin(block(w, up ? 0.018 : 0.012, 0.03, 0, up ? base + h - 0.021 : base + 0.003, z - 0.015, tone, 0.004))),
      ...(mesh
        ? range(17).map((i) => satin(block(0.0042, h - 0.036, 0.01, -x + 0.0195 + i * ((w - 0.039) / 16), base + 0.016, z - 0.007, tone, 0.0015)))
        : [clear(put(block(w - 0.026, h - 0.034, 0.003, 0, 0, 0, 0x9fb0bd, 0.001), [0, base + 0.015, z - 0.0035]))]),
      // The button and the sockets, on the roof before the grille.
      metal(put(shapes.solid(oval(0.012, 0.012, 2, 24), [[0, 0], [0, 0.0016], [0.0008, 0.0022]], 0x9a9ea5), [x - 0.026, base + h, z - 0.034])),
      ...[0.05, 0.068, 0.082].map((at) => matte(put(shapes.solid(corners(0.011, 0.005, 0.0014, 2), [[0, 0], [0, 0.0005]], 0x0a0b0c), [x - at, base + h, z - 0.034]))),
      ...[-1, 1].flatMap((a) => [-1, 1].map((b) => matte(put(shapes.solid(corners(0.034, 0.05, 0.008), [[0.003, 0], [0.002, 0.004], [0, foot]], 0x131417), [a * (x - 0.032), top, b * (z - 0.06)])))),
    ],
    [...fans.map((one) => [one.glow]), guts.sticks, [...guts.card, ...guts.cooler], [back(lit(rear.glow, 0.9))]],
    { at: [0, base + h / 2, 0], cast: [cast(patch(0, z + 0.05, 0.3, 0.18, 0.045), 0, 3), cast(patch(x + 0.05, -0.01, 0.18, 0.42, 0.03), 3, 6)] },
  );
}

export function pcShowcase(tools: DeviceTools): Look {
  const { k, shapes, top, pick, lit, patch, cast, made } = tools;
  const { block } = k;
  const [w, h, d, foot] = [0.285, 0.445, 0.43, 0.014];
  const pale = pick(true, false);
  const tone = pale ? 0xe6e5e0 : 0x24262b;
  const well = pale ? 0xd3d2cd : 0x17181b;
  const [frame, blade] = pale ? [0xe9e8e3, 0xf6f5f1] : [0x141518, 0x5a5f69];
  const base = top + foot;
  const [x, z] = [w / 2, d / 2];
  const [low, high] = [0.03, 0.024];
  const guts = inside(tools, -x + 0.05, base + low + 0.078, -0.06, pale);
  const fan = (at: Spot, turn: Turn) => {
    const one = shapes.fan(0.12, frame, blade);
    return { body: one.body.map((part) => put(part, at, turn)), glow: put(lit(one.glow, 0.9), at, turn) };
  };
  const floor = range(3).map((i) => fan([0.045, base + low, z - 0.075 - i * 0.123], {}));
  // At the wall beside the board, where the front glass shows them.
  const side = range(3).map((i) => fan([-x + 0.022, base + low + 0.066 + i * 0.122, z - 0.07], { roll: -HALF }));
  const roof = range(2).map((i) => fan([0.045, base + h - high - 0.002, -z + 0.12 + i * 0.123], { tip: Math.PI }));
  return made(
    [
      satin(put(shapes.slab(corners(w, d, 0.007), low, 0.004, tone), [0, base, 0])),
      satin(put(shapes.slab(corners(w, d, 0.007), high, 0.004, tone), [0, base + h - high, 0])),
      matte(put(shapes.solid(corners(w - 0.07, d - 0.09, 0.01), [[0, 0], [0, 0.0006]], pale ? 0xb9b8b3 : 0x0f1012), [0, base + h, 0])),
      ...range(26).map((i) => satin(block(w - 0.074, 0.0012, 0.004, 0, base + h + 0.0004, -(d - 0.1) / 2 + (i + 0.5) * ((d - 0.1) / 26), tone, 0))),
      satin(block(0.003, h - 0.03, d - 0.014, -x + 0.002, base + 0.015, 0, tone, 0.001)),
      satin(block(w - 0.008, h - 0.03, 0.003, 0, base + 0.015, -z + 0.003, tone, 0.001)),
      // The wall the board stands on, with the holes its cables come through.
      matte(block(0.003, h - low - high, d - 0.17, -x + 0.046, base + low, -0.07, well, 0.001)),
      ...range(3).map((i) => matte(put(shapes.solid(corners(0.062, 0.016, 0.0075), [[0, 0], [0, 0.0006]], 0x0b0c0d), [-x + 0.0476, base + low + 0.11 + i * 0.1, z - 0.165], { roll: -HALF }))),
      ...guts.body,
      ...[...floor, ...side, ...roof].flatMap((one) => one.body),
      // Glass before it and beside it, which meet at a corner with no post.
      clear(put(block(0.004, h - low - high, d - 0.01, 0, 0, 0, 0x9fb0bd, 0.0008), [x - 0.003, base + low, 0.002])),
      clear(put(block(w - 0.03, h - low - high, 0.004, 0, 0, 0, 0x9fb0bd, 0.0008), [0.012, base + low, z - 0.003])),
      satin(k.bar([x - 0.003, base + low, z - 0.003], [x - 0.003, base + h - high, z - 0.003], 0.0013, 0.0013, 0xaebac2, 6)),
      metal(put(shapes.solid(oval(0.011, 0.011, 2, 24), [[0, 0], [0, 0.0012], [0.0008, 0.0018]], 0x9a9ea5), [-x + 0.03, base + low * 0.5, z], { tip: HALF })),
      ...[0.05, 0.067, 0.081].map((at) => matte(put(shapes.solid(corners(0.011, 0.005, 0.0014, 2), [[0, 0], [0, 0.0005]], 0x0a0b0c), [-x + at, base + low * 0.5, z], { tip: HALF }))),
      ...[-1, 1].map((b) => matte(put(shapes.slab(corners(w - 0.05, 0.03, 0.008), foot + 0.002, 0.002, 0x131417), [0, top, b * (z - 0.05)]))),
    ],
    [...side.map((one) => [one.glow]), ...floor.map((one) => [one.glow]), guts.sticks, [...guts.card, ...guts.cooler], roof.map((one) => one.glow)],
    { at: [0, base + h / 2, 0], cast: [cast(patch(0, z + 0.05, 0.36, 0.18, 0.045), 0, 3), cast(patch(x + 0.05, 0, 0.18, 0.46, 0.045), 3, 6)] },
  );
}
