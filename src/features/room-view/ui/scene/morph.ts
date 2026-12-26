import type { MorphPlan } from "../../model/templateMorph";
import type { LiftedPiece } from "./lift";

const GLIDE_MS = 560;
const SINK_MS = 300;
const RISE_MS = 380;
const RISE_STAGGER_MS = 40;
// The last piece of a full room still rises inside the glide's settle, not long after it.
const RISE_STAGGER_CAP_MS = 420;
// A scale of exactly 0 has no inverse, and the normals of a flattened piece go NaN.
const FLAT = 0.001;
const LONGEST_STEP_MS = 50;

const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeIn = (t: number) => t ** 3;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const clamp01 = (t: number) => Math.min(Math.max(t, 0), 1);

export interface Morph {
  /** Poses every piece for `now`, the first call being its start; false once all of them have arrived. */
  step(now: number): boolean;
  finish(): void;
}

/** `leaving` were lifted from the old scene before it was disposed, and rehomed into the new one. */
export function startMorph(plan: MorphPlan, lift: (objectId: string) => LiftedPiece | null, leaving: readonly LiftedPiece[]): Morph {
  const gliding = plan.matched.flatMap(({ from, to }) => {
    const lifted = lift(to.objectId);
    if (!lifted) return [];
    return [{ lifted, dx: from.x - to.x, dz: from.z - to.z, turn: ((((from.rotation - to.rotation + 540) % 360) - 180) * Math.PI) / 180, stretch: from.width / Math.max(to.width, 0.01) }];
  });
  const rising = plan.arriving.flatMap((piece, i) => {
    const lifted = lift(piece.objectId);
    return lifted ? [{ lifted, delay: Math.min(i * RISE_STAGGER_MS, RISE_STAGGER_CAP_MS) }] : [];
  });
  let done = false;
  let gone = false;
  const letGo = () => {
    if (gone) return;
    gone = true;
    for (const lifted of leaving) lifted.discard();
  };

  const finish = () => {
    if (done) return;
    done = true;
    for (const { lifted } of gliding) lifted.restore();
    for (const { lifted } of rising) lifted.restore();
    letGo();
  };

  let t = 0;
  let last: number | null = null;
  const step = (now: number) => {
    if (done) return false;
    // Its first frames upload the new room, and by the clock alone the pieces were half way there after them.
    t += Math.min(now - (last ?? now), LONGEST_STEP_MS);
    last = now;
    const k = easeInOut(clamp01(t / GLIDE_MS));
    for (const { lifted, dx, dz, turn, stretch } of gliding) {
      lifted.moveTo(lifted.pivot.x + dx * (1 - k), lifted.pivot.z + dz * (1 - k));
      lifted.turnTo(turn * (1 - k));
      lifted.reshape(stretch + (1 - stretch) * k, 1, 0, 0);
    }
    // Gone as soon as it is down, and out of sight until it comes up: pressed flat, it lay about on the floor.
    if (t >= SINK_MS) letGo();
    else for (const lifted of leaving) lifted.reshape(1, Math.max(1 - easeIn(t / SINK_MS), FLAT), 0, 0);
    for (const { lifted, delay } of rising) {
      const up = clamp01((t - delay) / RISE_MS);
      lifted.show(up > 0);
      lifted.reshape(1, Math.max(easeOut(up), FLAT), 0, 0);
    }
    const end = Math.max(GLIDE_MS, SINK_MS, (rising[rising.length - 1]?.delay ?? 0) + RISE_MS);
    if (t < end) return true;
    finish();
    return false;
  };

  step(0);
  last = null;
  return { step, finish };
}
