import type { LightArea, LightLook } from "@/shared/contracts/lightAreas";
import { HUE_LOOK_REACH, type HueLookAt } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

export interface Point {
  x: number;
  y: number;
}

/** A press of a key, as a share of the picture. */
const KEY_STEP = 0.01;
const KEY_STEP_WITH_SHIFT = 0.05;
const KEY_WIDER = 1.1;

/** Finer than a pixel of any screen. */
const round = (value: number) => Math.round(value * 1e4) / 1e4;

const meanOf = (looks: readonly LightLook[], along: "x" | "y") => looks.reduce((sum, look) => sum + look[along], 0) / looks.length;

/** The one point a lamp is held by, in the middle of its parts. */
export const middleOf = (looks: readonly LightLook[]): Point => ({ x: meanOf(looks, "x"), y: meanOf(looks, "y") });

/** The step a lamp's parts were read with, `null` while it looks by itself. The part held at an edge of the picture
 *  shows less of it than it is, so the one that went furthest says it. */
export function stepOf(areas: readonly LightArea[]): HueLookAt | null {
  if (!areas.some(({ byHand }) => byHand)) return null;
  const furthest = (steps: number[]) => steps.reduce((most, step) => (Math.abs(step) > Math.abs(most) ? step : most), 0);
  const wide = areas.find(({ now, own }) => Math.abs(now.reach - own.reach) > 1e-4);
  return {
    dx: round(furthest(areas.map(({ now, own }) => now.x - own.x))),
    dy: round(furthest(areas.map(({ now, own }) => now.y - own.y))),
    ...(wide && { reach: wide.now.reach }),
  };
}

/** Where each part looks with `step`: `stepped` in `light_area.rs`. */
export function looksWith(areas: readonly LightArea[], step: HueLookAt | null, shareByHand: number): LightLook[] {
  return areas.map(({ own }) =>
    step === null
      ? own
      : { x: clamp(own.x + step.dx, 0, 1), y: clamp(own.y + step.dy, 0, 1), reach: step.reach ?? own.reach, share: shareByHand },
  );
}

/** The step that brings the lamp's middle to `to`, held to the picture. */
export function stepTo(areas: readonly LightArea[], step: HueLookAt | null, to: Point): HueLookAt {
  const from = middleOf(areas.map(({ own }) => own));
  return { ...step, dx: round(clamp(to.x, 0, 1) - from.x), dy: round(clamp(to.y, 0, 1) - from.y) };
}

export function reachTo(step: HueLookAt | null, reach: number): HueLookAt {
  return { dx: 0, dy: 0, ...step, reach: round(clamp(reach, HUE_LOOK_REACH.MIN, HUE_LOOK_REACH.MAX)) };
}

/** What a key makes of the step: an arrow moves it, + and - make it wider and narrower. `null` for any other key. */
export function stepAfterKey({ key, shiftKey }: Pick<KeyboardEvent, "key" | "shiftKey">, areas: readonly LightArea[], step: HueLookAt | null): HueLookAt | null {
  const looks = looksWith(areas, step, 1);
  const at = middleOf(looks);
  const by = shiftKey ? KEY_STEP_WITH_SHIFT : KEY_STEP;
  const reach = looks[0]?.reach ?? HUE_LOOK_REACH.MAX;
  switch (key) {
    case "ArrowLeft":
      return stepTo(areas, step, { ...at, x: at.x - by });
    case "ArrowRight":
      return stepTo(areas, step, { ...at, x: at.x + by });
    case "ArrowUp":
      return stepTo(areas, step, { ...at, y: at.y - by });
    case "ArrowDown":
      return stepTo(areas, step, { ...at, y: at.y + by });
    case "+":
    case "=":
      return reachTo(step, reach * KEY_WIDER);
    case "-":
    case "_":
      return reachTo(step, reach / KEY_WIDER);
    default:
      return null;
  }
}
