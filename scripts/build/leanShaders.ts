import type { Plugin } from "vite";

/** Shaders three carries for every scene and the 3D room never compiles, by the names in `ShaderChunk`. */
export const LEFT_OUT = {
  /** Whole programs of materials the room has none of, with the parts only they include. */
  programs: [
    "meshphong_vert", "meshphong_frag", "lights_phong_fragment", "lights_phong_pars_fragment",
    "meshtoon_vert", "meshtoon_frag", "lights_toon_fragment", "lights_toon_pars_fragment", "gradientmap_pars_fragment",
    "meshmatcap_vert", "meshmatcap_frag",
    "meshnormal_vert", "meshnormal_frag",
    "points_vert", "points_frag", "map_particle_fragment", "map_particle_pars_fragment",
    "shadow_vert", "shadow_frag", "shadowmask_pars_fragment",
    "sprite_vert", "sprite_frag",
    "background_vert", "background_frag", "backgroundCube_vert", "backgroundCube_frag",
    "cube_vert", "cube_frag", "equirect_vert", "equirect_frag",
  ],
  /** Parts every program includes, each inside an `#if` that only the feature named below turns on. */
  features: [
    "transmission_fragment", "transmission_pars_fragment",
    "iridescence_fragment", "iridescence_pars_fragment",
    "clearcoat_normal_fragment_begin", "clearcoat_normal_fragment_maps", "clearcoat_pars_fragment",
    "lightprobes_pars_fragment",
    "batching_vertex", "batching_pars_vertex",
    "skinbase_vertex", "skinning_vertex", "skinning_pars_vertex", "skinnormal_vertex",
    "morphcolor_vertex", "morphinstance_vertex", "morphnormal_vertex", "morphtarget_vertex", "morphtarget_pars_vertex",
    "clipping_planes_vertex", "clipping_planes_pars_vertex", "clipping_planes_fragment", "clipping_planes_pars_fragment",
    "alphahash_fragment", "alphahash_pars_fragment",
    "bumpmap_pars_fragment",
    "displacementmap_vertex", "displacementmap_pars_vertex",
    "envmap_fragment", "envmap_vertex", "envmap_pars_fragment", "envmap_pars_vertex", "envmap_common_pars_fragment", "envmap_physical_pars_fragment",
    "aomap_fragment", "normalmap_pars_fragment", "emissivemap_fragment",
    "fog_fragment", "fog_pars_fragment",
    "logdepthbuf_fragment", "logdepthbuf_pars_fragment", "logdepthbuf_vertex", "logdepthbuf_pars_vertex",
    "dithering_pars_fragment",
  ],
} as const;

/** What would need one of them. Named in `src/`, it fails the build, since dev and the tests still have the shader. */
export const NEEDS_LEFT_OUT =
  /\b(?:Mesh(?:Phong|Toon|Matcap|Normal|Physical)Material|PointsMaterial|new Points|ShadowMaterial|Sprite(?:Material)?|LightProbeGrid|BatchedMesh|SkinnedMesh|morphAttributes|setMorphAt|clippingPlanes|alphaHash|bumpMap|displacementMap|scene\.(?:background|environment|fog)|(?:env|ao|normal|emissive)Map|logarithmicDepthBuffer|dithering)\b/;

/** `glsl` without what the compiler skips: comments, indentation and the spaces around punctuation. A
 *  directive keeps its spaces, since `#define A (b)` and `#define A(b)` differ. */
export function leanGlsl(glsl: string): string {
  return glsl
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\n\s+/g, "\n")
    .replace(/^(?!#).+$/gm, (line) => line.replace(/ *([(){}[\],;=<>*/?:&|]) */g, "$1"));
}

/** three's own module, its shaders lean and the ones the room never compiles left empty. */
export function leanThree(code: string): string {
  const variables = new Map(
    [.../\nconst ShaderChunk = \{([\s\S]*?)\n\};/.exec(code)?.[1]?.matchAll(/(\w+): ([\w$]+)/g) ?? []].map((match) => [match[1], match[2]]),
  );
  const empty = new Set(
    [...LEFT_OUT.programs, ...LEFT_OUT.features].map((name) => {
      const variable = variables.get(name);
      if (!variable) throw new Error(`three has no shader "${name}" any more: update LEFT_OUT in scripts/build/leanShaders.ts`);
      return variable;
    }),
  );
  const shaders = new Set(variables.values());
  return code.replace(/^(var|const) ([\w$]+) = ("(?:[^"\\]|\\.)*");/gm, (whole, keyword, name, text) => {
    if (!shaders.has(name)) return whole;
    return `${keyword} ${name} = ${empty.has(name) ? '""' : JSON.stringify(leanGlsl(JSON.parse(text)))};`;
  });
}

/**
 * Shader text ships as it is written, and a minifier leaves it alone. Build only: an edit of three's
 * shaders is matched against the lean text, so a line it replaces carries the glsl comment too, or is a
 * directive (`shaderEdits.test.ts`).
 */
export function leanShaders(): Plugin {
  return {
    name: "lumasync:lean-shaders",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      const three = id.endsWith("three.module.js");
      const needs = /[\\/]src[\\/]/.test(id) && !id.includes("node_modules") && NEEDS_LEFT_OUT.exec(code);
      if (needs) this.error(`${needs[0]} needs a shader the build leaves out of three: take it off LEFT_OUT in scripts/build/leanShaders.ts`);
      if (!three && !code.includes("/* glsl */")) return null;
      const lean = code.replace(/\/\* glsl \*\/ ?`([^`]*)`/g, (_, glsl: string) => `\`${leanGlsl(glsl)}\``);
      return { code: three ? leanThree(lean) : lean, map: null };
    },
  };
}
