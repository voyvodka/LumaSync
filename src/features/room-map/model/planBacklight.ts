import { screenBend, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { placementLayout } from "@/features/strips/model/placementStrip";
import { type StripShape, stripShape } from "@/features/strips/model/stripShape";
import { type RoomMapConfig, resolveScreenAspect, resolveStripDensity, screenHeightPerWidth, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { backlightOf } from "./backlight";

/** The strip behind the screen with its shape, or null when none is there or no layout says it. */
export function backlightShape(config: RoomMapConfig, strips: readonly LedStrip[]): { strip: UsbStripPlacement; shape: StripShape } | null {
  const tv = config.tvAnchor;
  const strip = backlightOf(config)?.strip;
  const layout = strip && placementLayout(strip, config.usbStrips, strips);
  if (!tv || !layout) return null;
  const height = tv.width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect));
  return { strip, shape: stripShape(layout, { width: tv.width, height }, resolveStripDensity(strip)) };
}

export interface PlanBacklight {
  stripId: string;
  /** The screen's middle on the plan, and how wide it is. */
  x: number;
  y: number;
  width: number;
  /** How far a curved screen's sides stand before its middle. */
  bend: number;
  /** Across the screen from its middle, left to right. */
  runs: { from: number; to: number; leds: number }[];
}

/** An edge that goes up and down is one LED wide from above. */
const SIDE_M = 0.012;

/** From above all four edges fall on one line: the top's LEDs, else the bottom's, else where the sides are. */
export function planBacklight(config: RoomMapConfig, strips: readonly LedStrip[]): PlanBacklight | null {
  const tv = config.tvAnchor;
  const own = backlightShape(config, strips);
  if (!tv || !own) return null;
  const { runs } = own.shape;
  const level = ["top", "bottom"].map((edge) => runs.filter((run) => run.edge === edge)).find((list) => list.length > 0);
  const seen = level
    ? level.map(({ x0, x1, leds }) => ({ from: Math.min(x0, x1), to: Math.max(x0, x1), leds }))
    : [...new Set(runs.map((run) => run.x0))].map((x) => ({ from: x - SIDE_M / 2, to: x + SIDE_M / 2, leds: 1 }));
  const radius = screenBend(screenKindOf(config), resolveScreenAspect(tv.screenAspect), tv.width);
  return {
    stripId: own.strip.stripId,
    x: tv.x + tv.width / 2,
    y: tv.y + tv.height / 2,
    width: tv.width,
    bend: radius === null ? 0 : (tv.width * tv.width) / (8 * radius),
    runs: seen.sort((a, b) => a.from - b.from),
  };
}
