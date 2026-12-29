import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  type BufferGeometry,
  CanvasTexture,
  Color,
  CustomBlending,
  DoubleSide,
  CylinderGeometry,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  Object3D,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  type Texture,
  Vector3,
} from "three";

import { paletteColour } from "../../model/roomMood";
import type { ScenePoint } from "../../model/roomSpace";
import { BLOOM_LAYER } from "./bloom";
import type { LampGlow, LampShape } from "./lamps";
import type { Part } from "./parts";

export interface Lamp {
  /** Off the room's outline (in an L's or U's cut): it throws no pool on a floor that is not there. */
  outside?: boolean;
  /** A real light already lights its floor and walls: it keeps no wall wash and only a faint pool. */
  litByLight?: boolean;
  /** The lit part's centre. */
  at: ScenePoint;
  radii: [number, number, number];
  /** "own": its lit part is drawn elsewhere (`lookGlow.ts`). */
  shape?: LampShape | "own";
  /** Leaves this share of a wash on the wall and nothing else. */
  spill?: number;
  /** How strong its real light and its pool are beside a lamp's; absent ⇒ as strong. */
  strength?: number;
  /** The lit part's turn; absent ⇒ upright. */
  rotation?: Quaternion;
  castFrom?: number;
  /** A one-sided fixture's cone. */
  beam?: { aim: Vector3; spread: number };
  back?: { aim: Vector3; spread: number };
  color: number;
  /** The channels it shines by, each by its place in the room's list: it is their colours' mean. Absent ⇒ the one
   *  with its own index. */
  stops?: readonly number[];
  /** The part of its light's own zones that this one shows, from 0 to 1, where all of them are sent. */
  part?: readonly [from: number, to: number];
  /** Its part of the light its lamp throws on the floor; absent ⇒ all of it. */
  share?: number;
  /** One of the house's own lights: its own white at its own level, whatever mode runs. */
  own?: boolean;
}

/** The share of a pool's half-width that must stay on the floor; the rest has faded out. */
const POOL_INSIDE = 0.95;
/** How far a pool may move off its light to stay on the floor before it narrows instead. */
const POOL_SHIFT_MAX = 0.4;

/** How bright the house's own lights burn: on, a little under a Hue light at full. */
const OWN_LEVEL = 0.8;

/** A wall's inner plane: `normal` points into the room. */
export interface WallPlane {
  normal: Vector3;
  /** Distance from the room's centre to the inner face. */
  offset: number;
  /** Where the wall's middle is along its face (x for a wall along x, z otherwise). */
  centre: number;
  /** Half the wall's length along its face. */
  halfLength: number;
}

/** How near a wall a lamp must be to wash it. */
const WASH_REACH = 1.6;
const WASH_SIZE = 2.4;
const LINE_SOURCE_M = 0.2;
const LINE_ACROSS = 0.45;
const LINE_SPREAD = 1.6;
const LINE_MIN_M = 0.35;
/** The pieces of a lamp wash the wall between them as one: each of them this long is a whole wash. */
const WASH_PIECE_M = 0.5;
/** A line source under a real light keeps its stripe this bright: the light alone leaves a round spot. */
const LIT_WASH_SHARE = 1.35;

export function extent(lamp: Lamp, axis: Vector3): number {
  const turn = lamp.rotation ?? new Quaternion();
  return [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].reduce((sum, unit, i) => sum + Math.abs(unit.applyQuaternion(turn).dot(axis)) * lamp.radii[i]!, 0);
}

/** Data, never a drawn gradient: WebKit's straight-alpha upload wrapped dithered channels to ~0. */
function alphaTexture(size: number, alphaAt: (u: number, v: number) => number): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const image = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        image.data[i] = image.data[i + 1] = image.data[i + 2] = 255;
        image.data[i + 3] = Math.round(255 * alphaAt((x + 0.5) / size, (y + 0.5) / size));
      }
    }
    ctx.putImageData(image, 0, 0);
  }
  return new CanvasTexture(canvas);
}

function additive(texture: Texture, opacity: number): MeshBasicMaterial {
  return new MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    opacity,
    toneMapped: false,
    blending: AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    side: DoubleSide,
  });
}

const WHITE = new Color(0xffffff);
export const FROST = 0xded8cc;
/** Past 1 on purpose: the bulb burns out to white and feeds the glow pass. */
const BULB_BRIGHTNESS = 1.6;
/** A shade is cloth or glass round its bulb: brighter than this it lost its shape to a white patch. */
const SHADE_BRIGHTNESS = 1.12;
const LIT_POOL_SHARE = 0.85;
/** A light thrown at a wall leaves little on the floor: a full pool there lay loose of its lamp. */
const SIDEWAYS_POOL_SHARE = 0.3;
const LIT_FROM = 0.004;

const COVERS_FROM = 0.75;
/** How much of the frosted shade a lit shape hides, by its brightest channel. */
export const shadeCover = (brightest: number) => Math.min(1, (brightest / COVERS_FROM) ** 2);
/** `shadeCover`, per pixel. */
const COVER_FRAGMENT = `float brightest = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b)) / ${COVERS_FROM.toFixed(2)};
diffuseColor.a = min(1.0, brightest * brightest);
#include <opaque_fragment>`;

/** Each shape is shaded across itself, brightest where the bulb sits behind it: lit in one flat tone,
 *  a drum shade and a dish were the same white blob. `t` runs from its foot to its head. */
function shaded(geometry: BufferGeometry, shape: LampShape): BufferGeometry {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal");
  const colours = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i++) {
    const t = (position.getY(i) + 1) / 2;
    const radius = Math.hypot(position.getX(i), position.getZ(i));
    const cap = Math.abs(normal.getY(i)) > 0.9 && shape !== "globe" && shape !== "bar";
    let k = 1;
    if (shape === "drum") k = cap ? 1.35 - 0.5 * radius : 1.12 - 1.7 * (t - 0.45) ** 2;
    else if (shape === "flare") k = cap ? 1.25 - 0.35 * radius : 1.15 - 0.6 * t;
    else if (shape === "globe") k = 1.04 - 0.3 * (t - 0.4) ** 2;
    // A drum draws in a little toward its top; a dish's side bows out from its neck.
    const swell = shape === "drum" ? 1 - 0.12 * t : shape === "flare" && !cap ? 1 + 0.3 * Math.sin(Math.PI * t) : 1;
    position.setX(i, position.getX(i) * swell);
    position.setZ(i, position.getZ(i) * swell);
    colours.fill(k, i * 3, i * 3 + 3);
  }
  geometry.computeVertexNormals();
  return geometry.setAttribute("color", new BufferAttribute(colours, 3));
}

/** Unit size 2, so a lamp's half-extents are its scale. */
const SHAPES: Readonly<Record<LampShape, () => BufferGeometry>> = {
  globe: () => new SphereGeometry(1, 28, 18),
  drum: () => new CylinderGeometry(1, 1, 2, 40, 6),
  flare: () => new CylinderGeometry(0.4, 1, 2, 40, 8),
  bar: () => new BoxGeometry(2, 2, 2),
};

/** The lit part as it stands with its light off: frosted, lit by the room, and a hair inside the lit
 *  one, which covers it whole. It casts nothing, or a lamp's own light would be shut in by it. */
export function frostedShade({ at, radii: [rx, ry, rz], shape, rotation }: LampGlow): Part {
  const geometry = shaded(SHAPES[shape](), shape);
  geometry.deleteAttribute("color");
  geometry.applyMatrix4(new Matrix4().compose(new Vector3(at.x, at.y, at.z), rotation ?? new Quaternion(), new Vector3(rx * 0.98, ry * 0.98, rz * 0.98)));
  return { geometry, color: FROST, finish: "matte", castShadow: false };
}
const FLAT = new Quaternion().setFromEuler(new Object3D().rotateX(-Math.PI / 2).rotation);

export interface Glow {
  objects: InstancedMesh[];
  /** Hides the washes on walls the camera has cut down; true when anything changed. */
  setCutWalls(cut: readonly boolean[]): boolean;
  /** `null` keeps each lamp's own colour; a palette gives lamp i stop i mod n. */
  paint(lampColour: number | null, level: number, palette?: readonly number[], sent?: SentLight): void;
}

/** What the room's channels are sent now, each at its place in the room's list. */
export interface SentLight {
  /** Three parts each, in linear light, with how bright it is in them. */
  light: Float32Array;
  /** Which of them are sent any. */
  has: Uint8Array;
  /** How far they lie over the mode's, and how lit they are, as a strip's (`LiveRow`). */
  share: number;
  gain: number;
  /** Every zone of a light of several, three parts each, by its place in the list. */
  zones?: ReadonlyMap<number, Float32Array>;
}

const one = new Color();
const own = new Color();
/** The light sent to a lamp, all its channels' mean, into `own`, and its strongest part; null where none is. */
function sentTo(lamp: Lamp, index: number, sent: SentLight | undefined): number | null {
  if (!sent || sent.share === 0 || lamp.own) return null;
  const stops = (lamp.stops ?? [index]).filter((stop) => sent.has[stop]);
  if (stops.length === 0) return null;
  own.setRGB(0, 0, 0);
  const all = lamp.part && stops.length === 1 ? sent.zones?.get(stops[0]!) : undefined;
  if (all && lamp.part) {
    const count = all.length / 3;
    const from = Math.min(Math.floor(lamp.part[0] * count), count - 1);
    const to = Math.max(Math.ceil(lamp.part[1] * count - 1e-6), from + 1);
    for (let zone = from; zone < to; zone++) own.add(one.fromArray(all, zone * 3));
    own.multiplyScalar(1 / (to - from));
    return Math.max(own.r, own.g, own.b);
  }
  for (const stop of stops) own.add(one.fromArray(sent.light, stop * 3));
  own.multiplyScalar(1 / stops.length);
  return Math.max(own.r, own.g, own.b);
}
/** A lamp's colour under a mode's one, or its palette's stops, or what it is sent. */
export function lampHue(into: Color, lamp: Lamp, index: number, lampColour: number | null, palette?: readonly number[], sent?: SentLight): Color {
  if (lamp.own) return into.set(lamp.color);
  const stops = lamp.stops ?? [index];
  into.setRGB(0, 0, 0);
  for (const stop of stops) into.add(one.set(paletteColour(palette, stop) ?? lampColour ?? lamp.color));
  into.multiplyScalar(1 / stops.length);
  const peak = sentTo(lamp, index, sent);
  // Its tint alone: how bright it is, `lampLevel` says, and a dark one has none.
  return peak ? into.lerp(own.multiplyScalar(1 / peak), sent!.share) : into;
}
/** How bright a lamp is: the mode's level, or what it is sent. */
export function lampLevel(lamp: Lamp, index: number, level: number, sent?: SentLight): number {
  const peak = sentTo(lamp, index, sent);
  return peak === null ? level : level + (peak * sent!.gain - level) * sent!.share;
}

const POOL_STOPS: ReadonlyArray<readonly [number, number]> = [
  [0, 0.75],
  [0.25, 0.5],
  [0.55, 0.16],
  [1, 0],
];

/** A wide, soft fall-off for light thrown on a surface: no bright core, so pools from neighbouring
 *  lamps mix their colours instead of adding up to white. */
export function poolTexture(size: number): CanvasTexture {
  return alphaTexture(size, (u, v) => {
    const r = Math.hypot(u - 0.5, v - 0.5) * 2;
    for (let i = 1; i < POOL_STOPS.length; i++) {
      const [r1, a1] = POOL_STOPS[i]!;
      if (r > r1) continue;
      const [r0, a0] = POOL_STOPS[i - 1]!;
      return a0 + ((a1 - a0) * (r - r0)) / (r1 - r0);
    }
    return 0;
  });
}
/** Added to the frosted shade behind each while dim, which the room lights: a dim lamp is then its shade
 *  and a little more, never a darker thing than the same lamp off. Bright, it covers the shade instead:
 *  added on, it clipped to white where no glow pass tones it, whatever its colour. */
export function litMaterial(): MeshBasicMaterial {
  const material = new MeshBasicMaterial({
    toneMapped: false,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
  });
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", COVER_FRAGMENT);
  };
  return material;
}

export function buildGlow(
  lamps: readonly Lamp[],
  walls: readonly WallPlane[],
  heightM: number,
  surface: Texture,
  // The walls are cut below the ceiling: a wash placed by the ceiling hung in the air above them.
  wallTop = heightM,
): Glow | null {
  if (lamps.length === 0) return null;
  const m = new Matrix4();
  const colour = new Color();

  // Every shape's mesh holds every lamp, the others scaled to nothing: four draws whatever the lamps.
  const material = litMaterial();
  const shapes = (Object.keys(SHAPES) as LampShape[]).map((shape) => {
    const mesh = new InstancedMesh(shaded(SHAPES[shape](), shape), material, lamps.length);
    mesh.layers.enable(BLOOM_LAYER);
    return { shape, mesh };
  });
  const unturned = new Quaternion();
  const none = new Matrix4().makeScale(0, 0, 0);
  const lit: (boolean | undefined)[] = [];
  /** Off, the lit shape goes and the frosted one under it, lit by the room, is what is seen. */
  const light = (lamp: Lamp, i: number, on: boolean) => {
    if (lit[i] === on) return;
    lit[i] = on;
    const [rx, ry, rz] = lamp.radii;
    const place = m.compose(new Vector3(lamp.at.x, Math.max(lamp.at.y, ry + 0.02), lamp.at.z), lamp.rotation ?? unturned, new Vector3(rx, ry, rz));
    for (const { shape, mesh } of shapes) {
      mesh.setMatrixAt(i, on && shape === (lamp.shape ?? "globe") ? place : none);
      mesh.instanceMatrix.needsUpdate = true;
    }
  };

  // An evening room: each lamp throws a wide pool, so the lights read as what lights the room.
  const pools = new InstancedMesh(new PlaneGeometry(1, 1), additive(surface, 0.62), lamps.length);
  lamps.forEach((lamp, i) => {
    const height = Math.min(Math.max(lamp.at.y, 0), heightM);
    // Thrown straight down, the pool is the cone's footprint rather than a wide wash.
    const down = lamp.beam && lamp.beam.aim.y < -0.9 ? Math.min(Math.max(1.4 * height * Math.tan(lamp.beam.spread), 0.7), 2.6) : null;
    // By a wall a pool moves in, then narrows: it lit the backdrop, and narrowed alone a wall light lost it.
    let size = lamp.outside || lamp.spill ? 0 : (down ?? 1.6 + height * 0.9);
    const at = new Vector3(lamp.at.x, 0.006, lamp.at.z);
    for (const wall of lamp.outside ? [] : walls) {
      if (Math.abs((wall.normal.z !== 0 ? at.x : at.z) - wall.centre) > wall.halfLength) continue;
      const room = wall.offset + at.dot(wall.normal);
      const over = (size / 2) * POOL_INSIDE - room;
      if (over <= 0) continue;
      const shift = Math.min(over, POOL_SHIFT_MAX);
      at.addScaledVector(wall.normal, shift);
      if (over > shift) size = (2 * (room + shift)) / POOL_INSIDE;
    }
    pools.setMatrixAt(i, m.compose(at, FLAT, new Vector3(size, size, 1)));
  });

  const washes: Array<{ wall: number; matrix: Matrix4 }> = [];
  const washLamps: Array<{ lamp: number; fade: number }> = [];
  const p = new Vector3();
  const vertical = new Vector3(0, 1, 0);
  lamps.forEach((lamp, lampIndex) => {
    // Long one way only: a drum shade is as wide as a short bar is long, and drew a bar's stripe.
    const [thick = 0, long = 0] = [...lamp.radii].sort((a, b) => a - b).slice(1);
    const line = long * 2 >= LINE_SOURCE_M && long >= thick * 2;
    // A light thrown straight down lights the floor, not the wall beside it: washed, a downlight read as a sconce.
    if (lamp.outside || (lamp.shape === "own" && !lamp.spill) || (lamp.litByLight && !line) || (lamp.beam && lamp.beam.aim.y < -0.9)) return;
    p.set(lamp.at.x, lamp.at.y, lamp.at.z);
    walls.forEach((wall, wallIndex) => {
      const distance = wall.offset + p.dot(wall.normal);
      if (distance < 0 || distance > WASH_REACH) return;
      // A wall of a room that is not a rectangle does not span it: a lamp off its end lights
      // another wall, not this one.
      const along = wall.normal.z !== 0 ? p.x : p.z;
      if (Math.abs(along - wall.centre) > wall.halfLength) return;
      const fade = 1 - distance / WASH_REACH;
      const size = WASH_SIZE * (0.6 + 0.4 * fade);
      const alongWall = new Vector3(Math.abs(wall.normal.z), 0, Math.abs(wall.normal.x));
      const base = line ? size * LINE_ACROSS : size;
      const halfWide = extent(lamp, alongWall);
      const halfTall = extent(lamp, vertical);
      // Across a line source, as narrow as it is long allows: a Play bar's wash from the same base read round.
      const across = Math.min(Math.max(LINE_SPREAD * 2 * Math.max(halfWide, halfTall), LINE_MIN_M), base);
      const wide = line && halfWide < halfTall ? across : base + 2 * halfWide;
      const tall = line && halfTall <= halfWide ? across : base + 2 * halfTall;
      const onWall = p.clone().addScaledVector(wall.normal, -distance + 0.004);
      onWall.y = Math.min(Math.max(lamp.at.y, tall * 0.35), wallTop - tall * 0.35);
      // Kept off the wall's ends, so a lamp in a corner does not wash the air outside the room.
      const reach = Math.max(wall.halfLength - wide / 2, 0);
      if (wall.normal.z !== 0) onWall.x = Math.min(Math.max(onWall.x, wall.centre - reach), wall.centre + reach);
      else onWall.z = Math.min(Math.max(onWall.z, wall.centre - reach), wall.centre + reach);
      const facing = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), wall.normal);
      washes.push({ wall: wallIndex, matrix: new Matrix4().compose(onWall, facing, new Vector3(wide, tall, 1)) });
      washLamps.push({ lamp: lampIndex, fade: fade * (lamp.spill ?? (lamp.litByLight ? LIT_WASH_SHARE : 1)) * (lamp.share === undefined ? 1 : Math.min(1, (2 * long) / WASH_PIECE_M)) });
    });
  });
  const washMesh = washes.length > 0 ? new InstancedMesh(new PlaneGeometry(1, 1), additive(surface, 0.55), washes.length) : null;
  if (washMesh) {
    washes.forEach((wash, i) => washMesh.setMatrixAt(i, wash.matrix));
  }

  const paint: Glow["paint"] = (lampColour, level, palette, sent) => {
    const levelOf = (lamp: Lamp, i: number) => (lamp.own ? OWN_LEVEL : lampLevel(lamp, i, level, sent));
    lamps.forEach((lamp, i) => {
      const at = levelOf(lamp, i);
      light(lamp, i, at > LIT_FROM);
      const gain = lamp.shape === "drum" || lamp.shape === "flare" ? SHADE_BRIGHTNESS : BULB_BRIGHTNESS;
      // Steeper than the level: a dimmed bulb still blew out at a third and bloomed like a full one.
      const burning = lampHue(colour, lamp, i, lampColour, palette, sent).lerp(WHITE, 0.2).multiplyScalar(gain * at ** 1.5);
      for (const { mesh } of shapes) mesh.setColorAt(i, burning);
      const sideways = lamp.beam !== undefined && lamp.beam.aim.y > -0.9;
      pools.setColorAt(i, lampHue(colour, lamp, i, lampColour, palette, sent).multiplyScalar(at * (lamp.share ?? 1) * (lamp.strength ?? 1) * (lamp.litByLight ? LIT_POOL_SHARE : 1) * (sideways ? SIDEWAYS_POOL_SHARE : 1)));
    });
    washLamps.forEach(({ lamp, fade }, i) => {
      washMesh?.setColorAt(i, lampHue(colour, lamps[lamp]!, lamp, lampColour, palette, sent).multiplyScalar(fade * levelOf(lamps[lamp]!, lamp)));
    });
    for (const mesh of [...shapes.map((entry) => entry.mesh), pools, washMesh]) if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
  };
  paint(null, 1);

  const hidden = new Matrix4().makeScale(0, 0, 0);
  let cutState: readonly boolean[] = [];
  return {
    objects: [...shapes.map((entry) => entry.mesh), pools, ...(washMesh ? [washMesh] : [])],
    paint,
    setCutWalls(cut) {
      if (!washMesh || (cutState.length === cut.length && cutState.every((c, i) => c === cut[i]))) return false;
      cutState = [...cut];
      washes.forEach((wash, i) => washMesh.setMatrixAt(i, cut[wash.wall] ? hidden : wash.matrix));
      washMesh.instanceMatrix.needsUpdate = true;
      return true;
    },
  };
}
