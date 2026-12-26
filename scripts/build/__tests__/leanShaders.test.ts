import { readFileSync } from "node:fs";

import { ShaderChunk } from "three";
import { describe, expect, it } from "vitest";

import { FRESNEL_OFFSET } from "../../../src/features/room-view/ui/scene/bloom";
import { LEFT_OUT, leanGlsl, leanShaders, leanThree } from "../leanShaders";

const chunks: Record<string, string> = ShaderChunk;
const three = readFileSync("./node_modules/three/build/three.module.js", "utf-8");

const withoutComments = (glsl: string) => glsl.replace(/\/\/[^\n]*/g, "");
/** A directive whole, since its spaces count; every other line as the tokens a compiler reads. */
const tokens = (glsl: string) =>
  withoutComments(glsl)
    .split("\n")
    .map((line) => line.trim())
    .flatMap((line) => (line.startsWith("#") ? [line] : (line.match(/[A-Za-z_]\w*|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\w*|[-+*/%<>=!&|^]?=|&&|\|\||<<|>>|\+\+|--|\S/g) ?? [])));

const build = (code: string, id: string) => {
  const errors: string[] = [];
  const transform = leanShaders().transform as (this: { error: (message: string) => void }, code: string, id: string) => { code: string } | null;
  const built = transform.call({ error: (message) => errors.push(message) }, code, id);
  return { errors, code: built?.code ?? code };
};

describe("the shaders the build ships", () => {
  it.each(Object.keys(chunks))("read the same to a compiler: %s", (name) => {
    expect(tokens(leanGlsl(chunks[name]!))).toEqual(tokens(chunks[name]!));
  });

  it("keep a directive's spaces and lose the rest", () => {
    expect(leanGlsl("#define A ( b )\n\t// why\n\tfloat x = - a * ( b - -c ); // so\n")).toBe("#define A ( b )\nfloat x=- a*(b - -c);\n");
  });

  // Every other edit replaces an `#include`, which stays as it is (`shaderEdits.test.ts`).
  it("still hold the line the room's curve replaces, as the app ships it", () => {
    const line = leanGlsl(FRESNEL_OFFSET);
    expect(leanGlsl(chunks.tonemapping_pars_fragment!)).toContain(line);
    const bloom = "src/features/room-view/ui/scene/bloom.ts";
    expect(build(readFileSync(`./${bloom}`, "utf-8"), `C:/app/${bloom}`).code).toContain(line);
  });

  it("leave out what the list names, and nothing else", () => {
    const lean = leanThree(three);
    const emptied = lean.match(/^(?:var|const) [\w$]+ = "";$/gm) ?? [];
    expect(emptied).toHaveLength(LEFT_OUT.programs.length + LEFT_OUT.features.length);
  });

  it("stop the build when three has no shader by a listed name", () => {
    expect(() => leanThree(three.replace("\tsprite_frag:", "\tsprite_fragment:"))).toThrow('"sprite_frag"');
  });

  it("include no part of a program left out", () => {
    const gone = new Set<string>(LEFT_OUT.programs);
    for (const [name, glsl] of Object.entries(chunks)) {
      if (gone.has(name)) continue;
      const included = [...glsl.matchAll(/#include +<(\w+)>/g)].map((match) => match[1]!);
      expect(included.filter((part) => gone.has(part)), name).toEqual([]);
    }
  });

  // An empty part compiles to the same program only while all of it is behind the feature's own `#if`.
  it.each(LEFT_OUT.features)("lose nothing with a feature that is off: %s", (name) => {
    let depth = 0;
    for (const line of withoutComments(chunks[name]!).split("\n").map((text) => text.trim()).filter(Boolean)) {
      if (/^#if/.test(line)) depth += 1;
      expect(depth, line).toBeGreaterThan(0);
      if (depth === 1 && /^#if/.test(line)) {
        expect(line).toMatch(/USE_(?:TRANSMISSION|IRIDESCENCE|CLEARCOAT|BATCHING|SKINNING|MORPH|INSTANCING_MORPH|ALPHAHASH|BUMPMAP|DISPLACEMENTMAP|ANISOTROPY|ENVMAP|AOMAP|NORMALMAP|EMISSIVEMAP|FOG|LOGARITHMIC_DEPTH_BUFFER)|DITHERING|NUM_(?:CLIPPING_PLANES|LIGHT_PROBE_GRIDS) > 0/);
      }
      if (/^#endif/.test(line)) depth -= 1;
    }
    expect(depth).toBe(0);
  });

  it("stop the build when the app names what needs one", () => {
    const app = "C:/app/src/features/room-view/ui/roomScene.ts";
    expect(build('import { MeshPhysicalMaterial } from "three";', app).errors[0]).toContain("MeshPhysicalMaterial");
    // Its material is a default of three's own.
    expect(build("scene.add(new Points(geometry));", app).errors[0]).toContain("Points");
    expect(build("scene.background = new Color(0);", app).errors[0]).toContain("scene.background");
    expect(build('import { MeshStandardMaterial } from "three";', app).errors).toEqual([]);
  });
});
