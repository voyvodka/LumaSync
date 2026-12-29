// The lit parts of the looks (`looks.ts`): one mesh for all of them, each zone in its own channel's colour. In their
// chunk, so three's classes and the scene's own functions are handed to it.
import type { BufferAttribute, Mesh } from "three";

import type { Lamp, SentLight } from "./glow";
import type { Span } from "./lift";
import type { LookTools } from "./lookRoom";
import type { Part } from "./parts";

export interface LitZone {
  parts: Part[];
  /** What it is coloured by. */
  lamp: Lamp;
  gain: number;
  /** The wall it lies on, by edge; absent for one that stands or hangs. */
  wall?: number;
  /** What is lifted out with it, by object id. */
  owner?: string;
}

export interface LookGlow {
  mesh: Mesh;
  paint(lampColour: number | null, level: number, palette?: readonly number[], sent?: SentLight): void;
  /** What of it lies on that wall, to go out of sight with it. */
  onWall(edge: number): Span[];
  /** What of it is that light's. */
  of(owner: string): Span[];
}

/** What the glow pass gets of a device's light: a line on a case is no lamp, and a halo hid what it is on. */
const QUIET_GLOW = 0.1;

/** The lamps' lit parts and the devices', which are apart for the glow pass alone. */
export function buildLookGlows(tools: LookTools, lamps: readonly LitZone[], devices: readonly LitZone[]): LookGlow[] {
  return [buildLookGlow(tools, lamps, false), buildLookGlow(tools, devices, true)].filter((each) => each !== null);
}

function buildLookGlow({ Color, BLOOM_LAYER, glowPass, lampHue, lampLevel, litMaterial, mergeParts }: LookTools, zones: readonly LitZone[], quiet: boolean): LookGlow | null {
  const counts = zones.map(({ parts }) => parts.reduce((sum, { geometry }) => sum + geometry.getAttribute("position").count, 0));
  const material = litMaterial();
  // Over its own frosted shape, vertex on vertex.
  material.polygonOffset = true;
  material.polygonOffsetFactor = material.polygonOffsetUnits = -1;
  const mesh = mergeParts(zones.flatMap(({ parts }) => parts), material, false);
  if (!mesh) return null;
  mesh.castShadow = mesh.receiveShadow = false;
  mesh.layers.enable(BLOOM_LAYER);
  if (quiet) mesh.onBeforeRender = () => void material.color.setScalar(glowPass.on ? QUIET_GLOW : 1);
  const colours = mesh.geometry.getAttribute("color") as BufferAttribute;
  const tone = Float32Array.from(colours.array);
  const white = new Color(0xffffff);
  const colour = new Color();
  const painted: string[] = [];
  const starts = counts.map((_, i) => counts.slice(0, i).reduce((sum, count) => sum + count, 0));
  return {
    mesh,
    onWall: (edge) => zones.flatMap(({ wall }, i) => (wall === edge ? [{ mesh, start: starts[i]!, count: counts[i]! }] : [])),
    of: (id) => zones.flatMap(({ owner }, i) => (owner === id ? [{ mesh, start: starts[i]!, count: counts[i]! }] : [])),
    paint(lampColour, level, palette, sent) {
      mesh.visible = false;
      zones.forEach(({ lamp, gain }, i) => {
        const [at, end] = [starts[i]!, starts[i]! + counts[i]!];
        // As the light on the wall behind them goes down: any steeper, a dimmed panel was a dark patch in it.
        const own = lampLevel(lamp, 0, level, sent);
        mesh.visible ||= own > 0.004;
        const is = `${lampHue(colour, lamp, 0, lampColour, palette, sent).getHex()}:${own}`;
        // A live picture asks this at every frame, and most zones keep theirs.
        if (painted[i] !== is) {
          painted[i] = is;
          colours.needsUpdate = true;
          colour.lerp(white, 0.12).multiplyScalar(gain * own);
          for (let v = at; v < end; v++) colours.setXYZ(v, tone[v * 3]! * colour.r, tone[v * 3 + 1]! * colour.g, tone[v * 3 + 2]! * colour.b);
        }
      });
    },
  };
}
