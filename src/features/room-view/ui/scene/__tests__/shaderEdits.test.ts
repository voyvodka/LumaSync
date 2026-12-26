import { type Material, Mesh, MeshBasicMaterial, type Object3D, ShaderChunk, ShaderLib, Texture, Vector3 } from "three";
import { describe, expect, it, vi } from "vitest";

import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { classifyFurniture } from "../../../model/furnitureModel";
import { buildBeams } from "../beams";
import { type FinishKind, finishMaterial } from "../finishes";
import { buildGlow } from "../glow";
import { createLiveColours, readsLive } from "../liveColours";
import { buildScreen } from "../screen";

const SOURCE = { MeshStandardMaterial: ShaderLib.standard, MeshLambertMaterial: ShaderLib.lambert, MeshBasicMaterial: ShaderLib.basic } as const;

/** Compiles `material` against three's own shaders and says which of its edits found nothing to edit. */
function missed(material: Material): { edits: number; lost: string[] } {
  const { vertexShader, fragmentShader } = SOURCE[material.type as keyof typeof SOURCE];
  const spy = vi.spyOn(String.prototype, "replace");
  let edits: { text: string; anchor: string }[];
  try {
    material.onBeforeCompile({ uniforms: {}, vertexShader, fragmentShader } as never, null as never);
    edits = spy.mock.contexts.map((text, i) => ({ text: String(text), anchor: String(spy.mock.calls[i]![0]) }));
  } finally {
    spy.mockRestore();
  }
  // The build ships three's shaders lean and leaves only a directive as it is written (`leanShaders`).
  const lost = edits.filter(({ text, anchor }) => !text.includes(anchor) || !anchor.startsWith("#include <")).map(({ anchor }) => anchor);
  return { edits: edits.length, lost };
}

const materialsIn = (object: Object3D) => {
  const found = new Set<Material>();
  object.traverse((child) => child instanceof Mesh && found.add(child.material as Material));
  return [...found];
};

// Every edit replaces a line of three's own shader text: an update that renames one would drop the floor's
// seams or the screen's picture without a word.
describe("the room's shader edits", () => {
  const kinds: FinishKind[] = ["fabric", "wood", "metal", "satin", "matte", "leaf", "plank", "slab"];
  it.each(kinds)("find every line they replace: %s", (kind) => {
    expect(missed(finishMaterial(kind, { lambert: false })).lost).toEqual([]);
    expect(missed(finishMaterial(kind, { lambert: false })).edits).toBeGreaterThan(3);
    expect(missed(finishMaterial(kind, { lambert: true })).lost).toEqual([]);
  });

  it("find every line they replace: a second monitor's glass", () => {
    expect(missed(finishMaterial("glass", { lambert: false }))).toEqual({ edits: 4, lost: [] });
    expect(ShaderLib.basic.fragmentShader).toContain("uniform vec3 diffuse");
  });

  // What the added lines read: a renamed one is a shader that does not compile, and a surface not drawn.
  it("read only names three still has", () => {
    const all = Object.values(ShaderChunk).join("\n") + ShaderLib.standard.fragmentShader + ShaderLib.standard.vertexShader;
    for (const name of ["material.specularColorBlended", "vec3 specularColor", "geometryViewDir", "geometryNormal", "radiance", "hemisphereLights", "roughnessFactor", "objectNormal", "transformed"]) {
      expect(all, name).toContain(name);
    }
  });

  it("find the line they replace: a lamp's lit shape", () => {
    const glow = buildGlow([{ at: { x: 0, y: 1, z: 0 }, radii: [0.1, 0.1, 0.1], color: 0xffffff }], [], 2.5, new Texture())!;
    expect(missed(glow.objects[0]!.material as Material)).toEqual({ edits: 1, lost: [] });
    expect(ShaderLib.basic.fragmentShader).toContain("vec3 outgoingLight");
  });

  it("find every line they replace: the screen, its light and a lamp's cone", () => {
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      tvAnchor: { x: 1, y: 0.05, width: 1.4, height: 0.05 },
      usbStrips: [{ stripId: "s", startX: 1, startY: 0.05, endX: 2.4, endY: 0.05, ledCount: 60 }],
    };
    const layout: LedCalibrationConfig = { counts: { top: 4, right: 2, bottom: 4, left: 2 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 12 };
    const screen = buildScreen(config, classifyFurniture(config), undefined, () => ({ layout }))!;
    const leds = [screen.rim!.group, screen.rim!.through].flatMap(materialsIn).filter((material) => material.customProgramCacheKey().startsWith("lm-led"));
    expect(leds).toHaveLength(2);
    const beams = buildBeams([{ at: { x: 0, y: 1, z: 0 }, radii: [0.05, 0.05, 0.05], color: 0xffffff, beam: { aim: new Vector3(0, 0, -1), spread: 0.4 } }], { w: 4, d: 4, h: 2.5 })!;
    const cones = materialsIn(beams.group);
    expect(cones.length).toBeGreaterThan(0);
    const strip = readsLive(new MeshBasicMaterial(), createLiveColours(["s"]).row("s"));
    for (const material of [strip, screen.panel.material, ...materialsIn(screen.spill({ width: 4, top: 2 })), ...leds, ...cones]) {
      const { edits, lost } = missed(material);
      expect(lost).toEqual([]);
      expect(edits).toBeGreaterThan(2);
    }
  });
});
