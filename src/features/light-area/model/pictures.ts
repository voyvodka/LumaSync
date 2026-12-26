// The app's own pictures, for Ambilight to follow. Each is a pure function of the size and of the time since it began,
// so a run can be repeated and compared. Nothing on screen but the picture: any text would be sampled like the rest.

export type PictureRenderer = (ctx: CanvasRenderingContext2D, width: number, height: number, timeMs: number) => void;

const TAU = Math.PI * 2;

// ── Colour fields ───────────────────────────────────────────────────────────

const FIELDS: ReadonlyArray<{ hue: number; ax: number; ay: number; px: number; py: number; size: number }> = [
  { hue: 0, ax: 0.38, ay: 0.3, px: 17_000, py: 23_000, size: 0.55 },
  { hue: 130, ax: 0.32, ay: 0.36, px: 21_000, py: 13_000, size: 0.5 },
  { hue: 220, ax: 0.4, ay: 0.28, px: 13_000, py: 19_000, size: 0.6 },
  { hue: 50, ax: 0.3, ay: 0.38, px: 29_000, py: 11_000, size: 0.45 },
  { hue: 290, ax: 0.36, ay: 0.32, px: 11_000, py: 27_000, size: 0.5 },
];

/** Saturated colour fields drifting over each other, each part of the screen seeing its own mix. */
const colours: PictureRenderer = (ctx, width, height, timeMs) => {
  ctx.fillStyle = "rgb(6 6 10)";
  ctx.fillRect(0, 0, width, height);
  const reach = Math.max(width, height);
  // Laid over each other, not added: five saturated hues summed go white.
  for (const field of FIELDS) {
    const fx = width * (0.5 + field.ax * Math.sin((timeMs / field.px) * TAU));
    const fy = height * (0.5 + field.ay * Math.cos((timeMs / field.py) * TAU));
    const radius = reach * field.size;
    const hue = field.hue + timeMs / 400;
    const blob = ctx.createRadialGradient(fx, fy, 0, fx, fy, radius);
    blob.addColorStop(0, `hsl(${((hue % 360) + 360) % 360} 95% 50% / 0.9)`);
    blob.addColorStop(1, `hsl(${((hue % 360) + 360) % 360} 95% 50% / 0)`);
    ctx.fillStyle = blob;
    ctx.fillRect(0, 0, width, height);
  }
};

// ── Latency ─────────────────────────────────────────────────────────────────

/** How long each half of the flip lasts: long enough for every output to send in between. */
export const FLASH_FLIP_MS = 500;

/** The whole screen black, then white: each flip is a sample of the pipeline's delay. */
const flash: PictureRenderer = (ctx, width, height, timeMs) => {
  const white = Math.floor(timeMs / FLASH_FLIP_MS) % 2 === 1;
  ctx.fillStyle = white ? "rgb(255 255 255)" : "rgb(0 0 0)";
  ctx.fillRect(0, 0, width, height);
};

export const PICTURES = { colours, flash } satisfies Record<string, PictureRenderer>;

export type PictureKind = keyof typeof PICTURES;
