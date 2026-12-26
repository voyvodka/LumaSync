// A USB strip as its tape: from across the room one lit line, close enough that its LEDs stand apart
// on screen, the dark tape with each LED a chip of its own — 60 LEDs saved, 60 drawn.
import { BoxGeometry, type BufferGeometry, Float32BufferAttribute, Group, InstancedBufferAttribute, InstancedMesh, type Material, Matrix4, Mesh, MeshBasicMaterial } from "three";

import { TAPE_WIDTH_M } from "@/features/room-map/model/stripPath";
import { clamp } from "@/shared/lib/math";

import { BLOOM_LAYER, glowPass } from "./bloom";

/** The tape is about a centimetre wide and a few millimetres deep. */
export const TAPE_WIDTH = TAPE_WIDTH_M;
export const TAPE_DEPTH = 0.004;
/** An LED chip is a 5050 package: 5 mm square. */
export const CHIP = 0.005;
/** Pitch on screen past which LEDs are drawn one by one; at 6 the overview broke a strip into dashes. */
export const CHIP_DETAIL_PX = 12;
export const TAPE_COLOUR = 0x1c1c20;
/** From afar the line keeps this width on screen: at its true centimetre it fell under a pixel and
 *  broke into dashes. */
export const LINE_MIN_PX = 2;
/** How much wider the glow pass draws the line: at half size its two pixels were one, and its halo came
 *  out thin and beaded. */
export const GLOW_WIDTH = 2.4;

export interface LedTape {
  group: Group;
  /** Draws the LEDs apart or as one line for the view's scale; true when that changed. */
  setPixelsPerMetre(ppm: number): boolean;
}

/** For a tape behind a screen: each asked `along` metres from its middle. */
export interface TapeOn {
  /** Where on the picture that is, handed to `lit` as the attribute `lmPlace`. */
  place: (along: number) => readonly [number, number];
  /** How far forward a curved panel takes the tape there. */
  bend?: (along: number) => number;
  /** The closest pitch round the screen, by which all its runs show their LEDs at once. */
  pitch: number;
  /** The least the line is wide on screen, where that is not `LINE_MIN_PX`. */
  minPx?: number;
}
/** Which part of its strip a tape is, from where its x begins to where it ends, over 0 to 1 of the LEDs. */
export type TapeRun = readonly [from: number, to: number];
const ALL: TapeRun = [0, 1];

/** LEDs that get no light: a tape from afar, and as chips once the lit ones are. */
export const SPARE = 0x6a6a72;

/**
 * A tape of which the LEDs from `lit` on get no light. `piece` draws `leds` of it from its LED `at` on, as the part
 * `run` of what is lit; with none it is painted grey and kept out of the glow.
 */
export function partlyLit(leds: number, lit: number, before: number, piece: (at: number, leds: number, run: TapeRun | undefined, paint: Material | undefined) => LedTape): LedTape {
  const cut = clamp(lit - before, 0, leds);
  const parts = cut > 0 ? [piece(0, cut, [before / lit, (before + cut) / lit], undefined)] : [];
  if (cut < leds) {
    const dark = piece(cut, leds - cut, undefined, new MeshBasicMaterial({ color: SPARE }));
    dark.group.traverse((node) => node.layers.disable(BLOOM_LAYER));
    parts.push(dark);
  }
  if (parts.length === 1) return parts[0]!;
  const group = new Group();
  group.add(...parts.map((part) => part.group));
  return { group, setPixelsPerMetre: (ppm) => parts.map((part) => part.setPixelsPerMetre(ppm)).includes(true) };
}

/** Straight pieces a tape on a curved panel is made of. */
const BENT_PIECES = 16;

/**
 * `length` along local x, centred on the origin; `lying` lays it flat on the floor, else it stands
 * flat against a wall. `lit` is the strip's glow, shared with the line so a mood paints both.
 */
export function ledTape(length: number, ledCount: number, lying: boolean, lit: Material, on?: TapeOn, [from, to]: TapeRun = ALL): LedTape {
  /** Where in the strip a point `along` the tape is. */
  const runAt = (along: number) => from + (to - from) * (along / length + 0.5);
  /** Along the whole run, so it takes the panel's curve and the picture beside it. */
  const whole = (deep: number): BufferGeometry => {
    const geometry = on ? new BoxGeometry(length, TAPE_WIDTH, deep, on.bend ? BENT_PIECES : 1) : size(length, TAPE_WIDTH, deep);
    const at = geometry.getAttribute("position");
    geometry.setAttribute("lmRun", new Float32BufferAttribute(Array.from({ length: at.count }, (_, i) => runAt(at.getX(i))), 1));
    if (!on) return geometry;
    const places: number[] = [];
    for (let i = 0; i < at.count; i++) {
      places.push(...on.place(at.getX(i)));
      if (on.bend) at.setZ(i, at.getZ(i) + on.bend(at.getX(i)));
    }
    return geometry.setAttribute("lmPlace", new Float32BufferAttribute(places, 2));
  };
  const size = (along: number, across: number, deep: number) => (lying ? new BoxGeometry(along, deep, across) : new BoxGeometry(along, across, deep));
  const group = new Group();

  const line = new Mesh(whole(TAPE_DEPTH), lit);
  line.layers.enable(BLOOM_LAYER);
  const across = lying ? "z" : "y";
  line.onBeforeRender = () => {
    if (!glowPass.on) return;
    line.scale[across] *= GLOW_WIDTH;
    line.updateWorldMatrix(false, false);
  };
  line.onAfterRender = () => {
    if (!glowPass.on) return;
    line.scale[across] /= GLOW_WIDTH;
    line.updateWorldMatrix(false, false);
  };

  const tape = new Mesh(whole(TAPE_DEPTH * 0.6), new MeshBasicMaterial({ color: TAPE_COLOUR }));
  const count = Math.max(1, Math.round(ledCount));
  const pitch = length / count;
  const chips = new InstancedMesh(size(Math.min(CHIP, pitch * 0.7), Math.min(CHIP, TAPE_WIDTH * 0.6), TAPE_DEPTH), lit, count);
  chips.layers.enable(BLOOM_LAYER);
  const at = new Matrix4();
  const along = (i: number) => -length / 2 + pitch * (i + 0.5);
  for (let i = 0; i < count; i++) chips.setMatrixAt(i, at.makeTranslation(along(i), 0, on?.bend?.(along(i)) ?? 0));
  if (on) chips.geometry.setAttribute("lmPlace", new InstancedBufferAttribute(Float32Array.from(Array.from({ length: count }, (_, i) => on.place(along(i))).flat()), 2));
  chips.geometry.setAttribute("lmRun", new InstancedBufferAttribute(Float32Array.from({ length: count }, (_, i) => runAt(along(i))), 1));
  chips.instanceMatrix.needsUpdate = true;

  group.add(line, tape, chips);
  let detailed: boolean | null = null;
  const setPixelsPerMetre = (ppm: number) => {
    const thicken = ppm > 0 ? Math.max(1, (on?.minPx ?? LINE_MIN_PX) / ppm / TAPE_WIDTH) : 1;
    line.scale[across] = thicken;
    const next = (on?.pitch ?? pitch) * ppm >= CHIP_DETAIL_PX;
    if (next === detailed) return false;
    detailed = next;
    line.visible = !next;
    tape.visible = next;
    chips.visible = next;
    return true;
  };
  setPixelsPerMetre(0);
  return { group, setPixelsPerMetre };
}
