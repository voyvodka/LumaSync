// A strip wound round a pole or a column of the room: its tape flat on the face all the way up, and the pole.
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  Vector3,
} from "three";

import { type OutlinePoint, outlinePoints, type PoleOutline, type StripCoil } from "@/features/room-map/model/stripWrap";
import type { RoomDimensions } from "@/shared/contracts/roomMap";

import type { Pickable } from "../../model/picking";
import { roomToScene } from "../../model/roomSpace";
import { BLOOM_LAYER, glowPass } from "./bloom";
import { contactShadow } from "./environment";
import { finishMaterial } from "./finishes";
import { CHIP, CHIP_DETAIL_PX, GLOW_WIDTH, type LedTape, LINE_MIN_PX, partlyLit, TAPE_COLOUR, TAPE_DEPTH, type TapeRun, TAPE_WIDTH } from "./ledTape";

/** The pole goes on this far over the end of the tape. */
const POLE_OVER = 0.06;
const POLE_COLOUR = [0.3, 0.285, 0.27] as const;
/** Between the back of the tape and what it lies on. */
const OFF_FACE = 0.0005;

/** One place on the tape, in the scene: where it lies on the face, the way it runs, its own up, and out of the face. */
interface Place {
  at: Vector3;
  way: Vector3;
  up: Vector3;
  out: Vector3;
}

/** The tape's places by turns from its start, and where it bends between turn `first` and turn `last`. The outline is
 *  walked at an even pace, so the climb is even too. */
function helix({ pole, turns, climb, start }: StripCoil, taped: number, dims: RoomDimensions, first: number, last: number): { placeAt: (turn: number) => Place; stops: number[] } {
  const ring = outlinePoints(pole, OFF_FACE);
  const middle = roomToScene(0, 0, 0, dims);
  const across = Math.sqrt(Math.max(0, taped * taped - climb * climb));
  const slope = Math.atan2(climb, across);
  const [rise, run] = [Math.sin(slope), Math.cos(slope)];
  const placeAt = (turn: number): Place => {
    const share = turn - Math.floor(turn);
    let [lo, hi] = [0, ring.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ring[mid]!.share <= share) lo = mid;
      else hi = mid - 1;
    }
    const [a, b] = [ring[lo]!, ring[(lo + 1) % ring.length] as OutlinePoint];
    const k = (share - a.share) / ((b.share || 1) - a.share);
    const mix = (key: "x" | "y" | "nx" | "ny") => a[key] + (b[key] - a[key]) * k;
    const out = new Vector3(mix("nx"), 0, mix("ny")).normalize();
    return {
      at: new Vector3(middle.x + mix("x"), start + climb * (turns > 0 ? turn / turns : 0), middle.z + mix("y")),
      way: new Vector3(-out.z * run, rise, out.x * run),
      up: new Vector3(out.z * rise, run, -out.x * rise),
      out,
    };
  };
  const stops = [first];
  for (let n = Math.floor(first); n < last; n++) for (const { share } of ring) if (n + share > first + 1e-6 && n + share < last - 1e-6) stops.push(n + share);
  return { placeAt, stops: [...stops, last] };
}

const CORNERS = [[1, 0], [1, 1], [-1, 1], [-1, 0]] as const;

/** The tape's face and its two edges, `deep` out of the pole, once for each of `widths` one after the other. The
 *  back lies on it. */
function band(places: readonly Place[], deep: number, widths: readonly number[]): BufferGeometry {
  const positions = new BufferAttribute(new Float32Array(widths.length * places.length * 12), 3);
  const index: number[] = [];
  widths.forEach((_, n) => {
    for (let i = 0; i + 1 < places.length; i++) {
      const a = (n * places.length + i) * 4;
      const b = a + 4;
      index.push(a, b, a + 1, a + 1, b, b + 1, a + 2, a + 1, b + 2, a + 1, b + 1, b + 2, a + 3, a + 2, b + 3, a + 2, b + 2, b + 3);
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", positions);
  geometry.setIndex(index);
  layBand(positions, places, deep, widths);
  return geometry;
}

/** Lays the bands at `widths` times the tape's own, up and down it: scaled as a straight line is, one would climb
 *  further instead. */
function layBand(positions: BufferAttribute, places: readonly Place[], deep: number, widths: readonly number[]): void {
  const corner = new Vector3();
  const array = positions.array as Float32Array;
  let to = 0;
  for (const width of widths) {
    for (const { at, up, out } of places) {
      for (const [side, off] of CORNERS) {
        corner.copy(at).addScaledVector(up, (side * width * TAPE_WIDTH) / 2).addScaledVector(out, off * deep).toArray(array, to);
        to += 3;
      }
    }
  }
  positions.needsUpdate = true;
}

/** The wound tape: one lit line from afar, its LEDs apart up close, as `ledTape` draws a straight one. `run`: which part
 *  of the strip it is; `of`: from where to where along the coil it goes, 0 to 1. */
export function helixTape(coil: StripCoil, ledCount: number, dims: RoomDimensions, lit: Material, run: TapeRun = [0, 1], of: TapeRun = [0, 1]): LedTape {
  const [first, last] = [of[0] * coil.turns, of[1] * coil.turns];
  const runAt = (share: number) => run[0] + (run[1] - run[0]) * share;
  const { placeAt, stops } = helix(coil, coil.taped, dims, first, last);
  const places = stops.map(placeAt);
  const line = new Mesh(band(places, TAPE_DEPTH, [1, GLOW_WIDTH]), lit);
  line.layers.enable(BLOOM_LAYER);
  const runs = stops.flatMap((turn) => CORNERS.map(() => runAt((turn - first) / (last - first))));
  line.geometry.setAttribute("lmRun", new Float32BufferAttribute([...runs, ...runs], 1));
  // Two bands in one, as wide as the room sees it and as the glow pass does: each draws its own.
  const each = line.geometry.index!.count / 2;
  line.geometry.setDrawRange(0, each);
  line.onBeforeRender = () => {
    if (glowPass.on) line.geometry.setDrawRange(each, each);
  };
  line.onAfterRender = () => {
    if (glowPass.on) line.geometry.setDrawRange(0, each);
  };
  let width = 1;
  /** The bands are laid again only as the view zooms far off, never as it turns. */
  const widen = (to: number) => {
    if (Math.abs(to / width - 1) < 0.02) return;
    width = to;
    layBand(line.geometry.getAttribute("position") as BufferAttribute, places, TAPE_DEPTH, [width, width * GLOW_WIDTH]);
  };

  const tape = new Mesh(band(places, TAPE_DEPTH * 0.6, [1]), new MeshBasicMaterial({ color: TAPE_COLOUR }));
  const count = Math.max(1, Math.round(ledCount));
  const pitch = (coil.taped * (of[1] - of[0])) / count;
  const chips = new InstancedMesh(new BoxGeometry(Math.min(CHIP, pitch * 0.7), CHIP, TAPE_DEPTH), lit, count);
  chips.layers.enable(BLOOM_LAYER);
  const at = new Matrix4();
  for (let i = 0; i < count; i++) {
    const place = placeAt(first + ((last - first) * (i + 0.5)) / count);
    at.makeBasis(place.way, place.up, place.out.clone().negate()).setPosition(place.at.addScaledVector(place.out, TAPE_DEPTH / 2));
    chips.setMatrixAt(i, at);
  }
  chips.geometry.setAttribute("lmRun", new InstancedBufferAttribute(Float32Array.from({ length: count }, (_, i) => runAt((i + 0.5) / count)), 1));
  chips.instanceMatrix.needsUpdate = true;

  const group = new Group();
  group.add(line, tape, chips);
  let detailed: boolean | null = null;
  const setPixelsPerMetre = (ppm: number) => {
    const next = pitch * ppm >= CHIP_DETAIL_PX;
    if (!next) widen(ppm > 0 ? Math.max(1, LINE_MIN_PX / ppm / TAPE_WIDTH) : 1);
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

/** A thin plain pole from the floor to just over the tape, with its shade on the floor. */
function poleOf({ pole, start, climb }: StripCoil, dims: RoomDimensions, lambert: boolean): Object3D[] {
  const { x, z } = roomToScene(pole.x, pole.y, 0, dims);
  const height = Math.min(start + climb + POLE_OVER, dims.heightMeters);
  const radius = pole.width / 2;
  const geometry = new CylinderGeometry(radius, radius, height, 32).translate(0, height / 2, 0);
  geometry.setAttribute("color", new Float32BufferAttribute(Array.from({ length: geometry.getAttribute("position").count }, () => POLE_COLOUR).flat(), 3));
  const shaft = new Mesh(geometry, finishMaterial("matte", { lambert }));
  shaft.receiveShadow = true;
  const foot = new Mesh(contactShadow(radius, radius, 0.34, new Matrix4(), true), new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  for (const part of [shaft, foot]) part.position.set(x, 0, z);
  return [shaft, foot];
}

/** The box round the tape: how high its middle is, and half of it each way. */
export const coilBox = ({ pole, start, climb }: StripCoil): { y: number; half: [number, number, number] } => ({
  y: start + climb / 2,
  half: [pole.width / 2 + TAPE_DEPTH, climb / 2 + TAPE_WIDTH / 2, pole.depth / 2 + TAPE_DEPTH],
});

export interface DrawnCoil {
  tape: LedTape;
  /** The strip's own pole; none round a column of the room. */
  pole: Object3D[];
  pick: Pick<Pickable, "centre" | "half" | "angle" | "outline">;
  pivot: { x: number; z: number };
}

/** `lighted`: how many of its LEDs get light, from its start. */
export function drawCoil(coil: StripCoil, ledCount: number, lighted: number, dims: RoomDimensions, lit: Material, lambert: boolean): DrawnCoil {
  const { pole, taped, over } = coil;
  const leds = over > 0 ? Math.round((ledCount * taped) / (taped + over)) : ledCount;
  const { y, half } = coilBox(coil);
  const centre = roomToScene(pole.x, pole.y, y, dims);
  const own: PoleOutline = { ...pole, x: 0, y: 0, rotation: 0 };
  return {
    tape: partlyLit(leds, lighted, 0, (at, count, run, paint = lit) => helixTape(coil, count, dims, paint, run, [at / leds, (at + count) / leds])),
    pole: pole.column === null ? poleOf(coil, dims, lambert) : [],
    pick: {
      centre,
      half,
      angle: (pole.rotation * Math.PI) / 180,
      // The other way round, as a desk's own: the mark is put outside by it.
      outline: outlinePoints(own, TAPE_DEPTH).map(({ x, y }) => [x, y] as const).reverse(),
    },
    pivot: { x: centre.x, z: centre.z },
  };
}
