// The captured screen: a TV on its wall mount, its feet or a unit, or a monitor on its stand, the
// picture it shows and the light it throws. Picture and glow are one drawing in the shader, so the
// wall takes its colours from the edge of the picture beside it, as the strip behind a screen does.
import { AdditiveBlending, BufferAttribute, type BufferGeometry, Color, type DataTexture, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Vector2, Vector4 } from "three";

import { backlightOf } from "@/features/room-map/model/backlight";
import { type ShapeTape, type StripShape, stripShape, TAPE_INSET_M } from "@/features/strips/model/stripShape";
import type { LedCalibrationConfig, LedSegmentKey } from "@/shared/contracts/calibration";
import {
  type FurniturePlacement,
  type RoomMapConfig,
  resolveScreenAspect,
  SCREEN_KINDS,
  resolveScreenRotation,
  stripPoints,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { type FurnitureModel, screenBend } from "../../model/furnitureModel";
import { paletteColour } from "../../model/roomMood";
import { roomToScene, type ScenePoint } from "../../model/roomSpace";
import { wallAtBack } from "../../model/deskWall";
import { facingFoot } from "../../model/screenFrame";
import { heldFacingFoot, screenHold } from "../../model/screenHold";
import { KIT } from "./accentKit";
import type * as Accents from "./accents";
import { BLOOM_LAYER, glowPass, OVERLAY } from "./bloom";
import { furnitureParts } from "./furniture";
import { PALETTE } from "./palette";
import { bend, plateWidth, screenBody, screenGlass, screenStand } from "./panel";
import { block, joined, type Part, rounded, strap } from "./parts";
import { createLiveColours, type LiveRow, softPicture } from "./liveColours";
import { DARK_GLASS } from "./finishes";
import { type RimTape, rimTape } from "./rimTape";

/** How far a running mode's picture shows over the dark glass: a full one outshone the room's lights. */
const SCREEN_PICTURE = 0.85;
/** What the glow takes of a strip drawn as one line. */
const LINE_GLOW = 0.3;
const UNLIT_LED = 0.024;
/** Past this from the wall, a strip behind the screen lights no wall that could be told from the room's light. */
const SPILL_WALL_MAX = 1.6;

export interface ScreenLayout {
  centre: ScenePoint;
  width: number;
  height: number;
  /** The strip's light on the wall behind, when one lights the screen: where the screen's middle falls
   *  on it, how far off it stands, the strip's run across the screen, 0 its left edge and 1 its right,
   *  and how much of each edge its tape runs along (top, right, bottom, left), 0 to 1: all of it until
   *  its layout is known. */
  backlight: { x: number; y: number; z: number; gap: number; from: number; to: number; edges: readonly [number, number, number, number] } | null;
}

export interface ScreenBuild {
  layout: ScreenLayout;
  parts: Part[];
  /** The panel's face, drawn unlit so it reads as a screen, not a slab. */
  panel: Mesh<BufferGeometry, MeshBasicMaterial>;
  /** The light it throws: the strip's on the wall, held to the wall's `width` and `top`, and the
   *  picture's own on what the screen stands on. With `hung`, what hangs on the wall stands before it. */
  spill(wall: { width: number; top: number; hung?: boolean }): Mesh<BufferGeometry, MeshBasicMaterial | MeshBasicMaterial[]>;
  /** Shows the running mode in the lamps' colours, and the dark glass while none runs. `film` is how
   *  far the picture is a film's, which Ambilight takes the lights from, 0 to 1; `room` is the light
   *  the glass has to reflect. `stripLit` false: its strip cannot be lit, and stays dark behind it. */
  paint(lampColour: number | null, level: number, palette?: readonly number[], film?: number, room?: Color, stripLit?: boolean): void;
  /** The colours its strip has now, on the picture and the wall. How far they lie over what `paint` drew is
   *  `lmOwn` of the strip's row, read again here. */
  live(leds?: Uint8Array): void;
  /** Read by its shaders alone, so whoever frees the scene has to be told of it. */
  soft: DataTexture;
  /** Footprints (centre and half sizes in the scene) that shade the floor. */
  footprints: Array<{ x: number; z: number; hw: number; hd: number; shade: number }>;
  /** Puts what is drawn where the screen stands turned, `place` a floor shade; null for one with no angle. */
  turned: { by: number; place: Matrix4 } | null;
  /** The backlight's tape on the panel's back; null with no strip there, or before LED Setup has its layout. */
  rim: RimTape | null;
}

// `p` runs over the screen from its lower left, 0 to 1. Still pictures all three: nothing here takes
// a time, so a room at rest draws no frame for them.
const PICTURE = /* glsl */ `
uniform vec3 lmTone[4];
uniform vec4 lmShow;
uniform vec3 lmRoom;
uniform vec2 lmSize;
uniform vec4 lmStrip;
uniform vec4 lmEdges;
uniform sampler2D lmSoft;
uniform float lmOwnPicture;
uniform float lmFolds;
vec3 lmPicture(vec2 p, float rim) {
  // One colour in four folds, dark to full: a white mode's plain sheet read as an empty panel. The
  // strip throws the colour whole, and none of the water's ripples: they broke its line into bars.
  float fold = p.y + 0.34 * p.x + 0.11 * sin(p.x * 4.2 + 0.6);
  vec3 folds = smoothstep(vec3(0.36, 0.68, 1.0), vec3(0.372, 0.692, 1.012), vec3(fold));
  float shade = 0.13 + 0.17 * folds.x + 0.24 * folds.y + 0.3 * folds.z - 0.09 * fract((fold - 0.04) / 0.32);
  vec3 plain = lmTone[0] * mix(shade, 1.0, rim);
  float s = p.x + 0.13 * sin(p.y * 5.2 + p.x * 4.0) + 0.05 * sin(p.y * 12.0 - p.x * 8.0);
  float k = clamp(s, 0.0, 1.0) * 3.0;
  vec3 waves = mix(mix(lmTone[0], lmTone[1], smoothstep(0.1, 0.9, k)), mix(lmTone[2], lmTone[3], smoothstep(2.1, 2.9, k)), smoothstep(1.1, 1.9, k));
  waves *= 0.55 + 0.6 * pow(0.5 + 0.5 * sin(s * 21.0 + p.y * 3.0), 2.0);
  // A film's frame: a low sun, two lines of hills before it and water that takes the sky.
  float shore = 0.2;
  vec2 q = vec2(p.x, p.y < shore ? 2.0 * shore - p.y : p.y);
  float sun = length((q - vec2(0.66, 0.5)) * vec2(lmSize.x / lmSize.y, 1.0));
  vec3 sky = mix(vec3(1.0, 0.36, 0.2), lmTone[0] * vec3(0.4, 0.3, 0.75), smoothstep(0.3, 0.95, q.y + 0.18 * abs(q.x - 0.66)));
  sky += vec3(1.0, 0.62, 0.3) * (0.95 * exp(-sun * 5.5) + 1.2 * smoothstep(0.085, 0.07, sun));
  float far = 0.4 + 0.07 * sin(q.x * 6.0 + 0.6) + 0.025 * sin(q.x * 19.0);
  float near = 0.27 + 0.08 * sin(q.x * 4.3 + 2.6) + 0.015 * sin(q.x * 31.0);
  sky = mix(sky, mix(vec3(0.3, 0.1, 0.24), lmTone[0] * 0.2, q.x < 0.66 ? 0.66 - q.x : q.x - 0.66), smoothstep(0.006, -0.006, q.y - far));
  sky = mix(sky, vec3(0.03, 0.02, 0.06), smoothstep(0.006, -0.006, q.y - near));
  if (p.y < shore) sky = sky * 0.55 + vec3(1.0, 0.55, 0.3) * 0.5 * exp(-abs(p.x - 0.66) * 9.0) * (0.5 + 0.5 * sin(p.y * 190.0) * (1.0 - rim));
  vec3 own = texture2D(lmSoft, p).rgb * mix(1.0, shade, lmFolds * (1.0 - rim));
  return mix(mix(mix(plain, waves, lmShow.z), sky, lmShow.y), own, lmOwnPicture);
}
`;

const GLASS = /* glsl */ `
{
  vec3 glass = lmGlass(vec2(lmAt.x * lmSize.x, (lmAt.y - 0.5) * lmSize.y), lmAt.y, lmFacing.xz, lmRoom);
  diffuseColor.rgb = (glass * (1.0 - 0.7 * lmShow.x) + lmPicture(lmAt, 0.0) * lmShow.x) * lmShow.w;
}
`;

// The light's colour is taken at the grid's points, each a mean along the picture's nearest edge, and
// runs on evenly between them: read per pixel, one line in the picture drew a stripe across the wall.
const SPILL_COLOUR = /* glsl */ `
{
  bool wall = color.a > 0.5;
  vec2 run = wall ? lmStrip.xy : vec2(0.0, 1.0);
  vec2 rim = clamp(uv, vec2(run.x, 0.0), vec2(run.y, 1.0));
  vec2 beside = abs(uv.x - 0.5) > 0.5 ? vec2(0.0, 1.0) : vec2(1.0, 0.0);
  lmLight = vec3(0.0);
  for (int i = 0; i < 9; i++) lmLight += lmPicture(clamp(rim + beside * (float(i) - 4.0) * 0.055, vec2(0.08), vec2(0.92)), 1.0) / 9.0;
  lmLight *= wall ? lmStrip.w * 0.95 / (1.0 + pow2(lmStrip.z / 0.26)) : ${(0.4 / SCREEN_PICTURE).toFixed(4)} * lmShow.x * lmShow.x;
}
`;
const SPILL = /* glsl */ `
{
  // Metres past the screen's rim, or on the wall past the strip's own run: the further off the wall
  // it stands, the wider and weaker its light lands.
  bool wall = vColor.a > 0.5;
  vec2 run = wall ? lmStrip.xy : vec2(0.0, 1.0);
  float away = length((lmAt - clamp(lmAt, vec2(run.x, 0.0), vec2(run.y, 1.0))) * lmSize);
  float reach = wall ? 0.12 + 0.7 * lmStrip.z : 0.12;
  float close = clamp(1.0 - away / vColor.r, 0.0, 1.0);
  // Of what four whole edges would give here, the part the tape on them does: exactly all of it round a
  // whole strip, and no ridge where a run ends. Squared distances, top, right, bottom and left, each run
  // in the middle of its edge.
  vec2 at = (lmAt - 0.5) * lmSize;
  vec2 past = max(abs(at) - 0.5 * lmSize, 0.0);
  vec4 edge = vec4(at.y, at.x, -at.y, -at.x) - 0.5 * lmSize.yxyx;
  vec4 give = 1.0 / (edge * edge + past.xyxy * past.xyxy + reach * reach);
  vec4 end = max(abs(at).xyxy - 0.5 * lmSize.xyxy * lmEdges, 0.0);
  vec4 given = step(0.001, lmEdges) / (edge * edge + end * end + reach * reach);
  float share = wall ? dot(given, vec4(1.0)) / dot(give, vec4(1.0)) : 1.0;
  diffuseColor = vec4(lmLight * share * close * close / (1.0 + away / reach + pow2(away / reach)), 1.0);
}
`;

function pictureMaterial(uniforms: Record<string, { value: unknown }>, spill: boolean): MeshBasicMaterial {
  const material = new MeshBasicMaterial(spill ? { vertexColors: true, transparent: true, depthWrite: false, blending: AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3 } : {});
  const varyings = "#include <common>\nvarying vec2 lmAt;\nvarying vec3 lmFacing;\nvarying vec3 lmLight;";
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", spill ? varyings + PICTURE : varyings)
      // The camera's way as the glass stands: a room is drawn without perspective, so one for the whole of it.
      .replace("#include <begin_vertex>", `#include <begin_vertex>\nlmAt = uv;\nlmFacing = vec3(modelViewMatrix[0][2], modelViewMatrix[1][2], modelViewMatrix[2][2]);\n${spill ? SPILL_COLOUR : ""}`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", varyings + PICTURE + (spill ? "" : DARK_GLASS)).replace("#include <color_fragment>", spill ? SPILL : GLASS);
  };
  material.customProgramCacheKey = () => `lm-screen-${spill}`;
  return material;
}

// An LED is drawn lit however dark the picture beside it: read as it is, half of them looked broken.
const LED = /* glsl */ `
{
  vec3 light = lmPicture(lmAt, 1.0);
  light *= max(1.0, 0.85 / max(max(light.r, light.g), max(light.b, 0.001)));
  vec3 own = max(texture2D(lmLive, vec2(lmRunAt, lmRow)).rgb * lmGain * lmLed.x, vec3(lmLed.y));
  diffuseColor.rgb = mix(mix(vec3(lmLed.y), light * lmLed.x, lmStrip.w), own, lmOwn);
}
`;

// Seen through the screen it is never dimmer than half, and grey-white while nothing lights it. Part
// white: the picture beside it has its colours, and blue on blue did not read as picked.
const LED_THROUGH = /* glsl */ `
{
  vec3 light = mix(lmPicture(lmAt, 1.0), texture2D(lmLive, vec2(lmRunAt, lmRow)).rgb, lmOwn);
  light *= max(1.0, 0.95 / max(max(light.r, light.g), max(light.b, 0.001)));
  light = mix(light, vec3(1.0), 0.5) * max(lmStrip.w, 0.5);
  diffuseColor.rgb = mix(vec3(0.7), light, smoothstep(0.0, 0.12, lmStrip.w));
}
`;

function ledMaterial(uniforms: Record<string, { value: unknown }>, through = false): MeshBasicMaterial {
  const material = new MeshBasicMaterial({ toneMapped: false, transparent: through, depthTest: !through, depthWrite: !through });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 lmPlace;\nattribute float lmRun;\nvarying vec2 lmAt;\nvarying float lmRunAt;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nlmAt = lmPlace;\nlmRunAt = lmRun;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\nuniform vec2 lmLed;\nuniform sampler2D lmLive;\nuniform float lmRow;\nuniform float lmOwn;\nuniform float lmGain;\nvarying vec2 lmAt;\nvarying float lmRunAt;${PICTURE}`).replace("#include <color_fragment>", through ? LED_THROUGH : LED);
  };
  material.customProgramCacheKey = () => `lm-led-${through}`;
  return material;
}

/** `tapeOf` is what LED Setup has of a strip on the map, where it has a layout. */
export function buildScreen(
  config: RoomMapConfig,
  models: ReadonlyMap<string, FurnitureModel>,
  accents?: typeof Accents,
  tapeOf: (strip: UsbStripPlacement) => ({ layout: LedCalibrationConfig } & ShapeTape) | undefined = () => undefined,
  row: LiveRow = UNREAD,
): ScreenBuild | null {
  const tv = config.tvAnchor;
  const held = screenHold(config, models, !accents);
  if (!tv || !held) return null;
  // Built as one that faces the room from the TV wall, and turned to where it stands at the end.
  const hold = heldFacingFoot(held);
  const { kind, width, height, mount, unit, support, gap, toWall, by } = hold;
  const monitor = kind === SCREEN_KINDS.MONITOR;
  const centre = roomToScene(hold.x, hold.y, mount, config.dimensions);
  const footprints: ScreenBuild["footprints"] = [];
  const parts: Part[] = [];
  const put = (list: readonly Part[], z = centre.z) => {
    for (const part of list) {
      part.geometry.translate(centre.x, 0, z);
      parts.push(part);
    }
  };
  let supportDepth = 0.32;
  if (unit) {
    const unitZ = centre.z - hold.y + unit.y + unit.depth / 2;
    // The unit the room's furniture has, turned to face the room.
    const built = furnitureParts({ id: "tv-unit", type: "storage", x: 0, y: 0, width: unit.width, height: unit.depth } satisfies FurniturePlacement, { kind: "tvUnit" });
    for (const part of built) part.geometry.rotateY(Math.PI);
    put(built, unitZ);
    supportDepth = unit.y + unit.depth - hold.y;
    footprints.push({ x: centre.x, z: unitZ, hw: unit.width / 2, hd: unit.depth / 2, shade: 0.4 });
  }

  const curve = screenBend(kind, resolveScreenAspect(tv.screenAspect), width, tv.screenCurve);
  const body = screenBody(hold, curve);
  const { rear, depth } = body;
  put(body.parts);

  const styled = accents?.screenStyle(KIT, hold, rear, curve);
  if (styled) put(styled.parts);
  if (by === "plate" && support === 0) footprints.push({ x: centre.x, z: centre.z + 0.03, hw: Math.min(0.23, width * 0.21), hd: 0.12, shade: 0.3 });
  put(screenStand(hold, rear, curve));
  if (by === "column" && support === 0) footprints.push({ x: centre.x, z: centre.z + rear + 0.038, hw: plateWidth(monitor, width) / 2, hd: 0.12, shade: 0.3 });
  if (by === "feet") {
    // Two wide feet, each a bent blade from under the panel to in front of it and behind.
    const behind = Math.min(0.1, toWall - 0.012);
    for (const side of [-1, 1]) {
      const h = Math.max(gap, 0.012) + 0.012;
      const foot = strap(rounded([[-behind, 0.004], [-0.012, h], [0.012, h], [0.115, 0.004]], 0.03), 0.008, 0.026, 0, PALETTE.metalSoft, 0.003);
      foot.geometry.rotateY(-Math.PI / 2);
      foot.geometry.translate(side * width * 0.37, support, 0);
      put([{ ...foot, finish: "metal" }]);
    }
    if (support === 0) footprints.push({ x: centre.x, z: centre.z, hw: width * 0.38, hd: 0.08, shade: 0.24 });
  }
  if (!monitor && support > 0.25 && support < 0.7 && gap > 0.075 && supportDepth > 0.16) {
    const barW = Math.min(width * 0.66, 1.05);
    const z = Math.min(supportDepth - 0.08, 0.2);
    put([block(barW, 0.056, 0.085, 0, support, z, PALETTE.metal, 0.016), { ...block(barW - 0.05, 0.036, 0.004, 0, support + 0.01, z + 0.0425, PALETTE.keyboard, 0), finish: "fabric" }]);
    put([block(0.05, 0.004, 0.02, 0, support + 0.055, z, PALETTE.metalSoft, 0)]);
  }

  const { geometry: glass, width: glassW, height: glassH, midY } = screenGlass(hold, depth, curve);
  glass.translate(centre.x, 0, centre.z);

  const tones = [0, 1, 2, 3].map(() => new Color());
  const show = new Vector4(0, 0, 0, 1);
  const strip = new Vector4(0, 1, 0, 0);
  const edges = new Vector4(1, 1, 1, 1);
  const roomLight = new Color(0x8088a0);
  const lit = backlightOf(config)?.strip;
  const tape = lit && tapeOf(lit);
  const shape = tape && stripShape(tape.layout, { width, height }, tape);
  const soft = softPicture(shape?.leds ?? [], { width, height });
  const ownPicture = { value: 0 };
  const folds = { value: 0 };
  const uniforms = {
    lmSoft: { value: soft.texture },
    lmOwnPicture: ownPicture,
    lmFolds: folds,
    lmTone: { value: tones },
    lmShow: { value: show },
    lmRoom: { value: roomLight },
    lmSize: { value: new Vector2(glassW, glassH) },
    lmStrip: { value: strip },
    lmEdges: { value: edges },
  };
  const panel = new Mesh<BufferGeometry, MeshBasicMaterial>(glass, pictureMaterial(uniforms, false));
  panel.layers.enable(BLOOM_LAYER);
  // In the glow pass a whole lit screen would haze the room: it feeds the halo a hint, and none while dark.
  panel.onBeforeRender = () => {
    show.w = glowPass.on ? 0.16 * show.x : 1;
  };

  // As `paint` left them, for the strip's own colours to come over.
  const painted = { on: 0, strip: 0 };
  let oneColour = 0;
  // Nothing here asks which mode runs: a mode eases into the next, and what the strip shows is its own.
  const light = () => {
    const [own, gain] = [row.lmOwn.value, row.lmGain.value];
    ownPicture.value = own;
    // A film is never folded, a screen of one colour among it.
    folds.value = oneColour * (1 - show.y);
    show.x = (painted.on + (gain - painted.on) * own) * SCREEN_PICTURE;
    strip.w = painted.strip + (gain - painted.strip) * own;
  };
  const paint: ScreenBuild["paint"] = (lampColour, level, palette, film = 0, room, stripLit = true) => {
    const on = lampColour === null ? 0 : Math.min(Math.max(level, 0), 1);
    const many = palette !== undefined && palette.length > 1;
    // Four stops spread over the palette, whatever its length.
    tones.forEach((tone, i) => tone.set((many ? paletteColour(palette, Math.round((i * (palette.length - 1)) / 3)) : undefined) ?? lampColour ?? 0));
    show.set(0, many ? 0 : film, many ? 1 : 0, 1);
    painted.on = on;
    painted.strip = stripLit ? Math.min(Math.max(level, 0), 1) : 0;
    light();
    if (lampColour === null) for (const tone of tones) tone.set(STRIP_WHITE);
    if (room) roomLight.copy(room);
  };

  const wallZ = centre.z - toWall;
  const backlight: ScreenLayout["backlight"] =
    lit && toWall <= SPILL_WALL_MAX
      ? {
          x: centre.x,
          y: midY,
          z: wallZ + 0.012,
          gap: Math.max(toWall + rear, 0.01),
          // Round the whole screen by its layout; without one as far as the strip runs, and never less than a hand of it.
          ...(shape ? { from: 0, to: 1, edges: tapedEdges(shape, width, height) } : { ...stripRun(stripPoints(lit).map(facingFoot(tv)), tv.x, width), edges: [1, 1, 1, 1] as const }),
        }
      : null;
  if (backlight) {
    strip.set(backlight.from, backlight.to, backlight.gap, 1);
    edges.set(...backlight.edges);
  }

  // Lit, and unlit. The glow takes less of one line, which is many times the light of the LEDs it stands
  // for and hung round the screen like a neon tube, and nothing of an unlit LED.
  const led = new Vector2();
  const lmLed = {
    get value() {
      return glowPass.on ? led.set(rim?.detailed() ? 1 : LINE_GLOW, 0) : led.set(1, UNLIT_LED);
    },
  };
  const rim: RimTape | null = shape
    ? rimTape(shape, { width, height, bend: curve === null ? null : (x) => bend(x, curve) }, ledMaterial({ ...uniforms, ...row, lmLed }), ledMaterial({ ...uniforms, ...row, lmLed }, true))
    : null;
  for (const part of rim ? [rim.group, rim.through] : []) part.position.set(centre.x, mount, centre.z - depth / 2);

  if (hold.tilt) {
    const [cy, lean] = [mount, new Matrix4().makeRotationX((-hold.tilt * Math.PI) / 180)];
    const leaned = new Matrix4().makeTranslation(centre.x, cy, centre.z).multiply(lean).multiply(new Matrix4().makeTranslation(-centre.x, -cy, -centre.z));
    for (const part of body.parts) part.geometry.applyMatrix4(leaned);
    for (const object of [panel, ...(rim ? [rim.group, rim.through] : [])]) object.applyMatrix4(leaned);
  }

  const angle = hold.turn === undefined ? 0 : (-hold.turn * Math.PI) / 180;
  const turned = angle === 0 ? null : { by: angle, place: new Matrix4().makeTranslation(centre.x, 0, centre.z).multiply(new Matrix4().makeRotationY(angle)).multiply(new Matrix4().makeTranslation(-centre.x, 0, -centre.z)) };
  const behind = turned && wallAtBack({ id: "", type: "other", x: hold.x - width / 2, y: hold.y - tv.height / 2, width, height: tv.height, rotation: resolveScreenRotation(tv) }, config);
  if (turned) {
    for (const part of parts) part.geometry.applyMatrix4(turned.place);
    for (const object of [panel, ...(rim ? [rim.group, rim.through] : [])]) object.applyMatrix4(turned.place);
  }

  // A frame stands out past the glass: measured from the glass, its brightest hand fell behind the wood.
  const rail = styled?.rail ?? 0;
  const pastRail = (v: number, half: number) => (Math.abs(v) > half ? v - Math.sign(v) * Math.min(rail, Math.abs(v) - half) : v);
  const spill: ScreenBuild["spill"] = (wall) => {
    /** A sheet `x0`…`x1` across and `y0`…`y1` in the picture's own metres, laid on the wall or the desk. */
    const sheet = (x0: number, x1: number, y0: number, y1: number, fade: number, onWallNow: boolean, place: (y: number) => readonly [number, number]) => {
      const plane = new PlaneGeometry(1, 1, 28, onWallNow ? 18 : 2);
      const position = plane.getAttribute("position");
      const uv = plane.getAttribute("uv");
      const colour = new Float32Array(position.count * 4).fill(1);
      for (let i = 0; i < position.count; i++) {
        const x = x0 + (x1 - x0) * uv.getX(i);
        const y = y0 + (y1 - y0) * uv.getY(i);
        const [up, out] = place(y);
        position.setXYZ(i, centre.x + x, up, out);
        uv.setXY(i, pastRail(x, glassW / 2) / glassW + 0.5, pastRail(y, glassH / 2) / glassH + 0.5);
        colour[i * 4] = fade;
        colour[i * 4 + 3] = onWallNow ? 1 : 0;
      }
      plane.setAttribute("color", new BufferAttribute(colour, 4));
      return plane;
    };
    // The picture's own light on what it stands on, running on down past its lower rim.
    const rim = -glassH / 2 - Math.max(gap, 0) * 0.5;
    const far = Math.max(Math.min(supportDepth, 0.5) - 0.01, 0.05);
    const sheets = [sheet(-glassW / 2 - 0.15, glassW / 2 + 0.15, rim - far, rim - 0.01, 0.6, false, (y) => [support + 0.004, centre.z + rim - y])];
    if (backlight) {
      const reach = 0.8 + backlight.gap;
      sheets.push(
        sheet(
          Math.max(behind?.left ?? -wall.width / 2 - centre.x, -glassW / 2 - reach),
          Math.min(behind?.right ?? wall.width / 2 - centre.x, glassW / 2 + reach),
          Math.max(0.02 - midY, -glassH / 2 - reach),
          Math.min(wall.top - midY, glassH / 2 + reach),
          reach,
          true,
          (y) => [midY + y, backlight.z],
        ),
      );
    }
    const own = sheets[0]!.index!.count;
    const material = pictureMaterial(uniforms, true);
    const mesh = new Mesh<BufferGeometry, MeshBasicMaterial | MeshBasicMaterial[]>(joined(sheets), material);
    if (wall.hung && backlight) {
      // Drawn as if centimetres nearer, the wall's sheet washed over a picture's frame. It clears the wall as it is.
      const onWall = pictureMaterial(uniforms, true);
      onWall.polygonOffset = false;
      mesh.material = [material, onWall];
      mesh.geometry.addGroup(0, own, 0);
      mesh.geometry.addGroup(own, mesh.geometry.index!.count - own, 1);
    }
    // Drawn black in the glow pass, level with a strip on the same wall, it cut that strip's halo.
    mesh.userData[OVERLAY] = true;
    if (turned) mesh.applyMatrix4(turned.place);
    return mesh;
  };

  const live: ScreenBuild["live"] = (leds) => {
    if (leds) oneColour = soft.write(leds);
    light();
  };

  return { layout: { centre, width, height, backlight }, parts, panel, spill, paint, live, soft: soft.texture, footprints, turned, rim };
}

/** A strip with no mode running keeps this white on the wall. */
const STRIP_WHITE = 0xffc46b;

/** For a drawing nobody hands colours. */
const UNREAD: LiveRow = createLiveColours([]).row("");

const EDGES = ["top", "right", "bottom", "left"] as const satisfies readonly LedSegmentKey[];

/** How much of each edge the tape runs along; the stand's gap counts as run, as it is not told on the wall. */
function tapedEdges({ runs }: StripShape, width: number, height: number): [number, number, number, number] {
  if (runs.some(({ line }) => line)) return [1, 1, 1, 1];
  return EDGES.map((edge, i) => {
    const ends = runs.filter((run) => run.edge === edge).flatMap(({ x0, y0, x1, y1 }) => (i % 2 === 0 ? [x0, x1] : [y0, y1]));
    if (ends.length === 0) return 0;
    const share = (Math.max(...ends) - Math.min(...ends)) / ((i % 2 === 0 ? width : height) - 2 * TAPE_INSET_M);
    return share > 0.999 ? 1 : share;
  }) as [number, number, number, number];
}

/** How far across the screen the strip runs, 0 its left edge and 1 its right; one within a tenth of
 *  an edge is taken as following it round. */
function stripRun(points: readonly { x: number }[], left: number, width: number): { from: number; to: number } {
  const xs = points.map((p) => (p.x - left) / width);
  const [from, to] = [Math.min(...xs), Math.max(...xs)];
  return { from: Math.abs(from) < 0.1 ? 0 : Math.min(Math.max(from, -0.4), 0.85), to: Math.abs(to - 1) < 0.1 ? 1 : Math.max(Math.min(to, 1.4), 0.15) };
}
