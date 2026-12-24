// Selective bloom: a luminance threshold could not pick the bulbs out — a wall beside a lamp is
// lit brighter than the bulb — so a second pass draws everything else black (still occluding).
// Drawn with its own passes: three's composer kept two multisampled targets of the whole view and
// copied it twice a frame, and its blur was most of the glow's cost.
import {
  BufferAttribute,
  BufferGeometry,
  Camera,
  HalfFloatType,
  type Line,
  type Material,
  Mesh,
  MeshBasicMaterial,
  NeutralToneMapping,
  NoBlending,
  type Object3D,
  OneFactor,
  CustomBlending,
  type Points,
  type Scene,
  ShaderChunk,
  ShaderMaterial,
  type Texture,
  Vector2,
  WebGLRenderTarget,
  type WebGLRenderer,
} from "three";

export const BLOOM_LAYER = 1;
/** `userData` flag: hidden from the glow pass, whose black stand-in writes depth over the bulbs. */
export const OVERLAY = "overlay";

/** Left out of the glow pass rather than drawn black: overlays, points and every kind of line, the
 *  plumb's dashed `Line` included, which a check for `LineSegments` alone let glow. */
export function glowPassHides(object: Object3D): boolean {
  return Boolean(object.userData[OVERLAY]) || (object as Points).isPoints === true || (object as Line).isLine === true;
}

const LEVELS = 6;
/** What each wider level keeps of the glow beside the one under it: the halo's reach. */
const SPREAD = 1;
const STRENGTH = 1;

/** On while the glow pass draws, for what must give it less than the room sees. */
export const glowPass = { on: false };

// The Neutral curve takes off the 4% a surface reflects of its surroundings, and this room has little
// to reflect: left in, every colour in shade lost its weakest channel, so slate drew navy and oak mustard.
export const FRESNEL_OFFSET = /* glsl */ `float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;`;
/** Sets how the room's light becomes the picture, with the glow or straight to the canvas. */
export function setRoomCurve(renderer: Pick<WebGLRenderer, "toneMapping">): void {
  ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace(FRESNEL_OFFSET, "float offset = 0.0;");
  renderer.toneMapping = NeutralToneMapping;
}

export interface Bloom {
  render(scene: Scene, camera: Camera): void;
  /** Compiles the programs `render` draws the scene with, which a canvas-bound compile misses. */
  compile(scene: Scene, camera: Camera): Promise<void>;
  setSize(width: number, height: number): void;
  dispose(): void;
}

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// The dual filter: halving with 5 taps and growing back with 8 blurs as wide as separable passes do
// at many times the taps.
const DOWN = /* glsl */ `
uniform sampler2D from; uniform vec2 texel; varying vec2 vUv;
void main() {
  gl_FragColor = (texture2D(from, vUv) * 4.0
    + texture2D(from, vUv - texel) + texture2D(from, vUv + texel)
    + texture2D(from, vUv + vec2(texel.x, -texel.y)) + texture2D(from, vUv + vec2(-texel.x, texel.y))) / 8.0;
}`;
const UP = /* glsl */ `
uniform sampler2D from; uniform vec2 texel; uniform float share; varying vec2 vUv;
void main() {
  vec2 d = texel * 2.0;
  gl_FragColor = share / 12.0 * (texture2D(from, vUv + vec2(d.x, 0.0)) + texture2D(from, vUv - vec2(d.x, 0.0))
    + texture2D(from, vUv + vec2(0.0, d.y)) + texture2D(from, vUv - vec2(0.0, d.y))
    + 2.0 * (texture2D(from, vUv + texel) + texture2D(from, vUv - texel)
      + texture2D(from, vUv + vec2(texel.x, -texel.y)) + texture2D(from, vUv + vec2(-texel.x, texel.y))));
}`;
const MIX = /* glsl */ `
uniform sampler2D from; uniform sampler2D halo; uniform float share; varying vec2 vUv;
void main() {
  vec4 base = texture2D(from, vUv);
  vec3 glow = share * texture2D(halo, vUv).rgb;
  float alpha = max(base.a, max(glow.r, max(glow.g, glow.b)));
  gl_FragColor = vec4(base.rgb + glow, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  // A hair of grain, the same every time: a dark wall's slow falloff drew in steps.
  gl_FragColor.rgb += (fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(0.0671, 0.00584)))) - 0.5) / 255.0 * alpha;
}`;

const target = (samples = 0, depthBuffer = false) => new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples, depthBuffer });

export function createBloom(renderer: WebGLRenderer, multisample: boolean): Bloom {
  const black = new MeshBasicMaterial({ color: 0x000000 });
  // The canvas's own antialiasing stops at a target: it needs samples of its own.
  const roomTarget = target(multisample ? 4 : 0, true);
  const bulbs = target(0, true);
  const levels = Array.from({ length: LEVELS }, () => target());
  /** The levels a small canvas has room for: one a pixel or two across veiled the whole picture. */
  let used = LEVELS;

  const pass = (fragmentShader: string) =>
    new ShaderMaterial({
      uniforms: { from: { value: null }, halo: { value: levels[0]!.texture }, texel: { value: new Vector2() }, share: { value: 1 } },
      vertexShader: VERTEX,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      blending: NoBlending,
    });
  const down = pass(DOWN);
  const up = pass(UP);
  up.blending = CustomBlending;
  up.blendSrc = up.blendDst = OneFactor;
  up.uniforms.share!.value = SPREAD;
  const mix = pass(MIX);
  mix.uniforms.share!.value = STRENGTH;
  const screen = new Mesh(new BufferGeometry().setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)));
  screen.frustumCulled = false;
  const eye = new Camera();
  const run = (material: ShaderMaterial, from: Texture, to: WebGLRenderTarget | null, size?: WebGLRenderTarget) => {
    material.uniforms.from!.value = from;
    if (size) (material.uniforms.texel!.value as Vector2).set(0.5 / size.width, 0.5 / size.height);
    screen.material = material;
    renderer.setRenderTarget(to);
    renderer.render(screen, eye);
  };

  const kept = new Map<Mesh, Material | Material[]>();
  const hidden: Object3D[] = [];
  const darken = (scene: Scene) => {
    scene.traverse((object) => {
      if (object.layers.isEnabled(BLOOM_LAYER) || !object.visible) return;
      if (glowPassHides(object)) {
        hidden.push(object);
        object.visible = false;
      } else if (object instanceof Mesh) {
        kept.set(object, object.material);
        object.material = black;
      }
    });
  };
  const restore = () => {
    for (const [mesh, material] of kept) mesh.material = material;
    for (const object of hidden) object.visible = true;
    kept.clear();
    hidden.length = 0;
  };

  return {
    render(scene, camera) {
      const shadowsWere = renderer.shadowMap.enabled;
      renderer.shadowMap.enabled = false;
      darken(scene);
      glowPass.on = true;
      try {
        renderer.setRenderTarget(bulbs);
        renderer.render(scene, camera);
      } finally {
        glowPass.on = false;
        restore();
        renderer.shadowMap.enabled = shadowsWere;
      }
      for (let i = 0; i < used; i++) run(down, (levels[i - 1] ?? bulbs).texture, levels[i]!, levels[i - 1] ?? bulbs);
      renderer.autoClear = false;
      for (let i = used - 1; i > 1; i--) run(up, levels[i]!.texture, levels[i - 1]!, levels[i]!);
      renderer.autoClear = true;
      // The finest level is written over, not added to: a line a pixel or two wide showed there as beads.
      if (used > 1) run(up, levels[1]!.texture, levels[0]!, levels[1]!);
      renderer.setRenderTarget(roomTarget);
      renderer.render(scene, camera);
      run(mix, roomTarget.texture, null);
    },
    async compile(scene, camera) {
      // three keys programs on the render target and the shadow switch, so a canvas compile builds
      // none these passes draw. `compileAsync` picks them before it returns: restore before the wait.
      const was = renderer.getRenderTarget();
      const shadowsWere = renderer.shadowMap.enabled;
      const pending: Promise<unknown>[] = [];
      renderer.setRenderTarget(roomTarget);
      try {
        pending.push(renderer.compileAsync(scene, camera));
        renderer.shadowMap.enabled = false;
        darken(scene);
        try {
          pending.push(renderer.compileAsync(scene, camera));
        } finally {
          restore();
        }
      } finally {
        renderer.shadowMap.enabled = shadowsWere;
        renderer.setRenderTarget(was);
      }
      await Promise.all(pending);
    },
    setSize(width, height) {
      const ratio = renderer.getPixelRatio();
      const at = (share: number) => [Math.max(1, Math.floor(width * ratio * share)), Math.max(1, Math.floor(height * ratio * share))] as const;
      roomTarget.setSize(...at(1));
      bulbs.setSize(...at(1 / 2));
      levels.forEach((level, i) => level.setSize(...at(1 / 2 ** (i + 2))));
      used = Math.max(1, levels.filter((level) => Math.min(level.width, level.height) > 2).length);
    },
    dispose() {
      for (const each of [roomTarget, bulbs, ...levels, down, up, mix, black, screen.geometry]) each.dispose();
    },
  };
}
