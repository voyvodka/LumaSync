/**
 * The twin's two canvases and what is on them: the band, painted again only when the screen
 * changes, and the dots over it, painted per frame. React hands over the canvases and stays out of
 * a frame's way, which comes up to 60 times a second.
 */

import { normalizeLedCalibrationConfig } from "@/features/calibration/model/contracts";
import type { TwinLayout } from "@/shared/contracts/preview";
import { computeTwinLedPositions, type TwinLedPosition } from "../geometry";
import { EMPTY_PACKED_BUFFER, packLedBuffer, type PackedLedColor } from "../ledColor";
import type { Rgb } from "../twinFrame";
import { dotRadius, paintBand, paintDots } from "./twinCanvas";

interface Viewport {
  width: number;
  height: number;
  scale: number;
}

function readViewport(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight, scale: window.devicePixelRatio || 1 };
}

/** Sizes the canvas's backing store to the screen's pixels, and its 2D context to CSS pixels. */
function prepare(canvas: HTMLCanvasElement, viewport: Viewport): CanvasRenderingContext2D | null {
  const width = Math.round(viewport.width * viewport.scale);
  const height = Math.round(viewport.height * viewport.scale);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx?.setTransform(viewport.scale, 0, 0, viewport.scale, 0, 0);
  return ctx;
}

export class TwinPainter {
  private viewport = readViewport();
  private positions: readonly TwinLedPosition[] = [];
  private radius = 0;
  private packed: readonly PackedLedColor[] = EMPTY_PACKED_BUFFER;

  constructor(
    private readonly band: HTMLCanvasElement,
    private readonly dots: HTMLCanvasElement,
  ) {
    this.fit();
  }

  /** The screen as it is now, painted anew: a canvas that changed its size is empty. */
  fit(): void {
    this.viewport = readViewport();
    const band = prepare(this.band, this.viewport);
    if (band) paintBand(band, this.viewport.width, this.viewport.height);
    this.place();
  }

  /** Every LED dark in its place, until a frame lights it. */
  layout({ leds }: TwinLayout): void {
    const calibration = leds ? normalizeLedCalibrationConfig(leds) : null;
    this.positions = calibration ? computeTwinLedPositions(calibration) : [];
    this.packed = EMPTY_PACKED_BUFFER;
    this.place();
  }

  /** A frame that changes no colour paints nothing. */
  frame(leds: readonly Rgb[]): void {
    const packed = packLedBuffer(leds, this.packed);
    if (packed === this.packed) return;
    this.packed = packed;
    this.paint();
  }

  private place(): void {
    this.radius = dotRadius(this.positions, this.viewport.width, this.viewport.height);
    this.paint();
  }

  private paint(): void {
    const dots = prepare(this.dots, this.viewport);
    if (dots) paintDots(dots, this.positions, this.packed, this.viewport.width, this.viewport.height, this.radius);
  }
}
