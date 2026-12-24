// The models few rooms have, in a chunk of their own that only a room with one of them fetches
// (`needsAccents`). Nothing is imported here but types; the shapes come in the kit (`accentKit.ts`).
import type { ScreenHold } from "../../model/screenHold";
import type { AccentKit } from "./accentKit";
import type { Part } from "./parts";

const steel = (part: Part): Part => ({ ...part, finish: "metal" });
const wood = (part: Part): Part => ({ ...part, finish: "wood" });
/** A broad plate with no grain: the brushed one drew hatching across it. */
const satin = (part: Part): Part => ({ ...part, finish: "satin" });
/** Bare aluminium in shade, between the palette's gunmetal and its steel. */
const GREY = 0x8b9097;

const RAIL = 0.034;
/** How far a frame runs behind the panel's middle, and the gap it leaves to the wall for the strip's light. */
const RAIL_BACK = 0.036;
const RAIL_CLEAR = 0.012;
const RAIL_FRONT = 0.014;

/**
 * What a picked style draws, about the screen's middle: a plate, a disc or an arm in place of its own
 * stand, or a frame round it, `rail` wide. `rear` is how far behind the panel its case ends (negative),
 * `curve` the radius a wide monitor is bent to. Null for what the room draws anyway.
 */
export function screenStyle(k: AccentKit, hold: ScreenHold, rear: number, curve: number | null): { parts: Part[]; rail?: number } | null {
  const { PALETTE: P, ball, bar, block, turned } = k;
  const { by, support, gap, mount, width, height, toWall } = hold;
  const bottom = mount - height / 2;
  if (hold.style === "frame") {
    const low = gap < 0 ? RAIL : Math.min(RAIL, Math.max(gap - 0.002, 0.004));
    const deep = Math.max(Math.min(RAIL_BACK, toWall - RAIL_CLEAR), 0.004) + RAIL_FRONT;
    const z = RAIL_FRONT - deep / 2;
    return {
      parts: [
        ...[-1, 1].map((side) => wood(block(RAIL, height + RAIL + low, deep, side * (width / 2 + RAIL / 2), bottom - low, z, P.oak, 0.004))),
        wood(block(width, RAIL, deep, 0, bottom + height, z, P.oak, 0.004)),
        wood(block(width, low, deep, 0, bottom - low, z, P.oak, 0.004)),
      ],
      rail: RAIL,
    };
  }
  if (by === "plate") {
    const wide = Math.min(0.46, width * 0.42);
    const back = Math.max(Math.min(0.09, toWall - 0.01), 0.03);
    return {
      parts: [
        satin(block(wide, 0.008, back + 0.14, 0, support, (0.14 - back) / 2, P.steel, 0.003)),
        steel(block(0.07, gap + height * 0.16, 0.014, 0, support, rear * 0.55, GREY, 0.005)),
      ],
    };
  }
  if (by === "disc") {
    const r = curve === null ? Math.min(0.12, width * 0.2) : 0.14;
    // On the desk whichever way it leans: its middle no nearer the back edge than its own radius.
    const z = Math.max(-0.025, r - 0.134);
    const foot = [0, support + 0.006, -0.03] as const;
    return {
      parts: [
        satin(turned([[0, 0], [r - 0.003, 0], [r, 0.002], [r, 0.005], [r - 0.004, 0.009], [0, 0.009]], 0, support, z, P.steel, 48)),
        steel(turned([[0.02, 0], [0.019, 0.004], [0.013, 0.006], [0, 0.006]], 0, support + 0.009, foot[2], GREY, 24)),
        steel(bar(foot, [0, mount - 0.01, rear - 0.014], 0.011, 0.011, GREY, 16)),
        steel(block(0.076, 0.076, 0.022, 0, mount - 0.038, rear - 0.008, P.steel, 0.01)),
      ],
    };
  }
  if (by !== "arm") return null;
  const at = k.armPost(hold);
  if (!at) return null;
  const { dx: x, dy: z, turn, clamped } = at;
  const joint = Math.max(support + 0.12, mount - 0.02);
  const head = rear - 0.014;
  // The elbow swings out past the post, as an arm folded behind its screen does, where the wall lets it.
  const elbow = [x * 0.42, joint - 0.02, Math.max(Math.min((z + head) / 2 - 0.045, head - 0.02), 0.02 - toWall)] as const;
  const clamp = [block(0.075, 0.03, 0.058, 0, 0, 0, P.metal, 0.008)];
  if (clamped) {
    // Its jaw under the top, and the spine between, where the wall leaves a gap for it.
    clamp.push(block(0.05, 0.012, 0.05, 0, -0.056, 0, P.metal, 0.004), bar([0, -0.075, 0], [0, -0.05, 0], 0.011, 0.011, P.metalSoft, 12));
    if (toWall + z > 0.045) clamp.push(block(0.05, 0.08, 0.01, 0, -0.054, -0.036, P.metal, 0.003));
  }
  for (const { geometry } of clamp) {
    geometry.rotateY((-turn * Math.PI) / 180);
    geometry.translate(x, support, z);
  }
  return {
    parts: [
      ...clamp,
      bar([x, support + 0.02, z], [x, joint, z], 0.0165, 0.0165, GREY, 16),
      ball(0.0165, x, joint, z, P.steel, 14),
      bar([x, joint - 0.034, z], elbow, 0.0145, 0.0125, GREY, 14),
      ball(0.0175, ...elbow, GREY, 14),
      bar(elbow, [0, mount, head], 0.0125, 0.011, GREY, 14),
      ball(0.016, 0, mount, head, GREY, 12),
      block(0.1, 0.1, 0.014, 0, mount - 0.05, rear - 0.004, P.metal, 0.006),
    ].map(steel),
  };
}
