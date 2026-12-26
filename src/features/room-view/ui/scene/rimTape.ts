// The strip behind a screen as its tape on the panel's back: a run for each stretch of an edge that has
// LEDs, the cable where the strip crosses one that has none, and what of the strip is left over, folded.
import { BoxGeometry, type BufferGeometry, Group, InstancedMesh, type Material, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry } from "three";

import type { ShapeRun, StripShape } from "@/features/strips/model/stripShape";
import { clamp } from "@/shared/lib/math";

import { BLOOM_LAYER, OVERLAY } from "./bloom";
import { CHIP, CHIP_DETAIL_PX, type LedTape, ledTape, type TapeOn, TAPE_COLOUR, TAPE_DEPTH, TAPE_WIDTH } from "./ledTape";
import { joined } from "./parts";

const CABLE = 0x55555e;
const CABLE_WIDTH = 0.004;
/** LEDs that get no light: a tape from afar, and as chips once the lit ones are. */
const SPARE = 0x6a6a72;
const SPARE_CHIP = 0xb9bac4;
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
  const spares = [spareStack(shape, bend, false), spareStack(shape, bend, true)] as const;
  if (spares[0] && spares[1]) {
    group.add(spares[0].group);
    through.add(spares[1].group);
  }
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
  // Its LEDs on its tape: what has no depth is drawn by where its middle is.
  if (spares[1]) spares[1].chips.renderOrder = THROUGH_ORDER + 2;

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
      spares[1]?.setOpacity(share);
    },
    setPixelsPerMetre(ppm) {
      for (const under of bands) under.scale.y = Math.max(TAPE_WIDTH * 2, ppm > 0 ? BAND_PX / ppm : 0);
      detailed = pitch * ppm >= CHIP_DETAIL_PX;
      for (const tape of tapes) tape.setPixelsPerMetre(ppm);
      for (const spare of spares) spare?.setDetailed(detailed);
    },
    detailed: () => detailed,
  };
}

/** The leftover as a small stack of grey tape. `over`: the one seen through the screen, drawn over everything. */
function spareStack({ spare }: StripShape, bend: RimPanel["bend"], over: boolean) {
  if (spare.length === 0) return null;
  const drawn = (color: number) => new MeshBasicMaterial({ color, ...(over && { transparent: true, depthTest: false, depthWrite: false }) });
  const z = (x: number) => -TAPE_DEPTH / 2 - 0.001 + (bend?.(x) ?? 0);
  // The rows are closer than two tapes lie side by side, so each is drawn a little narrower than one.
  const width = Math.min(TAPE_WIDTH, spare.length > 1 ? Math.abs(spare[1]!.y0 - spare[0]!.y0) * 0.75 : TAPE_WIDTH);
  const tape = drawn(SPARE);
  const rows = new Mesh(
    joined(
      spare.map(({ x0, x1, y0 }) => {
        const [middle, length] = [(x0 + x1) / 2, Math.abs(x1 - x0)];
        return new BoxGeometry(length, width, TAPE_DEPTH * 0.6).translate(middle, y0, z(middle));
      }),
    ),
    tape,
  );
  const count = spare.reduce((sum, row) => sum + row.leds, 0);
  const pitch = Math.abs(spare[0]!.x1 - spare[0]!.x0) / spare[0]!.leds;
  const chip = Math.min(CHIP, pitch * 0.7, width * 0.7);
  const dots = drawn(SPARE_CHIP);
  const chips = new InstancedMesh(new BoxGeometry(chip, chip, TAPE_DEPTH), dots, count);
  const at = new Matrix4();
  let n = 0;
  for (const { x0, x1, y0, leds } of spare) {
    for (let i = 0; i < leds; i++) {
      const x = x0 + ((x1 - x0) * (i + 0.5)) / leds;
      chips.setMatrixAt(n++, at.makeTranslation(x, y0, z(x)));
    }
  }
  chips.instanceMatrix.needsUpdate = true;
  const group = new Group();
  group.add(rows, chips);
  const setDetailed = (detailed: boolean) => {
    chips.visible = detailed;
    tape.color.setHex(detailed ? TAPE_COLOUR : SPARE);
  };
  setDetailed(false);
  return {
    group,
    chips,
    setDetailed,
    setOpacity(share: number) {
      tape.opacity = share * BAND_OPACITY;
      dots.opacity = share;
    },
  };
}
