// A strip wound round a pole or a column of the room: its tape flat on the face all the way up, and the pole.
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  Group,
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
import { CHIP, CHIP_DETAIL_PX, GLOW_WIDTH, type LedTape, LINE_MIN_PX, TAPE_COLOUR, TAPE_DEPTH, TAPE_WIDTH } from "./ledTape";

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

/** The tape's places by turns from its start. The outline is walked at an even pace, so the climb is even too. */
function helix({ pole, turns, climb, start }: StripCoil, taped: number, dims: RoomDimensions): { placeAt: (turn: number) => Place; stops: number[] } {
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
  const stops = [0];
  for (let n = 0; n < turns; n++) for (const { share } of ring) if (n + share > 1e-6 && n + share < turns - 1e-6) stops.push(n + share);
  return { placeAt, stops: [...stops, turns] };
}

/** The tape's face and its two edges, `deep` out of the pole. The back lies on it. Where asked it can be drawn
 *  wider by its one morph target: a wound line scaled as a straight one would climb further instead. */
function band(places: readonly Place[], deep: number, widens: boolean): BufferGeometry {
  const positions = new Float32Array(places.length * 12);
  const wider = widens ? new Float32Array(places.length * 12) : null;
  const corner = new Vector3();
  places.forEach(({ at, up, out }, i) => {
    [[1, 0], [1, deep], [-1, deep], [-1, 0]].forEach(([side, off], k) => {
      const by = (side! * TAPE_WIDTH) / 2;
      corner.copy(at).addScaledVector(up, by).addScaledVector(out, off!).toArray(positions, (i * 4 + k) * 3);
      if (wider) corner.copy(up).multiplyScalar(by).toArray(wider, (i * 4 + k) * 3);
    });
  });
  const index: number[] = [];
  for (let i = 0; i + 1 < places.length; i++) {
    const [a, b] = [i * 4, i * 4 + 4];
    index.push(a, b, a + 1, a + 1, b, b + 1, a + 2, a + 1, b + 2, a + 1, b + 1, b + 2, a + 3, a + 2, b + 3, a + 2, b + 2, b + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setIndex(index);
  if (wider) {
    geometry.morphAttributes.position = [new BufferAttribute(wider, 3)];
    geometry.morphTargetsRelative = true;
  }
  return geometry;
}

/** The wound tape: one lit line from afar, its LEDs apart up close, as `ledTape` draws a straight one. */
export function helixTape(coil: StripCoil, ledCount: number, dims: RoomDimensions, lit: Material): LedTape {
  const { placeAt, stops } = helix(coil, coil.taped, dims);
  const places = stops.map(placeAt);
  const line = new Mesh(band(places, TAPE_DEPTH, true), lit);
  line.layers.enable(BLOOM_LAYER);
  let width = 1;
  const widen = (by: number) => {
    line.morphTargetInfluences![0] = by - 1;
  };
  line.onBeforeRender = () => {
    if (glowPass.on) widen(width * GLOW_WIDTH);
  };
  line.onAfterRender = () => {
    if (glowPass.on) widen(width);
  };

  const tape = new Mesh(band(places, TAPE_DEPTH * 0.6, false), new MeshBasicMaterial({ color: TAPE_COLOUR }));
  const count = Math.max(1, Math.round(ledCount));
  const pitch = coil.taped / count;
  const chips = new InstancedMesh(new BoxGeometry(Math.min(CHIP, pitch * 0.7), CHIP, TAPE_DEPTH), lit, count);
  chips.layers.enable(BLOOM_LAYER);
  const at = new Matrix4();
  for (let i = 0; i < count; i++) {
    const place = placeAt((coil.turns * (i + 0.5)) / count);
    at.makeBasis(place.way, place.up, place.out.clone().negate()).setPosition(place.at.addScaledVector(place.out, TAPE_DEPTH / 2));
    chips.setMatrixAt(i, at);
  }
  chips.instanceMatrix.needsUpdate = true;

  const group = new Group();
  group.add(line, tape, chips);
  let detailed: boolean | null = null;
  const setPixelsPerMetre = (ppm: number) => {
    width = ppm > 0 ? Math.max(1, LINE_MIN_PX / ppm / TAPE_WIDTH) : 1;
    widen(width);
    const next = pitch * ppm >= CHIP_DETAIL_PX;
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

export interface DrawnCoil {
  tape: LedTape;
  /** The strip's own pole; none round a column of the room. */
  pole: Object3D[];
  pick: Pick<Pickable, "centre" | "half" | "angle" | "outline">;
  pivot: { x: number; z: number };
}

export function drawCoil(coil: StripCoil, ledCount: number, density: number | undefined, dims: RoomDimensions, lit: Material, lambert: boolean): DrawnCoil {
  const { pole, start, climb, taped, over } = coil;
  const leds = density !== undefined && over > 0 ? Math.min(ledCount, Math.round(taped * density)) : ledCount;
  const centre = roomToScene(pole.x, pole.y, start + climb / 2, dims);
  const own: PoleOutline = { ...pole, x: 0, y: 0, rotation: 0 };
  return {
    tape: helixTape(coil, leds, dims, lit),
    pole: pole.column === null ? poleOf(coil, dims, lambert) : [],
    pick: {
      centre,
      half: [pole.width / 2 + TAPE_DEPTH, climb / 2 + TAPE_WIDTH / 2, pole.depth / 2 + TAPE_DEPTH],
      angle: (pole.rotation * Math.PI) / 180,
      // The other way round, as a desk's own: the mark is put outside by it.
      outline: outlinePoints(own, TAPE_DEPTH).map(({ x, y }) => [x, y] as const).reverse(),
    },
    pivot: { x: centre.x, z: centre.z },
  };
}
