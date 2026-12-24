// The strip behind a screen as its tape on the panel's back: a run for each stretch of an edge that has
// LEDs, and the cable where the strip crosses one that has none.
import { BoxGeometry, type BufferGeometry, Group, type Material, Mesh, MeshBasicMaterial } from "three";

import type { ShapeRun, StripShape } from "@/features/strips/model/stripShape";
import { clamp } from "@/shared/lib/math";

import { CHIP_DETAIL_PX, type LedTape, ledTape, TAPE_DEPTH } from "./ledTape";
import { joined } from "./parts";

const CABLE = 0x55555e;
const CABLE_WIDTH = 0.004;
/** The picture's own rim is its frame's edge; the light on the wall is read this far in too. */
const PICTURE_RIM = 0.08;

export interface RimTape {
  /** Round the screen's middle, its back at z 0. */
  group: Group;
  setPixelsPerMetre(ppm: number): void;
  /** Drawn as single LEDs rather than as one line. */
  detailed(): boolean;
}

export interface RimPanel {
  width: number;
  height: number;
  /** How far forward a curved panel is `x` from its middle; null for a flat one. */
  bend: ((x: number) => number) | null;
}

/** `lit` reads the colour of each LED from the picture at its `lmPlace`. */
export function rimTape(shape: StripShape, { width, height, bend }: RimPanel, lit: Material): RimTape {
  const group = new Group();
  const placeOf = (x: number, y: number) => [clamp(x / width + 0.5, PICTURE_RIM, 1 - PICTURE_RIM), clamp(y / height + 0.5, PICTURE_RIM, 1 - PICTURE_RIM)] as const;
  const behind = -TAPE_DEPTH / 2 - 0.001;
  const lengthOf = ({ x0, y0, x1, y1 }: ShapeRun) => Math.hypot(x1 - x0, y1 - y0);
  const pitch = Math.min(...shape.runs.map((run) => lengthOf(run) / run.leds));
  let detailed = false;

  const tapes: LedTape[] = shape.runs.map((run) => {
    const [dx, dy] = [run.x1 - run.x0, run.y1 - run.y0];
    const length = lengthOf(run);
    const [cx, cy, cos, sin] = [(run.x0 + run.x1) / 2, (run.y0 + run.y1) / 2, dx / length, dy / length];
    const across = Math.abs(cos) > 0.5;
    const tape = ledTape(length, run.leds, false, lit, {
      pitch,
      place: (along) => placeOf(cx + cos * along, cy + sin * along),
      ...(bend && across ? { bend: (along: number) => bend(cx + cos * along) } : {}),
    });
    tape.group.position.set(cx, cy, behind + (bend && !across ? bend(cx) : 0));
    tape.group.rotation.z = Math.atan2(dy, dx);
    group.add(tape.group);
    return tape;
  });

  const cables = shape.cables.flatMap((points) => points.slice(1).map((to, i) => [points[i]!, to] as const));
  if (cables.length > 0) {
    const pieces = cables.map(([[ax, ay], [bx, by]]): BufferGeometry => {
      const level = Math.abs(bx - ax) > Math.abs(by - ay);
      const box = new BoxGeometry(Math.abs(bx - ax) + CABLE_WIDTH, Math.abs(by - ay) + CABLE_WIDTH, TAPE_DEPTH / 2, bend && level ? 16 : 1);
      box.translate((ax + bx) / 2, (ay + by) / 2, behind);
      const at = box.getAttribute("position");
      if (bend) for (let i = 0; i < at.count; i++) at.setZ(i, at.getZ(i) + bend(at.getX(i)));
      return box;
    });
    group.add(new Mesh(joined(pieces), new MeshBasicMaterial({ color: CABLE })));
  }

  return {
    group,
    setPixelsPerMetre(ppm) {
      detailed = pitch * ppm >= CHIP_DETAIL_PX;
      for (const tape of tapes) tape.setPixelsPerMetre(ppm);
    },
    detailed: () => detailed,
  };
}
