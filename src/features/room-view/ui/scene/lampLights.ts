// A fixed count, spares dark: the light count is part of the shader programs, and a count that
// followed the lamps recompiled the room on every added lamp.
import { Color, type Light, type Object3D, PointLight, SpotLight } from "three";

import { type Lamp, lampHue, lampLevel, type SentLight, type WallPlane } from "./glow";

export const LAMP_LIGHTS = 6;
/** One-sided fixtures (a Play bar, an Iris) throw a cone; past these they fall back to a point. */
export const LAMP_SPOTS = 3;
// Cube shadow maps, redrawn only when a wall cuts: the cost is memory.
const SHADOW_LAMPS = 3;
const SHADOW_MAP = 256;
/** A cone thrown down shadows with one 2D map, cheaper than a point's cube. */
const SPOT_SHADOW_MAP = 512;
const INTENSITY = 4.6;
// Gentler than the square: a table lamp burnt its table white and left the far wall dark.
const POINT_DECAY = 1.25;
const SPOT_INTENSITY = 9;
/** The most a cone may put on the wall it faces: a bar a hand from it burnt a hard white disc there. */
const SPOT_ON_WALL = 4.5;
/** A long source's cone leaves a round spot from its middle, so its painted stripe does most of the work. */
const LINE_SHARE = 0.4;
/** A point light by a wall is drawn from this far into the room, for the same reason. */
const POINT_CLEAR = 0.55;
const MIN_LIGHT_Y = 0.3;
/** How far behind its lit part a cone starts, so the fixture's own body does not catch it. */
const SPOT_SETBACK = 0.03;

export interface LampLights {
  /** The lights and the spots' targets, to add to the scene. */
  objects: Object3D[];
  /** Every lit lamp in one colour (or each its own, `null`) at `level`, 0 dark to 1 full; a palette
   *  gives lamp i stop i mod n. */
  paint(lampColour: number | null, level: number, palette?: readonly number[], sent?: SentLight): void;
}

/** How far a point stands in front of a wall, or null where the wall does not reach. */
function wallAway(wall: WallPlane, at: { x: number; y: number; z: number }): number | null {
  if (Math.abs((wall.normal.z !== 0 ? at.x : at.z) - wall.centre) > wall.halfLength) return null;
  const away = wall.offset + at.x * wall.normal.x + at.z * wall.normal.z;
  return away > -0.05 ? away : null;
}

export function lampLights(lamps: Lamp[], roomReach: number, shadows: boolean, walls: readonly WallPlane[] = []): LampLights {
  const inside = lamps.filter((lamp) => !lamp.outside);
  // A light thrown down reads nearly as well from a point; one thrown sideways does not, so it goes first.
  const down = (lamp: Lamp) => (lamp.beam?.aim.y ?? 0) < -0.9;
  const coned = inside
    .filter((lamp) => lamp.beam)
    .sort((a, b) => Number(down(a)) - Number(down(b)))
    .slice(0, LAMP_SPOTS);
  const round = inside.filter((lamp) => !coned.includes(lamp)).slice(0, LAMP_LIGHTS);
  for (const lamp of [...coned, ...round]) lamp.litByLight = true;
  /** How strong a cone burns: held down by how near the wall it lands on is. */
  const thrown = (lamp: Lamp) => {
    const { aim } = lamp.beam!;
    let nearest = Number.POSITIVE_INFINITY;
    for (const wall of walls) {
      const away = wallAway(wall, lamp.at);
      const toward = -aim.dot(wall.normal);
      if (away !== null && toward > 0.05) nearest = Math.min(nearest, Math.max(away, 0.05) / toward);
    }
    return Math.min(SPOT_INTENSITY, SPOT_ON_WALL * nearest * nearest) * (lamp.radii[1] >= 0.1 ? LINE_SHARE : 1);
  };
  const colour = new Color();
  const order = new Map(lamps.map((lamp, i) => [lamp, i]));

  const points = Array.from({ length: LAMP_LIGHTS }, (_, i) => {
    const lamp = round[i];
    const light = new PointLight(0xffffff, 0, roomReach, POINT_DECAY);
    light.castShadow = shadows && i < SHADOW_LAMPS && lamp !== undefined;
    if (light.castShadow) {
      light.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP);
      light.shadow.radius = 8;
      light.shadow.bias = -0.002;
      light.shadow.camera.near = 0.05;
      // At full strength a lamp's shadow cut black wedges up the walls.
      light.shadow.intensity = 0.4;
    }
    if (lamp) {
      // Just under the lit part, so a ceiling light's own canopy does not shadow the whole room; never
      // at the floor, where it grazed the planks into bright seams.
      light.position.set(lamp.at.x, Math.max(lamp.castFrom ?? lamp.at.y - Math.max(lamp.radii[1], 0.02) - 0.03, MIN_LIGHT_Y), lamp.at.z);
      for (const wall of walls) {
        const away = wallAway(wall, light.position);
        if (away !== null && away < POINT_CLEAR) light.position.addScaledVector(wall.normal, POINT_CLEAR - away);
      }
    } else {
      light.position.set(0, -10, 0);
    }
    return light;
  });

  const spots = Array.from({ length: LAMP_SPOTS }, (_, i) => {
    const lamp = coned[i];
    const light = new SpotLight(0xffffff, 0, roomReach, lamp?.beam?.spread ?? 1, 1, 2);
    if (lamp?.beam) {
      const { aim } = lamp.beam;
      // Down from a ceiling the cone starts under the lens: set back, it lit the trim's top a hot spot.
      const setback = down(lamp) ? -0.02 : SPOT_SETBACK;
      light.position.set(lamp.at.x - aim.x * setback, lamp.at.y - aim.y * setback, lamp.at.z - aim.z * setback);
      light.castShadow = shadows && down(lamp);
      if (light.castShadow) {
        light.shadow.mapSize.set(SPOT_SHADOW_MAP, SPOT_SHADOW_MAP);
        light.shadow.radius = 6;
        light.shadow.bias = -0.002;
        light.shadow.camera.near = 0.05;
        light.shadow.intensity = 0.4;
      }
      light.target.position.set(lamp.at.x + aim.x, lamp.at.y + aim.y, lamp.at.z + aim.z);
    } else {
      light.position.set(0, -10, 0);
      light.target.position.set(0, -11, 0);
    }
    return light;
  });

  const paint: LampLights["paint"] = (lampColour, level, palette, sent) => {
    const light = (target: Light, lamp: Lamp, intensity: number) => {
      const at = order.get(lamp) ?? 0;
      target.color.copy(lampHue(colour, lamp, at, lampColour, palette, sent));
      target.intensity = intensity * lampLevel(lamp, at, level, sent);
    };
    round.forEach((lamp, i) => points[i] && light(points[i], lamp, INTENSITY * (lamp.strength ?? 1)));
    coned.forEach((lamp, i) => spots[i] && light(spots[i], lamp, thrown(lamp) * (lamp.strength ?? 1)));
  };
  paint(null, 1);
  return { objects: [...points, ...spots, ...spots.map((spot) => spot.target)], paint };
}
