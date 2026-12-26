// The strip behind a screen as its tape on the panel's back: a run for each stretch of an edge that has
// LEDs, and the cable where the strip crosses one that has none.
import { BoxGeometry, type BufferGeometry, Group, type Material, Mesh, MeshBasicMaterial, PlaneGeometry } from "three";

import type { ShapeRun, StripShape } from "@/features/strips/model/stripShape";
import { clamp } from "@/shared/lib/math";

import { BLOOM_LAYER, OVERLAY } from "./bloom";
import { CHIP_DETAIL_PX, type LedTape, ledTape, type TapeOn, TAPE_DEPTH, TAPE_WIDTH } from "./ledTape";
import { joined } from "./parts";

const CABLE = 0x55555e;
const CABLE_WIDTH = 0.004;
/** The picture's own rim is its frame's edge; the light on the wall is read this far in too. */
const PICTURE_RIM = 0.08;
/** Seen through the screen, the tape keeps this width on screen and lies on a dark band wider still: the
 *  picture has the strip's own colours along its rim, and a bare line was lost in them. */
const THROUGH_PX = 2.5;
const BAND_PX = 6;
const BAND = 0x08080c;
const BAND_OPACITY = 0.72;
/** Over a light's faint ring, under a carried piece's frame. */
const THROUGH_ORDER = 11;

export interface RimTape {
  /** Round the screen's middle, its back at z 0. */
  group: Group;
  /** The same strip drawn over everything, for a selected one; hidden until it is one. */
  through: Group;
  /** How far that has come in, 0 to 1. */
  showThrough(share: number): void;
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

/** `lit` reads the colour of each LED from the picture at its `lmPlace`; `seen` does too, for the strip seen through the screen. */
export function rimTape(shape: StripShape, { width, height, bend }: RimPanel, lit: Material, seen: Material): RimTape {
  const group = new Group();
  const through = new Group();
  through.visible = false;
  const band = new MeshBasicMaterial({ color: BAND, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
  const bands: Mesh[] = [];
  const placeOf = (x: number, y: number) => [clamp(x / width + 0.5, PICTURE_RIM, 1 - PICTURE_RIM), clamp(y / height + 0.5, PICTURE_RIM, 1 - PICTURE_RIM)] as const;
  const behind = -TAPE_DEPTH / 2 - 0.001;
  const lengthOf = ({ x0, y0, x1, y1 }: ShapeRun) => Math.hypot(x1 - x0, y1 - y0);
  const pitch = Math.min(...shape.runs.map((run) => lengthOf(run) / run.leds));
  let detailed = false;
  const leds = shape.leds.length;
  let before = 0;

  const tapes: LedTape[] = shape.runs.flatMap((run) => {
    const part = [before / leds, (before + run.leds) / leds] as const;
    before += run.leds;
    const [dx, dy] = [run.x1 - run.x0, run.y1 - run.y0];
    const length = lengthOf(run);
    const [cx, cy, cos, sin] = [(run.x0 + run.x1) / 2, (run.y0 + run.y1) / 2, dx / length, dy / length];
    const across = Math.abs(cos) > 0.5;
    const curve = bend && across ? (along: number) => bend(cx + cos * along) : undefined;
    const on: TapeOn = { pitch, place: (along) => placeOf(cx + cos * along, cy + sin * along), ...(curve ? { bend: curve } : {}) };
    const own = ledTape(length, run.leds, false, lit, on, part);
    const over = ledTape(length, run.leds, false, seen, { ...on, minPx: THROUGH_PX }, part);
    const strip = new PlaneGeometry(length + TAPE_WIDTH, 1, curve ? 16 : 1, 1);
    const at = strip.getAttribute("position");
    if (curve) for (let i = 0; i < at.count; i++) at.setZ(i, curve(at.getX(i)));
    const under = new Mesh(strip, band);
    bands.push(under);
    over.group.add(under);
    for (const [tape, into] of [[own, group], [over, through]] as const) {
      tape.group.position.set(cx, cy, behind + (bend && !across ? bend(cx) : 0));
      tape.group.rotation.z = Math.atan2(dy, dx);
      into.add(tape.group);
    }
    return [own, over];
  });
  through.traverse((node) => {
    node.layers.disable(BLOOM_LAYER);
    node.userData[OVERLAY] = true;
    node.renderOrder = bands.includes(node as Mesh) ? THROUGH_ORDER : THROUGH_ORDER + 1;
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
    through,
    showThrough(share) {
      seen.opacity = share;
      band.opacity = share * BAND_OPACITY;
    },
    setPixelsPerMetre(ppm) {
      for (const under of bands) under.scale.y = Math.max(TAPE_WIDTH * 2, ppm > 0 ? BAND_PX / ppm : 0);
      detailed = pitch * ppm >= CHIP_DETAIL_PX;
      for (const tape of tapes) tape.setPixelsPerMetre(ppm);
    },
    detailed: () => detailed,
  };
}
