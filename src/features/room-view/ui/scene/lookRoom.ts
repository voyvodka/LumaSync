// The looks (`looks.ts`) as they stand in a room, and the one module their chunk is entered by. Nothing is imported
// from the 3D room's chunk but types: what is needed of it comes as `LookTools`.
import type { Box3, Color, Matrix4, Quaternion, Vector3 } from "three";

import { type DeviceLook, isDevice } from "../../model/deviceLooks";
import type { LampLook } from "../../model/lampLooks";
import type { PickLeg } from "../../model/picking";
import type { ScenePoint } from "../../model/roomSpace";
import type { AccentKit } from "./accentKit";
import type { glowPass } from "./bloom";
import type * as Devices from "./devices";
import type { Lamp, lampHue, lampLevel, litMaterial } from "./glow";
import { buildLookGlows, type LitZone, type LookGlow } from "./lookGlow";
import { look } from "./looks";
import type { LampFixture } from "./lamps";
import type { mergeParts, Part } from "./parts";

export interface LookTools {
  kit: AccentKit;
  Box3: typeof Box3;
  Color: typeof Color;
  Matrix4: typeof Matrix4;
  Quaternion: typeof Quaternion;
  Vector3: typeof Vector3;
  BLOOM_LAYER: number;
  FROST: number;
  lampHue: typeof lampHue;
  lampLevel: typeof lampLevel;
  litMaterial: typeof litMaterial;
  mergeParts: typeof mergeParts;
  glowPass: typeof glowPass;
  /** The devices' shapes, once a room with one has asked for them. */
  devices?: typeof Devices;
}

export interface LookPlacing {
  /** Where its zones are, first to last. */
  spots: readonly ScenePoint[];
  /** Their channels' places in the room's list. */
  stops: readonly number[];
  surface: number;
  ceiling: number;
  /** How far the wall it faces is, and which it is. */
  wall: number;
  edge: number;
  facing: number;
  colourOf(stop: number): number;
  outside: boolean;
  /** Its object id. */
  id: string;
  /** Of a device: which of its shapes, and how far a pair stands apart. */
  variant: number;
  apart: number;
}

export interface StoodLook {
  /** What its real light is cast by. */
  lamp: Lamp;
  parts: Part[];
  pick: { centre: ScenePoint; half: [number, number, number]; angle: number; legs?: PickLeg[]; turns?: true };
  /** It lies on its wall, and goes out of sight with it. */
  onWall: boolean;
  /** As it is at another place. */
  held(at: ScenePoint): LampFixture;
}

export interface LookRoom {
  /** Null for a rope whose zones say how it runs, which is drawn there as a strip is, and for a device without its shapes. */
  stand(kind: LampLook | DeviceLook, at: ScenePoint, placing: LookPlacing): StoodLook | null;
  /** The patches they leave on the walls. */
  spills: Lamp[];
  /** How high the walls behind them have to stand. */
  top(): number;
  glow(): LookGlow[];
}

/** How far a wall goes on over a look that lies on it. */
const CLEAR = 0.1;
/** How far what lies on a wall reaches from its middle, up and down: it goes through no floor. */
const REACH_M = 0.4;
/** Zones further apart than this say how a rope runs. */
const LAID_M = 0.05;
/** The lit part of a device with its light off: a clouded strip in its case, where a lamp's is a pale shade. */
const OFF = 0x55585e;
/** A device this far over what is under it is held there by something, and not put down. */
const AFLOAT_M = 0.2;
/** Further off than this it is on no wall, and hangs where it is. */
const ON_WALL_M = 0.6;

export function lookRoom(tools: LookTools): LookRoom {
  const { kit, Box3, Matrix4, Quaternion, Vector3, FROST, devices } = tools;
  const zones: LitZone[] = [];
  const quiet: LitZone[] = [];
  const spills: Lamp[] = [];
  let top = 0;
  return {
    spills,
    top: () => top,
    glow: () => buildLookGlows(tools, zones, quiet),
    stand(kind, point, { spots, stops: said, surface, ceiling, wall, edge, facing, colourOf, outside, id, variant, apart }) {
      const [first, last] = [spots[0]!, spots[spots.length - 1]!];
      const [dx, dy, dz] = [last.x - first.x, last.y - first.y, last.z - first.z];
      if (kind === "neonRope" && spots.some((spot) => Math.hypot(spot.x - first.x, spot.y - first.y, spot.z - first.z) > LAID_M)) return null;
      // Drawn from left to right as one faces its wall, or up.
      const isTurned = !isDevice(kind) && (kind === "glowColumn" || kind === "wallWasher" ? dy < 0 : dx * Math.cos(facing) + dz * Math.sin(facing) < -1e-6);
      const stops = isTurned ? [...said].reverse() : said;
      if (isDevice(kind) && !devices) return null;
      const drawn = isDevice(kind) ? devices!.device(kit, kind, { surface: point.y - surface > AFLOAT_M ? point.y : surface, variant, apart }) : look(kit, kind, { y: Math.min(Math.max(point.y, REACH_M), Math.max(ceiling - REACH_M, REACH_M)), surface, ceiling, wall: wall > ON_WALL_M ? 0.02 : wall });
      const place = new Matrix4().makeTranslation(point.x, 0, point.z).multiply(new Matrix4().makeRotationY(-facing));
      const turn = new Matrix4().extractRotation(place);
      const at = (p: readonly [number, number, number]) => new Vector3(...p).applyMatrix4(place);
      const lit = drawn.zones.flat();
      const box = new Box3();
      for (const { geometry } of [...lit, ...drawn.body]) {
        geometry.computeBoundingBox();
        box.union(geometry.boundingBox!);
        geometry.applyMatrix4(place);
      }
      const onWall = drawn.onWall === true && wall <= ON_WALL_M;
      if (onWall) top = Math.max(top, box.max.y + CLEAR);
      const n = drawn.zones.length;
      // More channels than zones: each zone shines by all of its share, not by the first of them.
      const by = (from: number, to: number) => {
        const [a, b] = [Math.floor(from), Math.ceil(to)].map((zone) => Math.floor((zone * stops.length) / n)) as [number, number];
        const own = stops.slice(a, Math.max(b, a + 1));
        return { color: colourOf(own[0]!), stops: own };
      };
      const own = { at: point, radii: [0.04, 0.04, 0.04] as Lamp["radii"], shape: "own" as const, outside };
      const into = isDevice(kind) ? quiet : zones;
      drawn.zones.forEach((parts, i) => into.push({ parts, lamp: { ...own, ...by(i, i + 1), part: [i / n, (i + 1) / n] }, gain: drawn.gain, wall: onWall ? edge : undefined, owner: id }));
      for (const { part, from, to } of drawn.cast ?? []) {
        part.geometry.applyMatrix4(place);
        into.push({ parts: [part], lamp: { ...own, ...by(from, to), part: [from / n, to / n] }, gain: drawn.gain, owner: id });
      }
      for (const { at: from, radii, from: a, to: b, share } of drawn.spill) {
        spills.push({ ...own, at: at(from), radii: [...radii], rotation: new Quaternion().setFromRotationMatrix(turn), spill: share, ...by(a, b) });
      }
      const { beam } = drawn;
      const size = box.getSize(new Vector3()).multiplyScalar(0.5);
      const half: Lamp["radii"] = [size.x, Math.max(size.y, 0.02), Math.max(size.z, 0.02)];
      const centre = at(box.getCenter(new Vector3()).toArray());
      return {
        parts: [...drawn.body, ...lit.map(({ geometry }): Part => ({ geometry: geometry.clone(), color: isDevice(kind) ? OFF : FROST, finish: "matte", castShadow: false }))],
        pick: {
          centre,
          half,
          angle: facing,
          ...(isDevice(kind) && { turns: true as const }),
          ...(drawn.apart && { legs: drawn.apart.map((box): PickLeg => ({ centre: at(box.at), half: [...box.half], angle: facing })) }),
        },
        onWall,
        held: ({ x, y, z }) => ({ body: [], glow: { at: { x: x + centre.x - point.x, y: y + centre.y - point.y, z: z + centre.z - point.z }, radii: half, shape: "bar" } }),
        lamp: {
          ...own,
          at: at(drawn.at),
          ...by(0, n),
          strength: drawn.strength,
          ...(beam && { beam: { aim: new Vector3(...beam.aim).normalize().transformDirection(turn), spread: beam.spread } }),
        },
      };
    },
  };
}
