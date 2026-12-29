// What the devices (`devices.ts`) are built from beside the kit's own shapes: solids with a rounded outline, bands and tubes
// along a curve, skins over a grid, keycaps with their legends, and a fan. In their chunk, so nothing but types is imported.
import type { AccentKit } from "./accentKit";
import type { Part, Path } from "./parts";

export type Spot = readonly [number, number, number];
export interface Turn {
  /** Its far side up, its right side up, and to the left on the desk, in radians. */
  tip?: number;
  roll?: number;
  yaw?: number;
}

export const range = (n: number) => Array.from({ length: n }, (_, i) => i);
export const matte = (part: Part): Part => ({ ...part, finish: "matte" });
export const satin = (part: Part): Part => ({ ...part, finish: "satin" });
export const metal = (part: Part): Part => ({ ...part, finish: "metal" });
export const cloth = (part: Part): Part => ({ ...part, finish: "fabric" });
export const clear = (part: Part): Part => ({ ...part, finish: "clear", castShadow: false });

/** Turned about its own origin and put at `at`. */
export function put(part: Part, at: Spot, { tip = 0, roll = 0, yaw = 0 }: Turn = {}): Part {
  part.geometry.rotateX(tip).rotateZ(roll).rotateY(yaw).translate(...at);
  return part;
}

export const circle = (r: number, from: number, to: number, steps: number, cx = 0, cy = 0): Path =>
  range(steps + 1).map((i) => {
    const angle = from + ((to - from) * i) / steps;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)] as const;
  });

/** Round (2) to nearly square (6 and more), once about the origin. */
export const oval = (w: number, d: number, square = 2, steps = 36): Path =>
  range(steps).map((i) => {
    const angle = (i / steps) * Math.PI * 2;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    return [(w / 2) * Math.sign(c) * Math.abs(c) ** (2 / square), (d / 2) * Math.sign(s) * Math.abs(s) ** (2 / square)] as const;
  });

export const corners = (w: number, d: number, r: number, steps = 5): Path =>
  [0, 1, 2, 3].flatMap((q) => circle(r, (q * Math.PI) / 2, ((q + 1) * Math.PI) / 2, steps, (q === 0 || q === 3 ? 1 : -1) * (w / 2 - r), (q < 2 ? 1 : -1) * (d / 2 - r)));

/** A smooth line in the room through `points`, from the first to the last. */
export function through(points: readonly Spot[], steps = 5): Spot[] {
  const last = points.length - 1;
  const at = (i: number) => points[Math.min(Math.max(i, 0), last)]!;
  const between = (i: number, t: number): Spot => {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const mix = (k: 0 | 1 | 2) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3);
    return [mix(0), mix(1), mix(2)];
  };
  return [...range(last).flatMap((i) => range(steps).map((s) => between(i, s / steps))), at(last)];
}

/** A key's width in units of a letter's, a gap below 0. Rows from the far one. */
export type Keys = readonly (readonly number[])[];

const sub = (a: Spot, b: Spot): Spot => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Spot, b: Spot): Spot => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Spot): Spot => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

/** The letters and digits as strokes between the points of a grid of 3 by 3, two for each. */
const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const STROKES = "611835 060114344767 200668 0601155776 20066834 200634 2006688554 062835 17 288663 062338 0668 06044228 060882 02288660 06022553 0228866048 0602255348 2003355886 0217 066882 0772 06644882 0826 042447 022668 02288660 17 0225533668 02283586 033528 2003355886 2006688553 0226 0228866035 5330022886".split(" ");

export function deviceShapes({ surface }: AccentKit) {
  /**
   * A solid over `outline` (x and z, about the origin): `profile` goes from its foot up, as how far in from the outline and
   * how high. It closes flat where the profile ends, and is smooth round every bend that is not sharp.
   */
  const solid = (outline: Path, profile: Path, color: number, open = false): Part => {
    const n = outline.length;
    const area = outline.reduce((sum, [x, z], i) => sum + x * outline[(i + 1) % n]![1] - outline[(i + 1) % n]![0] * z, 0);
    const way = Math.sign(area);
    const out = outline.map((_, i) => {
      const [ax, az] = outline[(i + n - 1) % n]!;
      const [bx, bz] = outline[(i + 1) % n]!;
      const length = Math.hypot(bx - ax, bz - az) || 1;
      return [(way * (bz - az)) / length, (-way * (bx - ax)) / length] as const;
    });
    const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
    const slopes = profile.slice(1).map(([inset, y], i) => {
      const [was, low] = profile[i]!;
      const length = Math.hypot(inset - was, y - low) || 1;
      return [(y - low) / length, (inset - was) / length] as const;
    });
    const meet = (a: number, b: number) => {
      const [one, two] = [slopes[a]!, slopes[b]];
      if (!two || one[0] * two[0] + one[1] * two[1] < 0.6) return one;
      const length = Math.hypot(one[0] + two[0], one[1] + two[1]);
      return [(one[0] + two[0]) / length, (one[1] + two[1]) / length] as const;
    };
    const loop = ([inset, y]: readonly [number, number], [flat, up]: readonly [number, number]) => {
      const at = position.length / 3;
      outline.forEach(([x, z], i) => {
        const [ox, oz] = out[i]!;
        position.push(x - ox * inset, y, z - oz * inset);
        normal.push(ox * flat, up, oz * flat);
      });
      return at;
    };
    slopes.forEach((_, s) => {
      const [low, high] = [loop(profile[s]!, meet(s, s - 1)), loop(profile[s + 1]!, meet(s, s + 1))];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (way > 0) index.push(low + i, high + i, low + j, low + j, high + i, high + j);
        else index.push(low + i, low + j, high + i, low + j, high + j, high + i);
      }
    });
    if (!open) {
      const last = profile[profile.length - 1]!;
      const at = loop(last, [0, 1]);
      position.push(0, last[1], 0);
      normal.push(0, 1, 0);
      for (let i = 0; i < n; i++) index.push(at + n, ...(way > 0 ? [at + ((i + 1) % n), at + i] : [at + i, at + ((i + 1) % n)]));
    }
    return surface(position, normal, index, color);
  };

  /** A slab `h` high whose edges are rounded by `soft`, above and below. */
  const slab = (outline: Path, h: number, soft: number, color: number, steps = 3): Part => {
    const bend = (from: number) => range(steps + 1).map((i) => from + (i / steps) * (Math.PI / 2));
    return solid(
      outline,
      [...bend(-Math.PI / 2).map((a) => [soft * (1 - Math.cos(a)), soft * (1 + Math.sin(a))] as const), ...bend(0).map((a) => [soft * (1 - Math.cos(a)), h - soft * (1 - Math.sin(a))] as const)],
      color,
    );
  };

  /** A flat line of light or of colour along the outline, `wide` across, `inset` from it, facing up at `y`. */
  const line = (outline: Path, inset: number, wide: number, y: number, color: number): Part => solid(outline, [[inset, y], [inset + wide, y]], color, true);

  /** A skin over a grid: `at` gives its points, `u` and `v` from 0 to 1. Its outer side is on the left of u, seen along v. */
  const skin = (columns: number, rows: number, at: (u: number, v: number) => Spot, color: number): Part => {
    const [position, index]: [number[], number[]] = [[], []];
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= columns; i++) {
        position.push(...at(i / columns, j / rows));
        if (i === columns || j === rows) continue;
        const a = j * (columns + 1) + i;
        index.push(a, a + columns + 1, a + 1, a + 1, a + columns + 1, a + columns + 2);
      }
    }
    const part = surface(position, position.map(() => 0), index, color);
    part.geometry.computeVertexNormals();
    return part;
  };

  /** A band or a tube along `path`, closed at its ends: `cut` is how wide it is across `side` and how thick, at a share of
   *  the way; `square` as in `oval`. */
  const sweep = (path: readonly Spot[], side: Spot, cut: (t: number) => readonly [number, number], color: number, { square = 2, round = 10 }: { square?: number; round?: number } = {}): Part => {
    const last = path.length - 1;
    const [position, index]: [number[], number[]] = [[], []];
    const ring = oval(2, 2, square, round);
    path.forEach((p, i) => {
      const along = unit(sub(path[Math.min(i + 1, last)]!, path[Math.max(i - 1, 0)]!));
      const up = unit(cross(along, side));
      const across = unit(cross(up, along));
      const [w, h] = cut(i / last);
      for (const [a, b] of ring) position.push(...([0, 1, 2] as const).map((c) => p[c] + across[c] * (a * w) / 2 + up[c] * (b * h) / 2));
      if (i === last) return;
      for (let k = 0; k < round; k++) {
        const [a, b] = [i * round + k, i * round + ((k + 1) % round)];
        index.push(a, b, a + round, b, b + round, a + round);
      }
    });
    for (const [end, turned] of [[0, true], [last, false]] as const) {
      const centre = position.length / 3;
      position.push(...path[end]!);
      for (let k = 0; k < round; k++) {
        const [a, b] = [end * round + k, end * round + ((k + 1) % round)];
        index.push(centre, ...(turned ? [b, a] : [a, b]));
      }
    }
    const part = surface(position, position.map(() => 0), index, color);
    part.geometry.computeVertexNormals();
    return part;
  };

  /** Where each key of the rows is: its middle, how wide it is, which row it is in and what stands on it. */
  const laid = (rows: Keys, pitch: number, x0: number, z0: number, apart = 0, says: readonly string[] = []) =>
    rows.flatMap((row, r) => {
      let x = x0;
      let nth = 0;
      return row.flatMap((key) => {
        const from = x;
        x += Math.abs(key) * pitch;
        return key > 0 ? [{ x: (from + x) / 2, z: z0 + pitch * (r + 0.5) + (r > 0 ? apart : 0), wide: x - from, r, says: says[r]?.[nth++] ?? " " }] : [];
      });
    });
  type Laid = ReturnType<typeof laid>;

  /**
   * The caps: `h` high, drawn in by `slope` to a top that is a little hollow, their edges broken. `sculpted` leans each row
   * toward the hands as a typist's keyboard does.
   */
  const caps = (keys: Laid, pitch: number, { h, slope, gap, sculpted = false }: { h: number; slope: number; gap: number; sculpted?: boolean }, tone: (key: Laid[number]) => number): Part[] => {
    const tones = new Map<number, [number[], number[], number[]]>();
    for (const key of keys) {
      const color = tone(key);
      const into = tones.get(color) ?? [[], [], []];
      tones.set(color, into);
      const [position, normal, index] = into;
      const lean = sculpted ? [0.13, 0.1, 0.05, 0, -0.05, -0.05][key.r]! : 0;
      const high = h + (sculpted ? [0.0012, 0.0012, 0.0004, 0, 0.0004, 0.0004][key.r]! : 0);
      const loop = (inset: number, y: number, soft: number, out: number, up: number) => {
        const [w, d] = [(key.wide - gap) / 2 - inset, (pitch - gap) / 2 - inset];
        const at = position.length / 3;
        for (const [sx, sz, first] of [[1, 1, 1], [-1, 1, 0], [-1, -1, 1], [1, -1, 0]] as const) {
          for (const k of first ? [0, 1] : [1, 0]) {
            const [x, z] = [sx * (w - (k ? soft : 0)), sz * (d - (k ? 0 : soft))];
            position.push(key.x + x, y - z * lean, key.z + z - (inset > 0 ? slope * 0.25 : 0));
            const n = unit([sx * out * (k ? 0.45 : 1), up, sz * out * (k ? 1 : 0.45)]);
            normal.push(...n);
          }
        }
        return at;
      };
      const soft = Math.min(0.0016, pitch * 0.09);
      const loops = [loop(0, 0, soft, 1, 0.12), loop(slope * 0.75, high - 0.0009, soft, 1, 0.3), loop(slope, high, soft, 0.25, 1)];
      for (const [low, up] of [[loops[0]!, loops[1]!], [loops[1]!, loops[2]!]] as const) {
        for (let i = 0; i < 8; i++) index.push(low + i, up + i, low + ((i + 1) % 8), low + ((i + 1) % 8), up + i, up + ((i + 1) % 8));
      }
      position.push(key.x, high - (sculpted ? 0.0005 : 0), key.z - slope * 0.25);
      normal.push(0, 1, 0);
      const centre = position.length / 3 - 1;
      for (let i = 0; i < 8; i++) index.push(centre, loops[2]! + ((i + 1) % 8), loops[2]! + i);
    }
    return [...tones].map(([color, [position, normal, index]]) => surface(position, normal, index, color));
  };

  /** The legends on them, as strokes: `size` across, on a top at `y`. */
  const legends = (keys: Laid, size: number, y: number, up = 0): Part => {
    const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
    for (const key of keys) {
      // The space bar has nothing on it, and a key that does something a short line.
      if (key.wide > 0.08) continue;
      const glyph = STROKES[GLYPHS.indexOf(key.says)] ?? "34";
      const cell = size / 2;
      for (let s = 0; s + 1 < glyph.length; s += 2) {
        const [a, b] = [Number(glyph[s]), Number(glyph[s + 1])].map((g) => [key.x + ((g % 3) - 1) * cell * 0.8, key.z - up + (Math.floor(g / 3) - 1) * cell] as const) as [readonly [number, number], readonly [number, number]];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const [nx, nz] = [((b[1] - a[1]) / length) * size * 0.1, (-(b[0] - a[0]) / length) * size * 0.1];
        const at = position.length / 3;
        for (const [px, pz, side] of [[...a, 1], [...a, -1], [...b, 1], [...b, -1]] as const) {
          position.push(px + nx * side, y, pz + nz * side);
          normal.push(0, 1, 0);
        }
        index.push(at, at + 1, at + 2, at + 2, at + 1, at + 3, at, at + 2, at + 1, at + 2, at + 3, at + 1);
      }
    }
    return surface(position, normal, index, 0xffffff);
  };

  /** A case fan that looks up, about its own middle: a square frame `size` wide, nine bent blades and a hub; its light is a
   *  thin ring on the frame round them. */
  const fan = (size: number, frame: number, blade: number): { body: Part[]; glow: Part } => {
    const [r, thick, steps] = [size * 0.465, size * 0.2, 32];
    const rim = corners(size, size, size * 0.11, 7);
    const flat = (inner: number, y: number): Part => {
      const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
      rim.forEach(([x, z], i) => {
        const a = Math.atan2(z, x);
        position.push(x, y, z, inner * Math.cos(a), y, inner * Math.sin(a));
        normal.push(0, 1, 0, 0, 1, 0);
        const [p, q] = [i * 2, ((i + 1) % rim.length) * 2];
        index.push(p, p + 1, q, q, p + 1, q + 1);
      });
      return surface(position, normal, index, frame);
    };
    const blades = range(9).map((b) =>
      skin(3, 4, (u, v) => {
        const reach = size * 0.15 + (r * 0.955 - size * 0.15) * v;
        const a = (b / 9) * Math.PI * 2 + v * 0.5 - (u - 0.5) * (0.62 - 0.08 * v);
        return [reach * Math.cos(a), thick * (0.86 - 0.5 * u - 0.12 * v), reach * Math.sin(a)];
      }, blade),
    );
    return {
      body: [
        satin(flat(r, thick)),
        satin(solid(rim, [[0, 0], [0, thick]], frame, true)),
        // The throat is seen from within.
        matte(solid(circle(r, 0, Math.PI * 2, steps).slice(1), [[0, thick], [0, 0]], frame, true)),
        ...blades.map(satin),
        satin(solid(oval(size * 0.34, size * 0.34, 2, 24), [[0, thick * 0.2], [0, thick * 0.84], [0.002, thick * 0.92]], frame)),
        matte(solid(oval(size * 0.2, size * 0.2, 2, 20), [[0, thick * 0.92], [0, thick * 0.93]], 0x5a5e66)),
      ],
      glow: line(oval(r * 2, r * 2, 2, 40), -size * 0.024, size * 0.02, thick + 0.0004, 0xffffff),
    };
  };

  /** The floor under each key, one flat piece for each: where there is none the case is closed. */
  const cells = (keys: Laid, pitch: number, y: number, color: number): Part => {
    const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
    for (const { x, z, wide } of keys) {
      const at = position.length / 3;
      for (const [sx, sz] of [[-1, -1], [-1, 1], [1, 1], [1, -1]] as const) {
        position.push(x + (sx * wide) / 2, y, z + (sz * pitch) / 2);
        normal.push(0, 1, 0);
      }
      index.push(at, at + 1, at + 2, at, at + 2, at + 3);
    }
    return surface(position, normal, index, color);
  };

  return { solid, slab, line, skin, sweep, laid, caps, cells, legends, fan };
}
