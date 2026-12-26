// A screen's body: its panel, the case behind it, the stand that is its own and its glass. The followed screen
// and every other monitor are built from here, so the two are one drawing. About the panel's middle, facing +z.
import { PlaneGeometry } from "three";

import type { ScreenHold } from "../../model/screenHold";
import { PALETTE } from "./palette";
import { bar, block, type Part, strap } from "./parts";

/** How far a panel bent to `radius` comes forward at `x` from its middle; a flat one has none. */
export const bend = (x: number, radius: number | null) => (radius === null ? 0 : radius - Math.sqrt(radius * radius - x * x));

const satin = (part: Part): Part => ({ ...part, finish: "metal" });

/** The panel and its case. `rear` is how far behind the panel the case ends, negative, and `depth` the panel's own. */
export function screenBody({ kind, width, height, mount }: ScreenHold, curve: number | null): { parts: Part[]; rear: number; depth: number } {
  const monitor = kind === "monitor";
  const bottom = mount - height / 2;
  // A thin panel in a frame a few millimetres proud of its glass, its electronics in a case behind.
  const depth = monitor ? 0.016 : 0.012;
  const back = -depth / 2;
  const parts: Part[] = [];
  if (curve !== null) {
    const arc = Array.from({ length: 25 }, (_, i) => ((i / 12 - 1) * width) / 2).map((x) => [x, bend(x, curve)] as const);
    const shell = strap(arc, depth, height, 0, PALETTE.bezel, 0.004);
    shell.geometry.rotateX(Math.PI / 2);
    shell.geometry.translate(0, mount, 0);
    parts.push(shell);
  } else {
    parts.push(block(width, height, depth, 0, bottom, 0, PALETTE.bezel, 0.004));
    // Its edge in metal, which is what of a screen this thin catches the light.
    for (const side of [-1, 1]) parts.push(block(0.003, height - 0.004, depth * 0.7, side * (width / 2 - 0.0012), bottom + 0.002, -0.001, PALETTE.metalSoft, 0));
    parts.push(block(width - 0.004, 0.003, depth * 0.7, 0, bottom + height - 0.0018, -0.001, PALETTE.metalSoft, 0));
  }
  const box = monitor ? { w: Math.min(width * 0.5, 0.42), h: height * 0.5, d: 0.034, y: mount - height * 0.27 } : { w: width * 0.78, h: height * 0.46, d: 0.034, y: bottom + height * 0.07 };
  const rear = back - box.d;
  parts.push(block(box.w, box.h, box.d + 0.004, 0, box.y, back - box.d / 2 + 0.002, monitor ? PALETTE.metalSoft : PALETTE.metal, 0.014));
  // Vents, and the sockets in a recess to one side.
  for (const k of [0, 1, 2]) parts.push(block(box.w * 0.5, 0.005, 0.003, 0, box.y + box.h * 0.84 - k * 0.014, rear - 0.0005, PALETTE.bezel, 0));
  parts.push(block(box.w * 0.16, box.h * 0.24, 0.003, box.w * 0.36, box.y + box.h * 0.12, rear - 0.0005, PALETTE.bezel, 0));
  // The standby light in the chin: red on a TV, white on a monitor.
  const light = monitor ? width / 2 - 0.035 : 0;
  parts.push(block(0.012, 0.0025, 0.003, light, bottom + chinOf(monitor) * 0.35, depth / 2 + bend(light, curve), monitor ? 0xd8dde6 : 0xb3362c, 0));
  return { parts, rear, depth };
}

const chinOf = (monitor: boolean) => (monitor ? 0.012 : 0.008);

/** The glass, clear of the frame's face: a millimetre z-fought as speckle. */
export function screenGlass({ kind, width, height, mount }: ScreenHold, depth: number, curve: number | null): { geometry: PlaneGeometry; width: number; height: number; midY: number } {
  const monitor = kind === "monitor";
  const [frame, chin] = [monitor ? 0.007 : 0.005, chinOf(monitor)];
  const [w, h] = [Math.max(width - 2 * frame, 0.01), Math.max(height - frame - chin, 0.01)];
  const geometry = new PlaneGeometry(w, h, curve === null ? 1 : 24, 1);
  const at = geometry.getAttribute("position");
  for (let i = 0; i < at.count; i++) at.setZ(i, bend(at.getX(i), curve));
  const midY = mount + (chin - frame) / 2;
  geometry.translate(0, midY, depth / 2 + 0.002);
  return { geometry, width: w, height: h, midY };
}

/** The mount on the wall, or the column a screen stands on; nothing for one held another way. */
export function screenStand({ kind, by, width, mount, support, toWall }: ScreenHold, rear: number, curve: number | null): Part[] {
  const monitor = kind === "monitor";
  if (by === "wall") {
    // A plate on the wall and an arm from it to the case, however far off the screen was set.
    const reach = toWall + rear;
    return [block(0.3, 0.2, 0.014, 0, mount - 0.1, -toWall + 0.007, PALETTE.metal, 0.004), block(reach > 0.12 ? 0.07 : 0.2, 0.09, Math.max(reach, 0.01), 0, mount - 0.045, rear - reach / 2 + 0.004, PALETTE.metal, 0.004)];
  }
  if (by !== "column") return [];
  // One stand in the middle: a column up the back to a hinge, on a plate or, under a wide one, a splayed foot.
  const columnZ = rear - 0.022;
  const parts: Part[] = [];
  if (curve !== null) {
    for (const side of [-1, 1]) {
      const foot = bar([0, 0, columnZ], [side * width * 0.23, 0, columnZ + 0.14], 0.013, 0.009, PALETTE.metalSoft, 10);
      foot.geometry.scale(1, 0.55, 1);
      foot.geometry.translate(0, support + 0.0072, 0);
      parts.push(satin(foot));
    }
  } else parts.push(satin(block(plateWidth(monitor, width), 0.009, monitor ? 0.18 : 0.26, 0, support, columnZ + 0.06, PALETTE.metalSoft, 0.004)));
  const top = mount + (monitor ? 0.03 : 0);
  parts.push(satin(block(monitor ? 0.052 : 0.08, top - support, 0.018, 0, support, columnZ, monitor ? PALETTE.steel : PALETTE.metal, 0.007)), satin(block(0.09, 0.09, 0.03, 0, mount - 0.045, columnZ + 0.016, PALETTE.metal, 0.01)));
  // The cable's way through the column.
  if (monitor) parts.push(block(0.026, 0.034, 0.0195, 0, support + 0.045, columnZ, PALETTE.bezel, 0.008));
  return parts;
}

export const plateWidth = (monitor: boolean, width: number) => Math.min(monitor ? 0.25 : 0.46, width * 0.42);
