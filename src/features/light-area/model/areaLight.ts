import type { LightLook } from "@/shared/contracts/lightAreas";

/** The cells the picture is read into: `COLS` and `ROWS` in `sampling/soft.rs`. */
export const PICTURE_CELLS = { COLS: 32, ROWS: 18 } as const;

/** A light that is a share of another reads on a screen as this root of it. */
const SCREEN_GAMMA = 2.2;

const bell = (t: number) => (Math.abs(t) < 1 ? 0.5 + 0.5 * Math.cos(Math.PI * t) : 0);

/** How much a point of the picture counts for a light that looks at `look`, 1 at its middle: `Grid::lamp` in
 *  `sampling/soft.rs`, both held to `soft_weight.json`. `aspect` is the picture's width over its height. */
export function weightAt({ x, y, reach }: Pick<LightLook, "x" | "y" | "reach">, aspect: number, px: number, py: number): number {
  const down = Math.max(reach * aspect, 1 / PICTURE_CELLS.ROWS);
  return bell((px - x) / Math.max(reach, 1 / PICTURE_CELLS.COLS)) * bell((py - y) / down);
}

const middles = (cells: number) => Array.from({ length: cells }, (_, at) => (at + 0.5) / cells);

/** Every cell of a picture of `cols` by `rows`, a row at a time. */
function cellsOf(look: LightLook, aspect: number, cols: number, rows: number): number[] {
  return middles(rows).flatMap((py) => middles(cols).map((px) => weightAt(look, aspect, px, py)));
}

/**
 * What each cell of the picture gives a light, against the cell that gives it most: its own part of the picture by
 * the weight, and all of it alike by what is not its own (`share`). The parts of one lamp are drawn as the mean of
 * what they show.
 */
export function lightOf(looks: readonly LightLook[], aspect: number, cols: number, rows: number): Float32Array {
  const light = new Float32Array(cols * rows);
  for (const look of looks) {
    const own = cellsOf(look, aspect, PICTURE_CELLS.COLS, PICTURE_CELLS.ROWS);
    const mean = own.reduce((sum, weight) => sum + weight, 0) / own.length;
    cellsOf(look, aspect, cols, rows).forEach((weight, at) => {
      light[at]! += 1 - look.share + (mean > 0 ? (look.share * weight) / mean : 0);
    });
  }
  const most = light.reduce((max, value) => Math.max(max, value), 0);
  return most > 0 ? light.map((value) => value / most) : light;
}

/** How dark a black veil over the picture has to be to leave each cell the light of `lightOf`, 0..1. */
export const veilOf = (light: Float32Array): Float32Array => light.map((value) => 1 - value ** (1 / SCREEN_GAMMA));
