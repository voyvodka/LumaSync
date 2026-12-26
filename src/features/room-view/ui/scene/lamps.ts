// A Hue light in the room, drawn as its fixture: a static body (pole, base, canopy, bar) merged with
// the furniture, and the lit part — the shade, the bar's back, the strip — as the lamp's instance in
// the one bulb mesh, so a live colour later recolours an instance instead of rebuilding the room.
import { Matrix4, Quaternion, Vector3 } from "three";

import { FIXTURE_LIGHT, ON_FLOOR_M, SIGNE_TABLE } from "../../model/fixtureLight";
import { CEILING_MOUNT_M, type LampFamily, ONE_SIDED } from "../../model/lampFamily";
import type { ScenePoint } from "../../model/roomSpace";
import { PALETTE } from "./palette";
import { bar, block, type Part, ring, rod, transformParts, turned } from "./parts";

export type LampShape = "globe" | "drum" | "flare" | "bar";

/** The lit part; `radii` are half-extents. */
export interface LampGlow {
  at: ScenePoint;
  radii: [number, number, number];
  shape: LampShape;
  /** The lit part's turn; absent ⇒ upright and square to the room. */
  rotation?: Quaternion;
  /** The height its light is cast from; absent ⇒ just under the lit part. */
  castFrom?: number;
}

export interface LampFixture {
  body: Part[];
  glow: LampGlow;
  /** A one-sided fixture's throw, a unit vector, and its half-angle in radians; absent ⇒ all round. */
  beam?: { aim: Vector3; spread: number };
  /** A second throw the other way, as a wall washer's down light: drawn, never lit by a real light. */
  back?: { aim: Vector3; spread: number };
}

const SIDES = [-1, 1] as const;
const CANOPY = 0xefe9df;
const BAR = 0x1d1e21;
const BULB_RADIUS = 0.055;
/** A spot's head higher than this over what is under it hangs from the ceiling instead of standing. */
const SPOT_STAND_M = 0.6;
/** A bulb in a ceiling socket hangs this far below on its cord. */
const BULB_DROP = 0.32;

/** The fixture for one light at `at`, standing on a surface at `surface` (the floor or the top of
 *  the piece under it), in a room `ceiling` high. The light's own point stays where the bridge or
 *  the map put it; the body is drawn around it. `facing` is the way a strip or a tube lies, and `lying` a
 *  light bar laid on its side. */
export function lampFixture(family: LampFamily, at: ScenePoint, surface: number, ceiling: number, facing = 0, lying = false): LampFixture {
  const recessed = family === "spot" && at.y >= ceiling - CEILING_MOUNT_M;
  if (ONE_SIDED.has(family) && !recessed) return oneSided(family, at, surface, ceiling, facing, lying);
  const { x, z } = at;
  const y = Math.max(at.y, surface + 0.05);
  const along = facing === 0 ? {} : { rotation: new Quaternion().setFromAxisAngle(UP, -facing) };
  switch (family) {
    case "lightstrip":
      return { body: [], glow: { at: { x, y, z }, radii: [half("lightstrip"), 0.012, 0.012], shape: "bar", ...along } };
    case "tube": {
      const ends = shadeless(SIDES.map((side) => ({ ...block(0.03, 0.05, 0.05, side * (half("tube") + 0.014), y - 0.025, 0, BAR, 0.012), finish: "matte" })));
      transformParts(ends, new Matrix4().makeTranslation(x, 0, z).multiply(new Matrix4().makeRotationY(-facing)));
      return { body: ends, glow: { at: { x, y, z }, radii: [half("tube"), 0.02, 0.02], shape: "bar", ...along } };
    }
    case "floorLamp": {
      const shadeY = Math.max(y, 0.6);
      return {
        body: [
          turned([[0, 0], [0.15, 0], [0.155, 0.008], [0.14, 0.022], [0.03, 0.028], [0.013, 0.05]], x, 0, z, PALETTE.metal, 32),
          rod(0.011, 0.011, Math.max(shadeY - 0.05, 0.05), x, 0.04, z, PALETTE.metal, 10),
          // The spider that carries the shade, seen through its open top.
          ...shadeless([{ ...rod(0.014, 0.014, 0.03, x, shadeY + 0.13, z, PALETTE.metal, 12), finish: "matte" }]),
        ],
        glow: { at: { x, y: shadeY, z }, radii: [0.17, 0.13, 0.17], shape: "drum" },
      };
    }
    case "tableLamp": {
      // A table lamp stands on what is under it: placed high, its stem ran up to the ceiling.
      const shadeY = Math.min(Math.max(y, surface + 0.28), surface + 0.55);
      const h = Math.max(shadeY - surface - 0.08, 0.05);
      return {
        // A turned foot, round below and drawn in to a neck.
        body: [turned([[0, 0], [0.036, 0], [0.042, h * 0.06], [0.049, h * 0.18], [0.052, h * 0.32], [0.05, h * 0.46], [0.041, h * 0.62], [0.028, h * 0.76], [0.019, h * 0.88], [0.016, h]], x, surface, z, CANOPY, 28)],
        glow: { at: { x, y: shadeY, z }, radii: [0.085, 0.08, 0.085], shape: "drum" },
      };
    }
    case "pendant": {
      // Hung at least to head height: placed on the floor, its cord ran the room's height.
      const shadeY = Math.min(Math.max(y, 1.2), ceiling - 0.3);
      // Lit all over though a Cher's dish is opaque: from the camera above, a dark dish read as off.
      const r = radiusOf("pendant");
      return {
        body: shadeless([
          rod(0.004, 0.004, Math.max(ceiling - shadeY - 0.1, 0.02), x, shadeY + 0.1, z, BAR, 6),
          turned([[r * 0.42, 0], [r * 0.3, 0.018], [0.03, 0.03], [0.022, 0.06], [0, 0.062]], x, shadeY + 0.095, z, PALETTE.metal, 28),
          rod(0.06, 0.06, 0.02, x, ceiling - 0.02, z, CANOPY, 16),
        ]),
        glow: { at: { x, y: shadeY + 0.05, z }, radii: [r, 0.05, r], shape: "flare" },
        beam: { aim: DOWN.clone(), spread: spreadOf("pendant") },
      };
    }
    case "ceiling": {
      // The diffuser stands proud of its rim: under a plate, the camera from above saw a grey disc.
      const r = radiusOf("ceiling");
      return {
        body: shadeless([ring(r - 0.02, r, 0.012, x, ceiling - 0.012, z, CANOPY)]),
        glow: { at: { x, y: ceiling - 0.01, z }, radii: [r - 0.01, 0.012, r - 0.01], shape: "drum" },
        beam: { aim: DOWN.clone(), spread: spreadOf("ceiling") },
      };
    }
    case "go": {
      // A Go is a pebble on its cradle: wider than tall, lit all over. Cast from under it, its light
      // started inside the table and left the top dark.
      const domeY = surface + 0.06;
      return {
        body: [rod(0.085, 0.09, 0.012, x, surface, z, CANOPY, 24)],
        glow: { at: { x, y: domeY, z }, radii: [radiusOf("go"), 0.05, radiusOf("go")], shape: "globe", castFrom: domeY + 0.34 },
      };
    }
    case "spot":
      // Set in the ceiling: a trim ring round a lens that throws its light down. The lens stands
      // proud of the trim, since the camera only ever sees the ceiling from above.
      return {
        body: shadeless([ring(0.045, 0.065, 0.01, x, ceiling - 0.01, z, CANOPY)]),
        glow: { at: { x, y: ceiling - 0.004, z }, radii: [0.05, 0.008, 0.05], shape: "drum" },
        beam: { aim: DOWN.clone(), spread: spreadOf("downlight") },
      };
    default: {
      if (y < ceiling - CEILING_MOUNT_M) {
        return { body: [], glow: { at: { x, y, z }, radii: [BULB_RADIUS, BULB_RADIUS, BULB_RADIUS], shape: "globe" } };
      }
      // A bulb in a ceiling socket hangs from a short cord, as a bare smart bulb does.
      const bulbY = ceiling - BULB_DROP;
      const socket = bulbY + BULB_RADIUS * 0.7;
      return {
        body: shadeless([
          rod(0.022, 0.018, 0.05, x, socket, z, BAR, 12),
          rod(0.004, 0.004, ceiling - socket - 0.065, x, socket + 0.05, z, BAR, 6),
          rod(0.045, 0.045, 0.015, x, ceiling - 0.015, z, CANOPY, 20),
        ]),
        glow: { at: { x, y: bulbY, z }, radii: [BULB_RADIUS, BULB_RADIUS * 1.15, BULB_RADIUS], shape: "globe" },
      };
    }
  }
}

/** Turned to face the throw: the lit side of the fixture's local frame looks down -z. */
function oneSided(family: LampFamily, at: ScenePoint, surface: number, ceiling: number, facing: number, lying: boolean): LampFixture {
  const place = new Matrix4().makeTranslation(at.x, 0, at.z).multiply(new Matrix4().makeRotationY(-facing));
  const turn = new Quaternion().setFromAxisAngle(UP, -facing);
  const local = (x: number, y: number, z: number): ScenePoint => {
    const p = new Vector3(x, y, z).applyMatrix4(place);
    return { x: p.x, y: p.y, z: p.z };
  };
  const throwAt = (tilt: number) => new Vector3(0, Math.sin(tilt), -Math.cos(tilt)).applyQuaternion(turn);
  const tilted = (tilt: number) => turn.clone().multiply(new Quaternion().setFromAxisAngle(SIDE, tilt - Math.PI / 2));
  const body: Part[] = [];
  let glow: LampGlow;
  let beam: LampFixture["beam"];
  switch (family) {
    case "playBar": {
      // A Play bar stands about 25 cm tall on its foot and lights the wall behind it, its front dark;
      // one placed higher hangs on the wall.
      const half = (FIXTURE_LIGHT.playBar.length ?? 0.25) / 2;
      if (lying) {
        const low = at.y - surface < half + 0.03 ? surface + 0.008 : at.y - 0.02;
        body.push(block(half * 2, 0.04, 0.036, 0, low, 0, BAR, 0.008));
        if (low - surface < 0.03) for (const side of SIDES) body.push(block(0.024, 0.01, 0.05, side * half * 0.6, surface, 0, BAR, 0.003));
        glow = { at: local(0, low + 0.02, -0.021), radii: [half * 0.96, 0.017, 0.004], shape: "bar", rotation: turn };
        beam = throwOf("playBar", throwAt);
        break;
      }
      const y = Math.max(at.y, surface + 0.05);
      const bottom = Math.max(surface, y - half);
      body.push(block(0.04, half * 2, 0.036, 0, bottom, 0, BAR, 0.008));
      if (bottom - surface < 0.03) body.push(block(0.07, 0.012, 0.06, 0, surface, 0, BAR, 0.004));
      glow = { at: local(0, bottom + half, -0.021), radii: [0.017, half * 0.96, 0.004], shape: "bar", rotation: turn };
      beam = throwOf("playBar", throwAt);
      break;
    }
    case "signe": {
      // Signe's light is its back: a lit spine up a dark pole, washing the wall it leans to.
      // On a table or a shelf it is the short one.
      const [height, lit] = surface > ON_FLOOR_M ? [SIGNE_TABLE.height, SIGNE_TABLE.lit / 2] : [1.45, half("signe")];
      body.push(turned([[0, 0], [0.056, 0], [0.06, 0.004], [0.06, 0.03], [0.055, 0.035], [0, 0.036]], 0, surface, 0, BAR, 32), block(0.03, height, 0.03, 0, surface + 0.015, 0, BAR, 0.006));
      glow = { at: local(0, surface + 0.015 + height / 2, -0.017), radii: [0.012, lit, 0.004], shape: "bar", rotation: turn };
      beam = throwOf("signe", throwAt);
      break;
    }
    case "iris": {
      // Iris: a round glass shade held tilted back in a ring on a low base, its light thrown up and out.
      const { tilt } = FIXTURE_LIGHT.iris.throw!;
      const r = radiusOf("iris");
      const centreY = surface + 0.11;
      const rim = ring(r - 0.004, r + 0.008, 0.016, 0, -0.008, 0, CANOPY, 40);
      rim.geometry.rotateX(tilt - Math.PI / 2);
      rim.geometry.translate(0, centreY, 0);
      body.push(rim, turned([[0, 0], [0.058, 0], [0.06, 0.008], [0.05, 0.018], [0.014, 0.026]], 0, surface, 0, CANOPY, 24), block(0.018, centreY - surface - 0.02, 0.018, 0, surface, 0.035, CANOPY, 0.006));
      glow = { at: local(0, centreY, 0), radii: [r, 0.045, r], shape: "globe", rotation: tilted(tilt) };
      beam = throwOf("iris", throwAt);
      break;
    }
    case "spot": {
      const headY = Math.max(at.y, surface + 0.12);
      const standing = headY - surface <= SPOT_STAND_M;
      const { tilt } = FIXTURE_LIGHT[standing ? "spot" : "hungSpot"].throw!;
      // A can with its lens at the mouth, turned the way it throws: a ball said nothing of that.
      const aimed = (k: number) => [0, headY + Math.sin(tilt) * k, -Math.cos(tilt) * k] as const;
      body.push(bar(aimed(-0.055), aimed(0.045), 0.034, 0.046, BAR, 20));
      const [, lensY, lensZ] = aimed(0.047);
      glow = { at: local(0, lensY, lensZ), radii: [0.04, 0.006, 0.04], shape: "drum", rotation: tilted(tilt) };
      if (standing) {
        body.push(rod(0.04, 0.045, 0.02, 0, surface, 0, BAR, 12), rod(0.01, 0.01, Math.max(headY - surface - 0.06, 0.02), 0, surface + 0.02, 0, BAR, 6));
        beam = throwOf("spot", throwAt);
        break;
      }
      // Stood on the desk below, a spot at head height grew a two-metre pole.
      shadeless(body);
      body.push(
        ...shadeless([
          rod(0.008, 0.008, Math.max(ceiling - headY - 0.04, 0.02), 0, headY + 0.04, 0, BAR, 6),
          rod(0.035, 0.035, 0.015, 0, ceiling - 0.015, 0, CANOPY, 16),
        ]),
      );
      beam = throwOf("hungSpot", throwAt);
      break;
    }
    case "wall": {
      const y = Math.max(at.y, surface + 0.15);
      const { height = 0.24 } = FIXTURE_LIGHT.wall;
      glow = { at: local(0, y, 0), radii: [radiusOf("wall"), height / 2, 0.042], shape: "bar", rotation: turn };
      // Its light leaves above and below a plate that hides the lamp from the room.
      for (const z of [0.046, -0.046]) body.push(block(radiusOf("wall") * 2 + 0.012, height - 0.013, 0.012, 0, y - height / 2 - 0.002, z, CANOPY, 0.004));
      for (const side of SIDES) body.push(block(0.008, height - 0.013, 0.088, side * (radiusOf("wall") + 0.002), y - height / 2 - 0.002, 0, CANOPY, 0.003));
      beam = throwOf("wall", throwAt);
      const { back } = FIXTURE_LIGHT.wall;
      transformParts(body, place);
      return { body, glow, beam, back: back && { aim: throwAt(back.tilt), spread: back.spread } };
    }
    default: {
      // Bloom: an opaque bowl tipped on its foot, its lens thrown up the wall in front of it.
      const { tilt } = FIXTURE_LIGHT.bloom.throw!;
      const r = radiusOf("bloom");
      const centreY = surface + 0.072;
      const round = Array.from({ length: 9 }, (_, i) => [r * Math.sin((i * Math.PI) / 16), 0.008 - 0.06 * Math.cos((i * Math.PI) / 16)] as const);
      const bowl = turned([...round, [r, 0.03], [r - 0.004, 0.034]], 0, 0, 0, CANOPY, 32);
      bowl.geometry.rotateX(tilt - Math.PI / 2);
      bowl.geometry.translate(0, centreY, 0);
      body.push(bowl, turned([[0, 0], [0.048, 0], [0.05, 0.006], [0.036, 0.022], [0, 0.03]], 0, surface, 0, CANOPY, 24));
      glow = { at: local(0, centreY + Math.sin(tilt) * 0.03, -Math.cos(tilt) * 0.03), radii: [r - 0.004, 0.009, r - 0.004], shape: "drum", rotation: tilted(tilt) };
      beam = throwOf("bloom", throwAt);
      break;
    }
  }
  transformParts(body, place);
  return { body, glow, beam };
}

const half = (family: LampFamily) => (FIXTURE_LIGHT[family].length ?? 0) / 2;
const radiusOf = (family: LampFamily) => (FIXTURE_LIGHT[family].diameter ?? 0) / 2;
const spreadOf = (family: LampFamily | "downlight") => FIXTURE_LIGHT[family].throw?.spread ?? 1;

function throwOf(family: LampFamily | "hungSpot", throwAt: (tilt: number) => Vector3): LampFixture["beam"] {
  const light = FIXTURE_LIGHT[family].throw;
  return light && { aim: throwAt(light.tilt), spread: light.spread };
}

/** What hangs overhead, or is joined only by a lit part, which casts none: its shadow lay loose. */
function shadeless(parts: Part[]): Part[] {
  for (const part of parts) part.castShadow = false;
  return parts;
}

const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);
const SIDE = new Vector3(1, 0, 0);
