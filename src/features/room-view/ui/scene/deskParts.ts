// A desk of a picked shape, on picked legs. In the accents' chunk, and like it importing nothing but types.
import type { DeskLook } from "../../model/furnitureModel";
import type { AccentKit } from "./accentKit";
import type { Part } from "./parts";

type Point = readonly [number, number];

export const TOP_THICK = 0.03;
/** How far the top's upper and lower rims are eased. */
const EASE = 0.006;
const LEG_WHITE = 0xe6e1d8;
/** White on an upright face, which the light from above leaves a grey beside the same white on the top. */
const BUILT_WHITE = 0xfffcf6;
/** Narrower or shallower than this a chest or two columns have no room, and the frame shrinks with the desk. */
const LEAST = { width: 0.75, run: 0.38 } as const;
const APRON = 0.06;
const DRAWER_SHARES = [0.4, 0.26, 0.17, 0.17] as const;
/** A wall desk's drawer body, and how far down the wall its cheeks reach. */
const BODY = 0.1;
const DROP = 0.34;

/** The top as one sheet, so an L has no seam where its arms meet: `front` from the left end to the right over a
 *  straight back edge, whose corners `outline` rounds by `r`. */
function board(k: AccentKit, outline: readonly Point[], front: readonly Point[], back: number, r: number, y: number, colour: number): Part {
  const n = outline.length;
  const hw = front[front.length - 1]![0];
  // Each point's way out: across the line between its two neighbours.
  const out = outline.map((_, i) => {
    const [a, b] = [outline[(i + n - 1) % n]!, outline[(i + 1) % n]!];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l] as const;
  });
  const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
  const top = y + TOP_THICK;
  const mid = EASE * 0.29;
  // Down the rim: how far in, how high, and how much of the way out is up.
  const rings = [[EASE, top, 1], [mid, top - mid, 0.7], [0, top - EASE, 0], [0, y + EASE, 0], [mid, y + mid, -0.7], [EASE, y, -1]] as const;
  for (const [inset, h, up] of rings) {
    const flat = Math.sqrt(1 - up * up);
    outline.forEach(([x, z], i) => {
      const [nx, nz] = out[i]!;
      position.push(x - nx * inset, h, z - nz * inset);
      normal.push(nx * flat, up, nz * flat);
    });
  }
  for (let ring = 0; ring + 1 < rings.length; ring++) {
    for (let i = 0; i < n; i++) {
      const [a, b] = [ring * n + i, ring * n + ((i + 1) % n)];
      index.push(a, a + n, b, b, a + n, b + n);
    }
  }
  // Both faces in strips from the front edge to the back one.
  for (const [up, ring] of [[1, 0], [-1, rings.length - 1]] as const) {
    const base = position.length / 3;
    front.forEach((_, i) => {
      const at = (ring * n + i) * 3;
      const [x, h, z] = [position[at]!, position[at + 1]!, position[at + 2]!];
      const past = Math.max(Math.abs(x) - (hw - r), 0);
      position.push(x, h, z, x, h, back + r - Math.sqrt(Math.max((r - EASE) ** 2 - past ** 2, 0)));
      normal.push(0, up, 0, 0, up, 0);
    });
    for (let i = 0; i + 1 < front.length; i++) {
      const a = base + i * 2;
      if (up > 0) index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      else index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  return k.surface(position, normal, index, colour);
}

/** A flat board of a convex `outline`, given as depth and height over the top and back below, from `x0` to `x1`. */
function slab(k: AccentKit, outline: readonly Point[], x0: number, x1: number, colour: number): Part {
  const [position, normal, index]: [number[], number[], number[]] = [[], [], []];
  outline.forEach(([z, y], i) => {
    const [bz, by] = outline[(i + 1) % outline.length]!;
    const l = Math.hypot(bz - z, by - y) || 1;
    const base = position.length / 3;
    for (const [x, pz, py] of [[x0, z, y], [x1, z, y], [x1, bz, by], [x0, bz, by]] as const) {
      position.push(x, py, pz);
      normal.push(0, (bz - z) / l, -(by - y) / l);
    }
    index.push(base, base + 2, base + 1, base, base + 3, base + 2);
  });
  for (const [x, way] of [[x0, -1], [x1, 1]] as const) {
    const base = position.length / 3;
    for (const [z, y] of outline) {
      position.push(x, y, z);
      normal.push(way, 0, 0);
    }
    for (let i = 1; i + 1 < outline.length; i++) index.push(base, ...(way > 0 ? [base + i, base + i + 1] : [base + i + 1, base + i]));
  }
  return k.surface(position, normal, index, colour);
}

const moved = (parts: Part[], x: number, z: number, quarter = 0): Part[] => {
  for (const { geometry } of parts) {
    if (quarter !== 0) geometry.rotateY((quarter * Math.PI) / 2);
    geometry.translate(x, 0, z);
  }
  return parts;
};

/** Its back at −z, the top's upper face at `top`. What lies on it is the caller's. */
export function desk(k: AccentKit, w: number, d: number, look: DeskLook, wood: number, top: number): Part[] {
  const { PALETTE: P, TONES, bar, block, rounded, strap } = k;
  const plan = k.deskPlan(w, d, look.shape);
  const { runD, wing, wingW } = plan;
  const [hw, hd] = [w / 2, d / 2];
  const under = top - TOP_THICK;
  const run = runD / 2 - hd;
  const runFront = runD - hd;
  const wingX = wing * (hw - wingW / 2);
  const bow = plan.shape === "curved" ? k.deskBow(d) : 0;
  const small = w < LEAST.width || runD < LEAST.run;
  const legs = small && look.legs !== "wall" ? "frame" : look.legs;

  // White, black and grey are paint; any other top is its own timber, and so is what is built with it.
  const painted = wood === TONES.white || wood === TONES.black || wood === TONES.grey;
  const built = look.legTone === "white" ? BUILT_WHITE : look.legTone === "black" ? TONES.black : wood === TONES.white ? BUILT_WHITE : wood;
  const side = k.shade(built, built === BUILT_WHITE ? 0.96 : 0.88);
  const own = (part: Part): Part => ({ ...part, finish: look.legTone || painted ? "satin" : "wood" });
  const white = look.legTone === "white";
  const metal = (part: Part): Part => ({ ...part, color: white && part.color === P.metal ? LEG_WHITE : part.color, finish: white ? "satin" : "metal" });
  const handle = (part: Part): Part => ({ ...part, color: look.legTone === "black" || wood === TONES.black ? P.metalSoft : P.handle, finish: "metal" });

  const { front, r } = k.deskFront(w, d, plan);
  const parts: Part[] = [board(k, k.deskOutline(w, d, plan), front, -hd, r, under, wood)];
  const put = (...list: Part[]) => parts.push(...list);

  if (legs === "frame") {
    const post = 0.03;
    const frame = (span: number) => metal(strap(rounded([[-span / 2, under], [-span / 2, post / 2], [span / 2, post / 2], [span / 2, under]], 0.05), post, 0.045, 0, P.metal, 0.006));
    const span = Math.max(runD - 0.1, 0.04);
    for (const end of [-1, 1]) put(...moved([frame(span)], end * Math.max(hw - 0.07, 0.03), run, 1));
    put(metal(block(Math.max(w - 0.16, 0.05), 0.05, 0.018, 0, under - 0.05, Math.min(0.08, runD / 3) - hd, P.metal, 0.004)));
    if (wing !== 0) {
      put(...moved([frame(wingW - 0.1)], wingX, hd - 0.07));
      put(metal(block(0.018, 0.05, d - 0.16, wing * (hw - 0.08), under - 0.05, 0, P.metal, 0.004)));
    }
  } else if (legs === "wood") {
    const colour = look.legTone || painted ? built : k.shade(wood, 0.86);
    const [foot, head, splay, inset] = [0.0145, 0.025, 0.045, 0.045];
    const leg = (x: number, z: number, sx: number, sz: number) =>
      put(own(bar([x, (head * splay) / under, z], [x - sx * splay, under - 0.002, z - sz * splay], foot, head, colour, 14)));
    for (const end of [-1, 1]) {
      leg(end * (hw - inset), inset - hd, end, -1);
      if (end !== wing) leg(end * (hw - inset), runFront - inset, end, 1);
    }
    if (wing !== 0) for (const s of [-1, 1]) leg(wingX + s * (wingW / 2 - inset), hd - inset, s, 1);
    // An apron well in all the way round, which is what the legs are fixed to.
    const deep = 0.07 + splay;
    const apron = (x0: number, z0: number, x1: number, z1: number) =>
      put(own(block(Math.abs(x1 - x0) + 0.02, APRON, Math.abs(z1 - z0) + 0.02, (x0 + x1) / 2, under - APRON, (z0 + z1) / 2, k.shade(colour, 0.92), 0.003)));
    const [x0, x1, z0] = [deep - hw, hw - deep, deep - hd];
    // Behind a curved front's deepest point, or it showed there.
    const z1 = runFront - deep - Math.max(bow - 0.05, 0);
    const inner = wing * (hw - wingW + deep);
    apron(x0, z0, x1, z0);
    apron(wing < 0 ? inner : x0, z1, wing > 0 ? inner : x1, z1);
    for (const [end, x] of [[-1, x0], [1, x1]] as const) apron(x, z0, x, end === wing ? hd - deep : z1);
    if (wing !== 0) {
      apron(inner, z1, inner, hd - deep);
      apron(wing < 0 ? x0 : x1, hd - deep, inner, hd - deep);
    }
  } else if (legs === "lift") {
    // Two tubes that slide in each other on a flat foot: raised, more of the inner one shows.
    const column = (span: number): Part[] => {
      const outer = Math.min(0.6, under * 0.82);
      return [
        block(0.075, 0.026, span, 0, 0.004, 0, P.metal, 0.01),
        ...[-1, 1].map((s) => block(0.05, 0.004, 0.05, 0, 0, s * (span / 2 - 0.045), P.metal, 0.001)),
        block(0.06, outer, 0.09, 0, 0.028, 0, P.metal, 0.008),
        block(0.048, Math.max(under - outer - 0.028, 0.01), 0.076, 0, 0.028 + outer, 0, white ? 0xc9c6c0 : P.metalSoft, 0.006),
        block(0.05, 0.03, span * 0.86, 0, under - 0.03, 0, P.metal, 0.005),
      ].map(metal);
    };
    const { columns } = k.deskStand(w, d, plan, "lift", look.beneath);
    for (const { x, z, across } of columns) put(...moved(column(across ? wingW - 0.06 : runD - 0.1), x, z, across ? 1 : 0));
    const [a, b] = columns.filter((one) => !one.across).map((one) => one.x) as [number, number];
    put(metal(block(Math.abs(b - a), 0.035, 0.06, (a + b) / 2, under - 0.036, run - 0.06, P.metal, 0.004)));
    if (wing !== 0) put(metal(block(0.06, 0.035, d - runD / 2 - 0.24, wingX, under - 0.036, (run + hd - 0.24) / 2, P.metal, 0.004)));
    // Its buttons, under the front edge at the end with no wing.
    put({ ...block(0.13, 0.018, 0.045, (wing > 0 ? -1 : 1) * (hw - 0.22), under - 0.018, runFront - 0.04 - bow * 0.2, P.bezel, 0.006), finish: "satin" });
  } else if (legs === "drawers") {
    const chest = (deep: number): Part[] => {
      const foot = 0.03;
      const tall = under - foot - 0.012;
      let y = foot + 0.006;
      return [
        own(block(k.CHEST_WIDTH, under - foot, deep - 0.02, 0, foot, -0.01, side, 0.004)),
        { ...block(k.CHEST_WIDTH - 0.04, foot, deep - 0.08, 0, 0, -0.02, P.bezel, 0), finish: "satin" },
        ...DRAWER_SHARES.flatMap((share) => {
          const high = tall * share;
          y += high;
          return [
            own(block(k.CHEST_WIDTH - 0.008, high - 0.006, 0.018, 0, y - high + 0.003, deep / 2 - 0.009, built, 0.003)),
            handle(block(0.11, 0.009, 0.012, 0, y - 0.032, deep / 2 + 0.003, P.handle, 0.003)),
          ];
        }),
      ];
    };
    const panel = (span: number) => own(block(0.026, under, span, 0, 0, 0, side, 0.004));
    const deep = runD - 0.05 - bow * 0.3;
    const { chest: at } = k.deskStand(w, d, plan, "drawers", look.beneath);
    for (const end of [-1, 1] as const) {
      const held = at?.side === end;
      if (end !== wing) {
        const z = 0.025 - hd + deep / 2;
        put(...(held ? moved(chest(deep), end * (hw - 0.02 - k.CHEST_WIDTH / 2), z) : moved([panel(deep)], end * (hw - 0.035), z)));
        continue;
      }
      // Closed down its whole outer side: open between a chest and the back, it was two cabinets under a board.
      const [from, to] = [0.03 - hd, held ? hd - 0.02 - k.CHEST_WIDTH : hd - 0.022];
      put(...moved([panel(to - from)], end * (hw - 0.035), (from + to) / 2));
      put(...(held ? moved(chest(wingW - 0.04), wingX, hd - 0.02 - k.CHEST_WIDTH / 2, -end) : moved([panel(wingW - 0.07)], wingX - end * 0.013, hd - 0.035, 1)));
    }
    // A board across the back, which keeps the ends upright.
    put(own(block(w - 0.1, 0.3, 0.018, 0, under - 0.3, 0.034 - hd, side, 0.003)));
    // No end free for a chest: one drawer hung under the middle.
    if (!at) put(own(block(0.5, 0.09, runD * 0.6, 0, under - 0.09, run + runD * 0.12, side, 0.004)), own(block(0.5, 0.084, 0.016, 0, under - 0.087, run + runD * 0.42 + 0.008, built, 0.003)));
  } else {
    // A shallow body on a board and two cheeks, all to be seen from above: on steel brackets under the top it
    // read as a plank afloat.
    const low = under - DROP;
    const cheek = (back: number, reach: number, x: number) => own(slab(k, [[back, under], [reach, under], [reach, under - BODY - 0.02], [back + 0.07, low], [back, low]], x - 0.014, x + 0.014, built));
    const face = runFront - 0.05 - bow;
    const x0 = wing < 0 ? wingW - hw - 0.04 : 0.034 - hw;
    const x1 = wing > 0 ? hw - wingW + 0.04 : hw - 0.034;
    put(own(block(w - 0.02, DROP, 0.02, 0, low, 0.01 - hd, side, 0.003)));
    put(own(block(x1 - x0, BODY, face - 0.016 + hd, (x0 + x1) / 2, under - BODY, (face - 0.016 - hd) / 2, side, 0.003)));
    const drawers = Math.max(1, Math.round((x1 - x0) / 0.62));
    const each = (x1 - x0) / drawers;
    for (let i = 0; i < drawers; i++) {
      const x = x0 + each * (i + 0.5);
      put(own(block(each - 0.006, BODY - 0.006, 0.018, x, under - BODY, face - 0.009, built, 0.003)));
      put(handle(block(Math.min(0.11, each * 0.5), 0.009, 0.012, x, under - 0.04, face + 0.003, P.handle, 0.003)));
    }
    for (const end of [-1, 1]) if (end !== wing) put(cheek(-hd, runFront - 0.09 - bow * 0.3, end * (hw - 0.02)));
    if (wing !== 0) {
      put(own(block(wingW - 0.06, BODY, d - 0.06, wingX - wing * 0.02, under - BODY, -0.01, side, 0.003)));
      put(own(block(0.02, DROP, d - 0.03, wing * (hw - 0.01), low, 0, side, 0.003)));
      // Its cheek stands across the wing, on the wall beside it.
      put(...moved([cheek(-wingW / 2, wingW / 2 - 0.06, 0)], wingX, hd - 0.034, -wing));
    }
  }
  if (look.flipped) for (const { geometry } of parts) geometry.rotateY(Math.PI);
  return parts;
}
