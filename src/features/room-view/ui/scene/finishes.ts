// What a surface is made of, as a material: fabric, wood, metal, a satin lacquer, or plain matte.
// Each kind is one shared material per scene, so a room stays a handful of draws. The fine detail —
// a weave, a grain, a brushed sheen — is computed from the world position in the shader, so it
// needs no UVs or texture files and keeps its scale on a piece of any size.
import { DoubleSide, FrontSide, type Material, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial } from "three";

export type FinishKind = "fabric" | "wood" | "metal" | "satin" | "matte" | "leaf" | "plank" | "slab" | "pane" | "glass" | "clear";

/** Roughness and metalness per kind, and how strong the shader's detail is. */
const FINISH: Record<FinishKind, { roughness: number; metalness: number; detail: number }> = {
  fabric: { roughness: 0.94, metalness: 0, detail: 1 },
  wood: { roughness: 0.58, metalness: 0, detail: 1 },
  metal: { roughness: 0.34, metalness: 0.6, detail: 1 },
  satin: { roughness: 0.34, metalness: 0.2, detail: 0 },
  matte: { roughness: 0.82, metalness: 0, detail: 0 },
  leaf: { roughness: 0.55, metalness: 0, detail: 1 },
  plank: { roughness: 0.52, metalness: 0, detail: 1 },
  slab: { roughness: 0.5, metalness: 0, detail: 1 },
  pane: { roughness: 1, metalness: 0, detail: 0 },
  glass: { roughness: 1, metalness: 0, detail: 0 },
  clear: { roughness: 0.12, metalness: 0.1, detail: 0 },
};

const KIND_INDEX: Record<FinishKind, number> = { fabric: 1, wood: 2, metal: 3, leaf: 4, plank: 5, slab: 6, satin: 0, matte: 0, pane: 0, glass: 0, clear: 0 };

// Value noise from a cheap hash. The frequencies stay at centimetres and up: a millimetre weave
// aliases into moiré at the view's distance and reads as noise, not cloth.
const NOISE = /* glsl */ `
float lmHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float lmNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(lmHash(i), lmHash(i + vec2(1.0, 0.0)), u.x), mix(lmHash(i + vec2(0.0, 1.0)), lmHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
`;

const DETAIL = /* glsl */ `
{
  vec3 p = lmWorldPos;
  vec3 n = normalize(lmWorldNormal);
  // On a level face the grain runs across the room; on an upright one, up the face.
  vec2 face = abs(n.y) > 0.5 ? p.xz : vec2(p.x + p.z, p.y);
  float tone = 1.0;
  float rough = 0.0;
  #if LM_FINISH == 1
    float weave = lmNoise(face * 55.0) * 0.6 + lmNoise(face * 140.0) * 0.4;
    float slub = lmNoise(face * 9.0);
    tone = 0.95 + 0.07 * weave + 0.04 * (slub - 0.5);
    rough = 0.04 * (weave - 0.5);
  #elif LM_FINISH == 2
    vec2 g = abs(n.y) > 0.5 ? vec2(p.x * 2.2, p.z * 38.0) : vec2(face.x * 2.2, face.y * 38.0);
    float grain = lmNoise(g + lmNoise(g * 0.35) * 2.5);
    float figure = lmNoise(face * 3.0);
    tone = 0.9 + 0.16 * grain + 0.06 * (figure - 0.5);
    rough = 0.12 * (0.5 - grain);
  #elif LM_FINISH == 4
    // Leaves vary leaf to leaf, not across a leaf: a coarse patch noise, lighter towards the top.
    // Not "patch": a reserved word in GLSL ES 3.0, and the program failed to compile without a word.
    float spot = lmNoise(p.xz * 22.0 + p.y * 9.0);
    tone = 0.82 + 0.3 * spot + 0.12 * clamp(n.y, 0.0, 1.0);
    rough = 0.15 * (0.5 - spot);
  #elif LM_FINISH == 3
    float brush = lmNoise(vec2((p.x + p.z) * 60.0, p.y * 4.0));
    tone = 0.97 + 0.06 * brush;
    rough = 0.1 * (brush - 0.5);
  #elif LM_FINISH >= 5
    if (lmPiece.y < 5.0) {
      bool turned = lmPiece.x > 2.0;
      #if LM_FINISH == 5
        vec2 run = turned ? p.zx : p.xz;
        float grain = lmNoise(vec2(run.x * 2.4, run.y * 46.0) + lmNoise(run * vec2(1.6, 9.0)) * 2.4);
        tone = 0.93 + 0.13 * grain;
        rough = 0.14 * (0.5 - grain);
      #else
        tone = 0.96 + 0.05 * lmNoise(p.xz * 3.0) + 0.03 * lmNoise(p.xz * 17.0);
      #endif
    }
  #endif
  diffuseColor.rgb *= mix(1.0, tone, LM_DETAIL);
  lmRoughnessShift = rough * LM_DETAIL;
}
`;

// The line round each piece of a floor, 4 mm wide and never less than its share of a pixel.
const SEAMS = /* glsl */ `
if (lmPiece.y < 5.0) {
  vec2 at = vec2(lmPiece.x > 2.0 ? lmPiece.x - 4.0 : lmPiece.x, lmPiece.y);
  vec2 ax = dFdx(at), ay = dFdy(at), px = dFdx(lmWorldPos.xz), py = dFdy(lmWorldPos.xz);
  vec2 off = (1.0 - abs(at)) / max(sqrt(ax * ax + ay * ay), vec2(1e-5));
  float wide = 0.002 / max(sqrt(abs(px.x * py.y - px.y * py.x)), 1e-5);
  float line = clamp(max(wide, 0.5) + 0.5 - min(off.x, off.y), 0.0, 1.0) * min(wide * 2.0, 1.0);
  diffuseColor.rgb *= mix(1.0, LM_SEAM, min(line, 1.0));
}
`;

// What there is to reflect: the room's own sky and floor, read off its hemisphere light so a mood
// carries them, with a bright band where a window would be. Without it metal drew black.
const REFLECTION = /* glsl */ `
#if NUM_HEMI_LIGHTS > 0
{
  float up = dot(reflect(-geometryViewDir, geometryNormal), hemisphereLights[0].direction);
  float band = exp(-pow2((up - 0.45) / mix(0.12, 0.6, material.roughness)));
  radiance += (mix(hemisphereLights[0].groundColor, hemisphereLights[0].skyColor, smoothstep(-0.5, 0.7, up)) + hemisphereLights[0].skyColor * band) * LM_REFLECT;
}
#endif
`;

// A floor lies face up to every light and to the camera: at a surface's usual sheen, and with the room
// reflected in it, walnut and terracotta drew greyer than their own swatches.
const SOFT_SHEEN = /* glsl */ `
material.specularColor *= 0.4;
material.specularColorBlended *= 0.4;
`;

// Black glass takes the room's own light: a window's soft bars, sliding as the camera goes round. `at` is in
// metres over the glass, `up` 0 to 1 up it, and `to` how far the camera is to its side and before it.
export const DARK_GLASS = /* glsl */ `
vec3 lmGlass(vec2 at, float up, vec2 to, vec3 room) {
  float lean = at.x + at.y * 0.55 - to.x * 1.1 / max(to.y, 0.35);
  float pane = smoothstep(0.0, 0.07, abs(fract(lean * 0.9) - 0.5) - 0.12) * smoothstep(0.5, 0.4, abs(fract(lean * 0.9) - 0.5));
  float edge = pow(1.0 - clamp(to.y, 0.0, 1.0), 3.0);
  return vec3(0.002, 0.0025, 0.004) + room * (0.004 + 0.018 * up + 0.042 * pane * up + 0.07 * edge);
}
`;

/** The glass of every monitor but the followed one, in one draw whichever way each is turned: its texture place is
 *  in metres, its vertex colour how far up it is, and the material's own colour the room's light. */
function darkGlass(): Material {
  const material = new MeshBasicMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    const varyings = "#include <common>\nvarying vec2 lmAt;\nvarying vec2 lmTo;";
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", varyings)
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nlmAt = uv;\nvec3 lmOut = normalize(mat3(modelMatrix) * normal);\nlmTo = vec2(viewMatrix[0][2] * lmOut.z - viewMatrix[2][2] * lmOut.x, dot(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]), lmOut));");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", varyings + DARK_GLASS).replace("#include <color_fragment>", "diffuseColor.rgb = lmGlass(lmAt, vColor.r, lmTo, diffuse);");
  };
  material.customProgramCacheKey = () => "lm-dark-glass";
  return material;
}

/** The scene's material for `kind`. Lambert, the spike's cheaper shader, keeps only the colour. `seam`
 *  is how dark a floor's lines are, a share of its own colour. */
export function finishMaterial(kind: FinishKind, options: { lambert: boolean; defines?: Record<string, unknown>; seam?: number }): Material {
  // A window's glass shows the sky, whatever light falls on it in here.
  if (kind === "pane") return new MeshBasicMaterial({ vertexColors: true });
  if (kind === "glass") return darkGlass();
  const spec = FINISH[kind];
  const floor = KIND_INDEX[kind] >= 5;
  // A leaf is one sheet, seen from above and below.
  const look = { vertexColors: true, side: kind === "leaf" ? DoubleSide : FrontSide };
  const { lambert } = options;
  const material = lambert ? new MeshLambertMaterial(look) : new MeshStandardMaterial({ ...look, roughness: spec.roughness, metalness: spec.metalness });
  // A pane to see through: what is behind it stays, and the room's light lies on it.
  if (kind === "clear") Object.assign(material, { transparent: true, opacity: 0.13, depthWrite: false });
  material.defines = { ...material.defines, ...options.defines, LM_FINISH: KIND_INDEX[kind], LM_DETAIL: lambert ? "0.0" : spec.detail.toFixed(1), LM_REFLECT: 0.36, LM_SEAM: (options.seam ?? 1).toFixed(2) };
  // Lambert keeps the plain colours, and the lines of a floor, which nothing else draws.
  if (lambert && !floor) return material;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 lmWorldPos;\nvarying vec3 lmWorldNormal;\nvarying vec2 lmPiece;")
      .replace(
        "#include <worldpos_vertex>",
        "#include <worldpos_vertex>\nlmWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nlmWorldNormal = mat3(modelMatrix) * objectNormal;\nlmPiece = uv;",
      );
    const fragment = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 lmWorldPos;\nvarying vec3 lmWorldNormal;\nvarying vec2 lmPiece;\n${NOISE}`)
      .replace("#include <color_fragment>", `#include <color_fragment>\nfloat lmRoughnessShift = 0.0;\n${lambert ? "" : DETAIL}${floor ? SEAMS : ""}`);
    if (lambert) {
      shader.fragmentShader = fragment;
      return;
    }
    const rough = fragment.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + lmRoughnessShift, 0.04, 1.0);");
    shader.fragmentShader = floor
      ? rough.replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>\n${SOFT_SHEEN}`)
      : rough.replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>\n${REFLECTION}`);
  };
  // One compiled program per kind, not one per material instance.
  material.customProgramCacheKey = () => `lm-finish-${kind}-${options.seam ?? 1}-${lambert}`;
  return material;
}
