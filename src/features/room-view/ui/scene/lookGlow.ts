// The lit parts of the looks (`looks.ts`): one mesh for all of them, each zone in its own channel's colour. In their
// chunk, so three's classes and the scene's own functions are handed to it.
import type { BufferAttribute, Mesh, MeshBasicMaterial } from "three";

import type { Lamp } from "./glow";
import type { LookTools } from "./lookRoom";
import type { Part } from "./parts";

export interface LitZone {
  parts: Part[];
  /** What it is coloured by. */
  lamp: Lamp;
  gain: number;
}

export interface LookGlow {
  mesh: Mesh;
  paint(lampColour: number | null, level: number, palette?: readonly number[]): void;
}

export function buildLookGlow({ Color, BLOOM_LAYER, lampHue, litMaterial, mergeParts }: LookTools, zones: readonly LitZone[]): LookGlow | null {
  const counts = zones.map(({ parts }) => parts.reduce((sum, { geometry }) => sum + geometry.getAttribute("position").count, 0));
  const material = litMaterial();
  // Over its own frosted shape, vertex on vertex.
  material.polygonOffset = true;
  material.polygonOffsetFactor = material.polygonOffsetUnits = -1;
  const mesh = mergeParts(zones.flatMap(({ parts }) => parts), material, false);
  if (!mesh) return null;
  mesh.castShadow = mesh.receiveShadow = false;
  mesh.layers.enable(BLOOM_LAYER);
  const colours = mesh.geometry.getAttribute("color") as BufferAttribute;
  const tone = Float32Array.from(colours.array);
  const white = new Color(0xffffff);
  const colour = new Color();
  const painted: number[] = [];
  return {
    mesh,
    paint(lampColour, level, palette) {
      mesh.visible = level > 0.004;
      // As the light on the wall behind them goes down: any steeper, a dimmed panel was a dark patch in it.
      (mesh.material as MeshBasicMaterial).color.setScalar(level);
      let at = 0;
      zones.forEach(({ lamp, gain }, i) => {
        const end = at + counts[i]!;
        const is = lampHue(colour, lamp, 0, lampColour, palette).getHex();
        // A live picture asks this at every frame, and most zones keep theirs.
        if (painted[i] !== is) {
          painted[i] = is;
          colours.needsUpdate = true;
          colour.lerp(white, 0.12).multiplyScalar(gain);
          for (let v = at; v < end; v++) colours.setXYZ(v, tone[v * 3]! * colour.r, tone[v * 3 + 1]! * colour.g, tone[v * 3 + 2]! * colour.b);
        }
        at = end;
      });
    },
  };
}
