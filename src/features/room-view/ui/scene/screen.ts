// The captured screen: a TV on its wall mount, its feet or a unit, or a monitor on its stand, the
// picture it shows and the light it throws. Picture and glow are one drawing in the shader, so the
// wall takes its colours from the edge of the picture beside it, as the strip behind a screen does.
import { AdditiveBlending, BufferAttribute, type BufferGeometry, Color, Mesh, MeshBasicMaterial, PlaneGeometry, Vector2, Vector4 } from "three";

import { BACKLIGHT_REACH_M, backlightBinding } from "@/features/room-map/model/backlight";
import {
  type FurniturePlacement,
  type RoomMapConfig,
  resolveFurnitureTop,
  resolveScreenAspect,
  resolveScreenKind,
  screenHeightPerWidth,
  SCREEN_KINDS,
  stripCentre,
  stripPoints,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { DESK_TOP, type FurnitureModel, placedSurfaceTop, screenBend } from "../../model/furnitureModel";
import { roomToScene, type ScenePoint, tvMountHeight } from "../../model/roomSpace";
import { paletteColour } from "../../model/roomMood";
import { BLOOM_LAYER, glowPass, OVERLAY } from "./bloom";
import { furnitureParts } from "./furniture";
import { PALETTE } from "./palette";
import { bar, block, joined, type Part, rounded, strap } from "./parts";

/** A screen this close to the TV wall hangs on it; further out it stands in the room. */
const WALL_REACH = 0.4;
const TV_UNIT_HEIGHT = 0.46;
const TV_UNIT_DEPTH = 0.42;
/** A monitor's stand: the panel's foot this far over the desk, the panel this far in from its back. */
const MONITOR_STAND = 0.1;
const MONITOR_SETBACK = 0.14;
/** How far a running mode's picture shows over the dark glass: a full one outshone the room's lights. */
const SCREEN_PICTURE = 0.85;
/** Past this from the wall, a strip behind the screen lights no wall that could be told from the room's light. */
const SPILL_WALL_MAX = 1.6;
/** Below this over what it stands on a TV keeps its feet; higher, by a wall, it hangs there. */
const FEET_MAX = 0.12;

export interface ScreenLayout {
  centre: ScenePoint;
  width: number;
  height: number;
  /** The strip's light on the wall behind, when one lights the screen: where the screen's middle falls
   *  on it, how far off it stands and the strip's run across the screen, 0 its left edge and 1 its right. */
  backlight: { x: number; y: number; z: number; gap: number; from: number; to: number } | null;
}

export interface ScreenBuild {
  layout: ScreenLayout;
  parts: Part[];
  /** The panel's face, drawn unlit so it reads as a screen, not a slab. */
  panel: Mesh<BufferGeometry, MeshBasicMaterial>;
  /** The light it throws: the strip's on the wall, held to the wall's `width` and `top`, and the
   *  picture's own on what the screen stands on. */
  spill(wall: { width: number; top: number }): Mesh<BufferGeometry, MeshBasicMaterial>;
  /** Shows the running mode in the lamps' colours, and the dark glass while none runs. `film` is how
   *  far the picture is a film's, which Ambilight takes the lights from, 0 to 1; `room` is the light
   *  the glass has to reflect. */
  paint(lampColour: number | null, level: number, palette?: readonly number[], film?: number, room?: Color): void;
  /** Footprints (centre and half sizes in the scene) that shade the floor. */
  footprints: Array<{ x: number; z: number; hw: number; hd: number; shade: number }>;
  /** The desk a monitor stands on, which carries it when it is carried. */
  deskId: string | null;
}

// `p` runs over the screen from its lower left, 0 to 1. Still pictures all three: nothing here takes
// a time, so a room at rest draws no frame for them.
const PICTURE = /* glsl */ `
uniform vec3 lmTone[4];
uniform vec4 lmShow;
uniform vec3 lmRoom;
uniform vec2 lmSize;
uniform vec4 lmStrip;
vec3 lmPicture(vec2 p, float rim) {
  // One colour in four folds, dark to full: a white mode's plain sheet read as an empty panel. The
  // strip throws the colour whole.
  float fold = p.y + 0.34 * p.x + 0.11 * sin(p.x * 4.2 + 0.6);
  vec3 folds = smoothstep(vec3(0.36, 0.68, 1.0), vec3(0.372, 0.692, 1.012), vec3(fold));
  vec3 card = lmTone[0] * (0.13 + 0.17 * folds.x + 0.24 * folds.y + 0.3 * folds.z - 0.09 * fract((fold - 0.04) / 0.32));
  vec3 plain = mix(card, lmTone[0], rim);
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
  if (p.y < shore) sky = sky * 0.55 + vec3(1.0, 0.55, 0.3) * 0.5 * exp(-abs(p.x - 0.66) * 9.0) * (0.5 + 0.5 * sin(p.y * 190.0));
  return mix(mix(plain, waves, lmShow.z), sky, lmShow.y);
}
`;

const GLASS = /* glsl */ `
{
  // Black glass takes the room's own light: a window's soft bars, sliding as the camera goes round.
  float lean = lmAt.x * lmSize.x + (lmAt.y - 0.5) * lmSize.y * 0.55 - lmFacing.x * 1.1 / max(lmFacing.z, 0.35);
  float pane = smoothstep(0.0, 0.07, abs(fract(lean * 0.9) - 0.5) - 0.12) * smoothstep(0.5, 0.4, abs(fract(lean * 0.9) - 0.5));
  float edge = pow(1.0 - clamp(lmFacing.z, 0.0, 1.0), 3.0);
  vec3 glass = vec3(0.002, 0.0025, 0.004) + lmRoom * (0.004 + 0.018 * lmAt.y + 0.042 * pane * lmAt.y + 0.07 * edge);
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
  lmLight *= lmStrip.w * (wall ? 0.95 / (1.0 + pow2(lmStrip.z / 0.26)) : 0.4 * lmShow.x);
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
  diffuseColor = vec4(lmLight * close * close / (1.0 + away / reach + pow2(away / reach)), 1.0);
}
`;

function pictureMaterial(uniforms: Record<string, { value: unknown }>, spill: boolean): MeshBasicMaterial {
  const material = new MeshBasicMaterial(spill ? { vertexColors: true, transparent: true, depthWrite: false, blending: AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3 } : {});
  const varyings = "#include <common>\nvarying vec2 lmAt;\nvarying vec3 lmFacing;\nvarying vec3 lmLight;";
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", spill ? varyings + PICTURE : varyings)
      // The camera's way in the world: a room is drawn without perspective, so one for the whole glass.
      .replace("#include <begin_vertex>", `#include <begin_vertex>\nlmAt = uv;\nlmFacing = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);\n${spill ? SPILL_COLOUR : ""}`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", varyings + PICTURE).replace("#include <color_fragment>", spill ? SPILL : GLASS);
  };
  material.customProgramCacheKey = () => `lm-screen-${spill}`;
  return material;
}

/** How far a panel bent to `radius` comes forward at `x` from its middle; a flat one has none. */
const bend = (x: number, radius: number | null) => (radius === null ? 0 : radius - Math.sqrt(radius * radius - x * x));

export function buildScreen(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>): ScreenBuild | null {
  const tv = config.tvAnchor;
  if (!tv) return null;
  const dims = config.dimensions;
  const width = tv.width;
  const height = width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect));
  const desk = config.furniture.find((f) => {
    const model = models.get(f.id);
    return model?.kind === "desk" && model.screenX !== null;
  });
  const deskUnder = desk !== undefined;
  // The user's pick wins; absent, a desk under the screen makes it a monitor.
  const kind = resolveScreenKind(tv.screenKind) ?? (deskUnder ? SCREEN_KINDS.MONITOR : SCREEN_KINDS.TV);
  const monitor = kind === SCREEN_KINDS.MONITOR;
  const deskTop = desk ? (resolveFurnitureTop(desk) ?? DESK_TOP) : DESK_TOP;
  let mount = tvMountHeight(tv, dims);
  let planY = tv.y + tv.height / 2;
  if (monitor && desk) {
    // The room's 40% default sank a wide monitor into the desk and floated a small one on a pole:
    // with no height of its own it stands on the desk, and a set height never goes through the top.
    const resting = deskTop + MONITOR_STAND + height / 2;
    mount = tv.mountHeightMeters == null ? resting : Math.max(mount, deskTop + 0.02 + height / 2);
    // On the top, near its back, where a desk's monitor stands; a turned desk keeps the plan's spot.
    if ((desk.rotation ?? 0) % 180 === 0 && desk.height > MONITOR_SETBACK * 2) {
      planY = Math.min(Math.max(planY, desk.y + MONITOR_SETBACK), desk.y + desk.height - MONITOR_SETBACK);
    }
  }
  const centre = roomToScene(tv.x + tv.width / 2, planY, mount, dims);
  const bottom = mount - height / 2;
  const wallZ = -dims.depthMeters / 2;
  const toWall = centre.z - wallZ;
  const onWall = toWall <= WALL_REACH;
  const footprints: ScreenBuild["footprints"] = [];
  const parts: Part[] = [];
  const put = (list: readonly Part[], z = centre.z) => {
    for (const part of list) {
      part.geometry.translate(centre.x, 0, z);
      parts.push(part);
    }
  };

  // What is under it: the desk, the piece it stands over, a unit of its own, or the floor.
  const onDesk = monitor && deskUnder;
  const sx = tv.x + tv.width / 2;
  const sy = tv.y + tv.height / 2;
  const under = config.furniture.reduce((top, f) => {
    const model = models.get(f.id);
    if (!model || sx < f.x || sx > f.x + f.width || sy < f.y - 0.3 || sy > f.y + f.height) return top;
    return Math.max(top, placedSurfaceTop(model, resolveFurnitureTop(f)));
  }, 0);
  let support = onDesk ? deskTop : under;
  let supportDepth = 0.32;
  if (!monitor && under === 0 && bottom >= TV_UNIT_HEIGHT + 0.02) {
    const unitW = Math.min(Math.max(width * 1.15, 0.9), dims.widthMeters - 0.1);
    const unitZ = onWall ? wallZ + TV_UNIT_DEPTH / 2 + 0.02 : centre.z + TV_UNIT_DEPTH / 2 - 0.16;
    // The unit the room's furniture has, turned to face the room.
    const unit = furnitureParts({ id: "tv-unit", type: "storage", x: 0, y: 0, width: unitW, height: TV_UNIT_DEPTH } satisfies FurniturePlacement, { kind: "tvUnit" });
    for (const part of unit) part.geometry.rotateY(Math.PI);
    put(unit, unitZ);
    support = TV_UNIT_HEIGHT;
    supportDepth = unitZ + TV_UNIT_DEPTH / 2 - centre.z;
    footprints.push({ x: centre.x, z: unitZ, hw: unitW / 2, hd: TV_UNIT_DEPTH / 2, shade: 0.4 });
  }
  const gap = bottom - support;

  // A thin panel in a frame a few millimetres proud of its glass, its electronics in a case behind.
  const curve = screenBend(kind, resolveScreenAspect(tv.screenAspect), width);
  const depth = monitor ? 0.016 : 0.012;
  const chin = monitor ? 0.012 : 0.008;
  const frame = monitor ? 0.007 : 0.005;
  const back = -depth / 2;
  if (curve !== null) {
    const arc = Array.from({ length: 13 }, (_, i) => ((i / 6 - 1) * width) / 2).map((x) => [x, bend(x, curve)] as const);
    const shell = strap(arc, depth, height, 0, PALETTE.bezel, 0.004);
    shell.geometry.rotateX(Math.PI / 2);
    shell.geometry.translate(0, mount, 0);
    put([shell]);
  } else {
    put([block(width, height, depth, 0, bottom, 0, PALETTE.bezel, 0.004)]);
    // Its edge in metal, which is what of a screen this thin catches the light.
    for (const side of [-1, 1]) put([block(0.003, height - 0.004, depth * 0.7, side * (width / 2 - 0.0012), bottom + 0.002, -0.001, PALETTE.metalSoft, 0)]);
    put([block(width - 0.004, 0.003, depth * 0.7, 0, bottom + height - 0.0018, -0.001, PALETTE.metalSoft, 0)]);
  }
  const case_ = monitor ? { w: Math.min(width * 0.5, 0.42), h: height * 0.5, d: 0.034, y: mount - height * 0.27 } : { w: width * 0.78, h: height * 0.46, d: 0.034, y: bottom + height * 0.07 };
  const rear = back - case_.d;
  const shell = monitor ? PALETTE.metalSoft : PALETTE.metal;
  put([block(case_.w, case_.h, case_.d + 0.004, 0, case_.y, back - case_.d / 2 + 0.002, shell, 0.014)]);
  // Vents, and the sockets in a recess to one side.
  for (const k of [0, 1, 2]) put([block(case_.w * 0.5, 0.005, 0.003, 0, case_.y + case_.h * 0.84 - k * 0.014, rear - 0.0005, PALETTE.bezel, 0)]);
  put([block(case_.w * 0.16, case_.h * 0.24, 0.003, case_.w * 0.36, case_.y + case_.h * 0.12, rear - 0.0005, PALETTE.bezel, 0)]);
  // The standby light in the chin: red on a TV, white on a monitor.
  put([block(0.012, 0.0025, 0.003, monitor ? width / 2 - 0.035 : 0, bottom + chin * 0.35, depth / 2 + bend(monitor ? width / 2 - 0.035 : 0, curve), monitor ? 0xd8dde6 : 0xb3362c, 0)]);

  // Hung lower than the top of what is under it, the screen has nothing to stand on: feet or a stand
  // came out of the glass.
  const sunk = gap < -0.005;
  if (onWall && (sunk || gap > (monitor ? 0.35 : FEET_MAX))) {
    // A plate on the wall and an arm from it to the case, however far off the screen was set.
    const reach = toWall + rear;
    put([block(0.3, 0.2, 0.014, 0, mount - 0.1, -toWall + 0.007, PALETTE.metal, 0.004), block(reach > 0.12 ? 0.07 : 0.2, 0.09, Math.max(reach, 0.01), 0, mount - 0.045, rear - reach / 2 + 0.004, PALETTE.metal, 0.004)]);
  } else if (!sunk && (monitor || gap > 0.3)) {
    // One stand in the middle: a column up the back to a hinge, on a plate or, under a wide one, a splayed foot.
    const columnZ = rear - 0.022;
    const metal = monitor ? PALETTE.steel : PALETTE.metal;
    const satin = (part: Part): Part => ({ ...part, finish: "metal" });
    const plate = Math.min(monitor ? 0.25 : 0.46, width * 0.42);
    if (curve !== null) {
      for (const side of [-1, 1]) {
        const foot = bar([0, 0, columnZ], [side * width * 0.23, 0, columnZ + 0.14], 0.013, 0.009, PALETTE.metalSoft, 10);
        foot.geometry.scale(1, 0.55, 1);
        foot.geometry.translate(0, support + 0.0072, 0);
        put([satin(foot)]);
      }
    } else put([satin(block(plate, 0.009, monitor ? 0.18 : 0.26, 0, support, columnZ + 0.06, PALETTE.metalSoft, 0.004))]);
    const top = mount + (monitor ? 0.03 : 0);
    put([
      satin(block(monitor ? 0.052 : 0.08, top - support, 0.018, 0, support, columnZ, metal, 0.007)),
      satin(block(0.09, 0.09, 0.03, 0, mount - 0.045, columnZ + 0.016, PALETTE.metal, 0.01)),
    ]);
    if (monitor) {
      // The cable's way through the column.
      put([block(0.026, 0.034, 0.0195, 0, support + 0.045, columnZ, PALETTE.bezel, 0.008)]);
    }
    if (support === 0) footprints.push({ x: centre.x, z: centre.z + columnZ + 0.06, hw: plate / 2, hd: 0.12, shade: 0.3 });
  } else if (!sunk) {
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

  // The glass, clear of the frame's face: a millimetre z-fought as speckle.
  const [glassW, glassH] = [Math.max(width - 2 * frame, 0.01), Math.max(height - frame - chin, 0.01)];
  const glass = new PlaneGeometry(glassW, glassH, curve === null ? 1 : 24, 1);
  const at = glass.getAttribute("position");
  for (let i = 0; i < at.count; i++) at.setZ(i, bend(at.getX(i), curve));
  const midY = mount + (chin - frame) / 2;
  glass.translate(centre.x, midY, centre.z + depth / 2 + 0.002);

  const tones = [0, 1, 2, 3].map(() => new Color());
  const show = new Vector4(0, 0, 0, 1);
  const strip = new Vector4(0, 1, 0, 0);
  const roomLight = new Color(0x8088a0);
  const uniforms = {
    lmTone: { value: tones },
    lmShow: { value: show },
    lmRoom: { value: roomLight },
    lmSize: { value: new Vector2(glassW, glassH) },
    lmStrip: { value: strip },
  };
  const panel = new Mesh<BufferGeometry, MeshBasicMaterial>(glass, pictureMaterial(uniforms, false));
  panel.layers.enable(BLOOM_LAYER);
  // In the glow pass a whole lit screen would haze the room: it feeds the halo a hint, and none while dark.
  panel.onBeforeRender = () => {
    show.w = glowPass.on ? 0.16 * show.x : 1;
  };

  const paint: ScreenBuild["paint"] = (lampColour, level, palette, film = 0, room) => {
    const on = lampColour === null ? 0 : Math.min(Math.max(level, 0), 1);
    const many = palette !== undefined && palette.length > 1;
    // Four stops spread over the palette, whatever its length.
    tones.forEach((tone, i) => tone.set((many ? paletteColour(palette, Math.round((i * (palette.length - 1)) / 3)) : undefined) ?? lampColour ?? 0));
    show.set(on * SCREEN_PICTURE, many ? 0 : film, many ? 1 : 0, 1);
    strip.w = Math.min(Math.max(level, 0), 1);
    if (lampColour === null) for (const tone of tones) tone.set(STRIP_WHITE);
    if (room) roomLight.copy(room);
  };

  const lit = stripsBehind(config);
  const backlight: ScreenLayout["backlight"] =
    lit.length > 0 && toWall <= SPILL_WALL_MAX
      ? {
          x: centre.x,
          y: midY,
          z: wallZ + 0.012,
          gap: Math.max(toWall + rear, 0.01),
          // As far as the strip runs, and never less than a hand of it.
          ...stripRun(lit, tv.x, width),
        }
      : null;
  if (backlight) strip.set(backlight.from, backlight.to, backlight.gap, 1);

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
        uv.setXY(i, x / glassW + 0.5, y / glassH + 0.5);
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
          Math.max(-wall.width / 2 - centre.x, -glassW / 2 - reach),
          Math.min(wall.width / 2 - centre.x, glassW / 2 + reach),
          Math.max(0.02 - midY, -glassH / 2 - reach),
          Math.min(wall.top - midY, glassH / 2 + reach),
          reach,
          true,
          (y) => [midY + y, backlight.z],
        ),
      );
    }
    const mesh = new Mesh(joined(sheets), pictureMaterial(uniforms, true));
    // Drawn black in the glow pass, level with a strip on the same wall, it cut that strip's halo.
    mesh.userData[OVERLAY] = true;
    return mesh;
  };

  return { layout: { centre, width, height, backlight }, parts, panel, spill, paint, footprints, deskId: onDesk && desk ? desk.id : null };
}

/** A strip with no mode running keeps this white on the wall. */
const STRIP_WHITE = 0xffc46b;

/** The strips that light the screen from behind: the one bound to it, else those near it. */
function stripsBehind(config: RoomMapConfig): UsbStripPlacement[] {
  const tv = config.tvAnchor;
  const binding = backlightBinding(config);
  if (!tv || binding === "none") return [];
  if (binding !== "near") return [binding.strip];
  const sx = tv.x + tv.width / 2;
  const sy = tv.y + tv.height / 2;
  return config.usbStrips.filter((strip) => {
    const { x, y } = stripCentre(strip);
    const xs = stripPoints(strip).map((p) => p.x);
    const overlaps = Math.max(...xs) >= tv.x && Math.min(...xs) <= tv.x + tv.width;
    return Math.hypot(x - sx, y - sy) <= BACKLIGHT_REACH_M || (overlaps && Math.abs(y - sy) <= BACKLIGHT_REACH_M);
  });
}

/** How far across the screen those strips run, 0 its left edge and 1 its right; one within a tenth of
 *  an edge is taken as following it round. */
function stripRun(strips: readonly UsbStripPlacement[], left: number, width: number): { from: number; to: number } {
  const xs = strips.flatMap((strip) => stripPoints(strip).map((p) => (p.x - left) / width));
  const [from, to] = [Math.min(...xs), Math.max(...xs)];
  return { from: Math.abs(from) < 0.1 ? 0 : Math.min(Math.max(from, -0.4), 0.85), to: Math.abs(to - 1) < 0.1 ? 1 : Math.max(Math.min(to, 1.4), 0.15) };
}
