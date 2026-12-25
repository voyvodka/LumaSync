// The strips' own colours: one small texture with a row for each strip, which its LEDs, its line and the
// strip behind the screen read by where along the strip they are. A frame is one write of it, and nothing
// is built again. The glass and the wall read a soft picture made of the same colours (`softPicture`).
import { ClampToEdgeWrapping, DataTexture, LinearFilter, type MeshBasicMaterial, SRGBColorSpace } from "three";

/** How many places a row has. A strip with fewer LEDs has each over several, so none runs into the next. */
export const LIVE_PLACES = 512;
/** The soft picture's own size; it is drawn smooth between its points. */
const SOFT_W = 16;
const SOFT_H = 9;
/** How near an LED has to be to count for much of a point, as a share of the screen's height. */
const SOFT_REACH = 0.16;

/** By an LED's strongest part: a light at 5 % is seen in a dark room, and as next to nothing on a page. */
const LIFT = Float32Array.from({ length: 256 }, (_, most) => (Math.max(most, 1) / 255) ** -0.35);

/** A strip's colours as the room shows them: a dim one lifted with its hue kept, a full one and black as they are. */
export function asSeen(leds: Uint8Array): Uint8Array {
  return leds.map((part, i) => {
    const led = i - (i % 3);
    return Math.round(part * LIFT[Math.max(leds[led]!, leds[led + 1]!, leds[led + 2]!)]!);
  });
}

const colourTexture = (width: number, height: number) => {
  const texture = new DataTexture(new Uint8Array(width * height * 4).fill(255), width, height);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.wrapS = texture.wrapT = ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
};

/** What a material draws a strip's own colours from. */
export interface LiveRow {
  lmLive: { value: DataTexture };
  /** Its row, in the middle of it. */
  lmRow: { value: number };
  /** How far they lie over what is drawn without them, 0 to 1. */
  lmOwn: { value: number };
  /** How lit they are: an Off takes them out with the rest of the strip. */
  lmGain: { value: number };
}

export interface LiveColours {
  row(id: string): LiveRow;
  /** Takes over a strip's colours, three bytes for each LED; true when they are not the ones it has. */
  write(id: string, leds: Uint8Array): boolean;
  texture: DataTexture;
}

export function createLiveColours(ids: readonly string[]): LiveColours {
  const texture = colourTexture(LIVE_PLACES, Math.max(ids.length, 1));
  const data = texture.image.data as Uint8Array;
  const rows = new Map(
    ids.map((id, i): [string, LiveRow] => [id, { lmLive: { value: texture }, lmRow: { value: (i + 0.5) / ids.length }, lmOwn: { value: 0 }, lmGain: { value: 1 } }]),
  );
  return {
    // One drawn for the first time while it is shaped has no row of its own, and is never live.
    row: (id) => rows.get(id) ?? { lmLive: { value: texture }, lmRow: { value: 0 }, lmOwn: { value: 0 }, lmGain: { value: 1 } },
    write(id, leds) {
      const row = ids.indexOf(id);
      const count = leds.length / 3;
      if (row < 0 || count < 1) return false;
      let changed = false;
      for (let i = 0; i < LIVE_PLACES; i++) {
        const from = Math.floor(((i + 0.5) / LIVE_PLACES) * count) * 3;
        const to = (row * LIVE_PLACES + i) * 4;
        for (let c = 0; c < 3; c++) {
          if (data[to + c] === leds[from + c]) continue;
          data[to + c] = leds[from + c]!;
          changed = true;
        }
      }
      if (changed) texture.needsUpdate = true;
      return changed;
    },
    texture,
  };
}

const LIVE_LINE = /* glsl */ `#include <color_fragment>
diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(lmLive, vec2(lmRunAt, lmRow)).rgb * lmGain, lmOwn);`;

/** Gives a strip's paint its own colours, read by the `lmRun` its tape has. */
export function readsLive(material: MeshBasicMaterial, row: LiveRow): MeshBasicMaterial {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, row);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float lmRun;\nvarying float lmRunAt;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nlmRunAt = lmRun;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D lmLive;\nuniform float lmRow;\nuniform float lmOwn;\nuniform float lmGain;\nvarying float lmRunAt;")
      .replace("#include <color_fragment>", LIVE_LINE);
  };
  material.customProgramCacheKey = () => "lm-live";
  return material;
}

/** A picture whose points lie this far apart, in bytes, is not of one colour at all. */
const ONE_COLOUR = 32;

/** Averaged as light, not as the bytes that stand for it: red beside green met in mud. */
const LIGHT = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2);

export interface SoftPicture {
  texture: DataTexture;
  /** How far the picture is a sheet of one colour then, 0 to 1, and little by little between the two. */
  write(leds: Uint8Array): number;
}

/** A picture as the strip's colours make one: at each point the mean of its LEDs, the near ones first.
 *  `places` are the LEDs in metres from the screen's middle, y up; with none known it is one colour. */
export function softPicture(places: readonly { x: number; y: number }[], { width, height }: { width: number; height: number }): SoftPicture {
  const texture = colourTexture(SOFT_W, SOFT_H);
  const data = texture.image.data as Uint8Array;
  const known = places.length > 0 ? places : [{ x: 0, y: 0 }];
  const shares = Array.from({ length: SOFT_W * SOFT_H }, (_, at) => {
    const x = (((at % SOFT_W) + 0.5) / SOFT_W - 0.5) * width;
    const y = ((Math.floor(at / SOFT_W) + 0.5) / SOFT_H - 0.5) * height;
    const near = known.map((led) => ((led.x - x) ** 2 + (led.y - y) ** 2 + (SOFT_REACH * height) ** 2) ** -1.5);
    const all = near.reduce((sum, share) => sum + share, 0);
    return Float32Array.from(near, (share) => share / all);
  });
  return {
    texture,
    write(leds) {
      const count = leds.length / 3;
      if (count < 1) return 0;
      // Which LED each place has, in a strip of another length than its layout says.
      const led = known.map((_, i) => Math.floor(((i + 0.5) / known.length) * count) * 3);
      const [low, high] = [[255, 255, 255], [0, 0, 0]];
      shares.forEach((share, at) => {
        for (let c = 0; c < 3; c++) {
          let light = 0;
          for (let i = 0; i < led.length; i++) light += share[i]! * LIGHT[leds[led[i]! + c]!]!;
          const byte = Math.round(255 * light ** (1 / 2.2));
          data[at * 4 + c] = byte;
          low[c] = Math.min(low[c]!, byte);
          high[c] = Math.max(high[c]!, byte);
        }
      });
      texture.needsUpdate = true;
      return Math.max(1 - Math.max(...high.map((most, c) => most - low[c]!)) / ONE_COLOUR, 0);
    },
  };
}
