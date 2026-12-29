// The 3D room's scene, built from the room map. Everything here runs only while the view is on
// screen and is torn down with it (`disposeScene`). The strips and the lamps can show their own
// colours (`setLive`).
import type { ZoneMarks } from "@/features/room-map/model/zoneMarks";
import type { ZoneRect } from "@/features/room-map/model/zoneRect";
import { lampColour } from "../model/lampColours";
import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  type Camera,
  Color,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Light,
  LineBasicMaterial,
  LineSegments,
  type Material,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  type Object3D,
  Quaternion,
  Scene,
  SRGBColorSpace,
  type Texture,
  Vector3,
} from "three";

import { decorLightObjectId, furnitureObjectId, hueChannelObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "@/features/room-map/model/objectId";
import { backlightOf } from "@/features/room-map/model/backlight";
import { brandOf } from "@/features/room-map/model/brandLamps";
import { hasOwnKeys } from "@/features/room-map/model/deskKeys";
import { lampsOn } from "@/features/room-map/model/lightSeat";
import { channelStops, segmentsOf } from "@/features/room-map/model/hueLamps";
import { facesAfter } from "@/features/room-map/model/screenTurned";
import { isOverhead } from "@/features/room-map/model/hueHang";
import { outsideOutline } from "@/features/room-map/model/roomFootprint";
import {
  type RoomMapConfig,
  resolveDeskStyle,
  resolveFurnitureTop,
  resolveHueFacing,
  resolveHueFixture,
  resolveRoomFootprint,
  resolveRoomSurfaces,
  resolveWallColors,
  resolveScreenRotation,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { coveredRects, deskOutline, deskPlan } from "../model/deskPlan";
import type { PickLeg, Pickable } from "../model/picking";
import { nearestWallFacing, type OutlineEdge, roomEdges } from "../model/roomOutline";
import { hueChannelScenePoint, roomToScene, type ScenePoint, tvMountHeight } from "../model/roomSpace";
import { OVER_SCREEN, WALL_OPENINGS_SHARE } from "../model/pictureDrawn";
import { ridersOf } from "../model/riders";
import { contactShadow, FLOOR_NAME, floorFinish, floorParts, NOT_FLOOR, roomLights, WALL_THICKNESS, wallFootShade, type WallGap, wallGeometry } from "./scene/environment";
import { baseOf, classifyFurniture, drawnTop, placedSurfaceTop } from "../model/furnitureModel";
import { type LampFamily, ONE_SIDED } from "../model/lampFamily";
import { isDevice, variantOf } from "../model/deviceLooks";
import { hasOwnModel, nearestTo } from "../model/lampLooks";
import { DUSK_AT, filmShare, type MoodLevels, paletteColour, pastDusk } from "../model/roomMood";
import { furnitureParts, groundShade } from "./scene/furniture";
import { buildGlow, FROST, frostedShade, type Lamp, lampHue, lampLevel, litMaterial, poolTexture, type SentLight, type WallPlane } from "./scene/glow";
import { PALETTE } from "./scene/palette";
import { type FinishKind, finishMaterial } from "./scene/finishes";
import { noteRun, type Painted, recolour } from "./scene/recolour";
import { joined, mergeParts, type Part, transformParts } from "./scene/parts";
import { type LampFixture, lampFixture, type LampGlow } from "./scene/lamps";
import { lampLights } from "./scene/lampLights";
import type * as Devices from "./scene/devices";
import type * as Looks from "./scene/lookRoom";
import { astray, cutAlong, liesAt, stripThrough } from "./scene/lampZones";
import { BLOOM_LAYER, OVERLAY, glowPass } from "./scene/bloom";
import { type Liftable, type LiftedPiece, liftPiece, spanHider, spansOf } from "./scene/lift";
import { beamGeometry, columnFoot, columnGeometry, decorLights, doorGaps, gappedWallGeometry, openingsTop, planStructures, thresholds } from "./scene/structures";
import { type SavedStrip, placementTape } from "@/features/strips/model/placementStrip";
import { standsIn } from "../model/screenHold";
import { KIT } from "./scene/accentKit";
import type * as Accents from "./scene/accents";
import { buildScreen } from "./scene/screen";
import { buildSelectionMark, type MarkShape, type SelectionMark } from "./scene/selection";
import { type Beams, buildBeams } from "./scene/beams";
import { buildZoneBoxes, type ZoneLight } from "./scene/zoneBoxes";
import type { LedTape } from "./scene/ledTape";
import { asSeen, createLiveColours, readsLive } from "./scene/liveColours";
import { type DrawnStrip, drawStrip, STRIP_GLOW, stripPaint, stripsTop, woundColumns } from "./scene/strips";

/** Of the picked one's mark, for the rest of its group. */
const GROUP_MARK = 0.6;
/** The carried light's amber, so a dock drag reads as the same gesture. */
const HELD_LIGHT = 0xffb020;
const STRAY = 0xffe6cc;
const SKY_OUTSIDE = { night: new Color(0x1a2342), dusk: new Color(0x3a4568), day: new Color(0xbcd4ee) };
const LAMP_BOUNCE = 0.35;
const PALETTE_BOUNCE_SATURATION = 0.5;
/** Full day still leaves lit lamps half their say in the room's light. */
const DAY_OVER_LAMPS = 0.5;

interface Rig {
  sky: Color;
  ground: Color;
  hemi: number;
  key: number;
  keyColour: Color;
  fill: number;
}

function scratchRig(): Rig {
  return { sky: new Color(), ground: new Color(), hemi: 0, key: 0, keyColour: new Color(), fill: 0 };
}

/** `out` may be `a`: setMood runs every frame of an ease, so nothing is allocated here. */
function lerpRig(out: Rig, a: Rig, b: Rig, t: number): void {
  out.sky.lerpColors(a.sky, b.sky, t);
  out.ground.lerpColors(a.ground, b.ground, t);
  out.keyColour.lerpColors(a.keyColour, b.keyColour, t);
  out.hemi = a.hemi + (b.hemi - a.hemi) * t;
  out.key = a.key + (b.key - a.key) * t;
  out.fill = a.fill + (b.fill - a.fill) * t;
}
const UNLIT_STRIP = new Color(0x2a2a2e);
/** A wall between the camera and the room drops to this, so the room reads as a cutaway. */
const WALL_CUT_HEIGHT = 0.2;
/** How quickly a wall eases to its new height as the camera turns: most of the way in about 0.2 s. */
const CUT_EASE_MS = 70;
/** At full height the walls hid the far half of the floor from a raised view. */
const WALL_STANDING_SHARE = 0.7;
const COLUMN_SIGHT = 0.3;
/** A beam's end within this of a wall rests on it. */
const BEAM_REST = 0.3;

const wallItemsId = (edge: number) => `wall-items:${edge}`;
const wallLooksId = (edge: number) => `wall-looks:${edge}`;

function distanceToEdge(x: number, z: number, e: OutlineEdge): number {
  const t = Math.min(Math.max(((x - e.ax) * (e.bx - e.ax) + (z - e.az) * (e.bz - e.az)) / (e.length * e.length), 0), 1);
  return Math.hypot(x - (e.ax + (e.bx - e.ax) * t), z - (e.az + (e.bz - e.az) * t));
}

/** Parts in these colours are metal or glass: a satin finish instead of the matte one. */
const SATIN = new Set<number>([PALETTE.metal, PALETTE.metalSoft, PALETTE.bezel, PALETTE.keyboard, PALETTE.handle]);

export interface RoomSceneOptions {
  /** The key light casts a shadow map; off leaves only the contact shadows. */
  shadows: boolean;
  /** Lambert shading instead of the standard (PBR) material — a smaller shader to compile. */
  lambert: boolean;
  /** Each Hue channel's fixture by channel index; one not listed draws as a bulb. */
  lampFamilies?: ReadonlyMap<number, LampFamily>;
  /** To place things by, seen from straight above: the lamps give no light, and what hangs overhead is left
   *  out, since it hid what stands under it. Whoever draws over it says where those are. */
  calm?: boolean;
  /** The models `needsAccents` asks for; without them the room is drawn as if it held none. */
  accents?: typeof Accents;
  /** The lamps `needsLooks` asks for; without them each is drawn as the nearest there is. */
  looks?: typeof Looks;
  /** The devices `needsDevices` asks for, by the same rule. */
  devices?: typeof Devices;
  /** The saved strips, whose layouts give the one behind the screen its shape. */
  strips?: readonly SavedStrip[];
}

/** How thick a wall shelf's board is. */
const SHELF_BOARD = 0.026;

/** A piece's top as something stands on it, in the scene frame. */
interface Surface {
  x: number;
  z: number;
  /** The rotation the piece was placed with (radians), undone to test a point against it. */
  angle: number;
  hw: number;
  hd: number;
  top: number;
}

/** The highest surface under a point that is not above it: a lamp on a desk stands on the desk, one
 *  over an empty floor on the floor. */
function surfaceUnder(x: number, z: number, y: number, surfaces: readonly Surface[]): number {
  let best = 0;
  for (const s of surfaces) {
    const dx = x - s.x;
    const dz = z - s.z;
    const lx = dx * Math.cos(s.angle) + dz * Math.sin(s.angle);
    const lz = -dx * Math.sin(s.angle) + dz * Math.cos(s.angle);
    if (Math.abs(lx) <= s.hw && Math.abs(lz) <= s.hd && s.top <= y + 0.02 && s.top > best) best = s.top;
  }
  return best;
}

/** The box a light is picked and held by. A downlight's lens is a centimetre thick: as thin, it was
 *  hard to click. */
const glowHalf = ({ radii: [x, y, z] }: LampGlow): [number, number, number] => [x, Math.max(y, 0.04), z];

/** A light's colours as a screen shows them, by its object id: a strip's LED by LED, and each zone of a lamp's under its
 *  own channel's. */
export type LiveLightColours = ReadonlyMap<string, Uint8Array>;

export interface RoomScene {
  scene: Scene;
  /** How high its walls stand where none is cut away. */
  standing: number;
  /** Starts those walls at `height`, for `cutWalls` to ease them to where they stand. */
  standFrom(height: number): void;
  /** Lowers the walls standing between the camera and the room, eased over `dtMs` since the last
   *  call (omitted: at once); true when anything changed. */
  cutWalls(cameraDirection: Vector3, dtMs?: number): boolean;
  /** A wall or column is still on its way to the height the last cut asked for. */
  settling(): boolean;
  setPixelsPerMetre(ppm: number): void;
  /** What a click can land on: every light, piece of furniture and the screen. */
  pickables: readonly Pickable[];
  /** Marks the object with this id, or nothing; true when the mark changed. */
  select(objectId: string | null): boolean;
  /** Marks these besides it, fainter: the rest of its group. True when that changed. */
  selectGroup(objectIds: readonly string[]): boolean;
  /** How far the selected strip shows through the screen it is behind, over 0 to 1; false when none does. */
  showThrough(share: number): boolean;
  /** Outlines the Hue zones being edited, or none; true when that changed. */
  markZones(marks: ZoneMarks | null): boolean;
  /** A zone carried or resized, as its whole box on the plan rectangle; null sets it down. */
  holdZone(zoneId: string, rect: ZoneRect | null, centerZ?: number): boolean;
  /** A light's dock fields while dragged: its box where they put its stored point, as a carried light
   *  shows it, and its throw turned to `facing` (degrees) when one is held; null hides the box and
   *  puts the throw back. The lamp moves when the room is built again. */
  holdLight(objectId: string, at: ScenePoint | null, facing?: number): boolean;
  /** Draws a strip as `strip` has it, its box and its mark with it, over the room as it was built; null
   *  puts back the one it was built with. Whole, the runs on a wall cut away too: it is being shaped. */
  holdStrip(objectId: string, strip: UsbStripPlacement | null): void;
  /** Draws the windows, doors and pictures of `changed`, by object id, as `next` has them, over the room as it was
   *  built, its walls as high as they then stand. False, and nothing drawn, where the room has to be built. */
  rehang(next: RoomMapConfig, changed: ReadonlySet<string>): boolean;
  /** Draws which way each one-sided Hue light throws (`scene/beams.ts`), at View's strength for 0
   *  and Edit's for 1; none until asked. */
  setThrows(editing: number): void;
  /** Turns what faces the camera (the selection's ring, a zone's name) to it; call before each draw. */
  faceCamera(cameraQuaternion: Quaternion, camera?: Camera): void;
  /** `null` keeps each lamp's own colour; a palette gives lamp i stop i mod n. */
  setMood(lampColour: number | null, levels: MoodLevels, palette?: readonly number[]): void;
  /** Strips that cannot be lit, by object id: dark whatever runs, the one behind the screen too. */
  setUnlit(ids: ReadonlySet<string>): void;
  /** The strips' own colours by object id, three bytes for each LED, `share` of them over what is drawn
   *  without them and as lit as `gain`, both 0 to 1. True when that changes the picture. */
  setLive(colours: LiveLightColours | null, share: number, gain: number): boolean;
  /** How far the followed screen turns on its spot while that piece under it turns by `radians`. */
  screenTurns(objectId: string, radians: number): number;
  /** Null for a lamp: its light and glow are built into the scene. Without riders a desk leaves its
   *  monitor, as an inspector edit does; `group` rides whatever it is, on a lamp too. */
  lift(objectId: string, withRiders?: boolean, group?: readonly string[]): LiftedPiece | null;
  paint(): Painted;
  /** Shows it in the colours `before` has now, and hands back what brings its own in, 0 to 1; null where they are
   *  the same. A lift brings them in at once: it copies them. */
  repaintFrom(before: RoomScene): ((share: number) => void) | null;
  /** Shifts the mark by this much in the scene, as a piece slid in place moves: the selection's, or that object's. */
  shiftMark(dx: number, dz: number, objectId?: string, as?: MarkShape): void;
  /** Where to aim and how far the room reaches from it. */
  target: Vector3;
  radius: number;
}

export function buildRoomScene(config: RoomMapConfig, options: RoomSceneOptions): RoomScene {
  const steps = roomSteps(config, options);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** The same build in pieces of a few milliseconds, so the page can answer a press between two of them. One
 *  given up half way holds nothing of the graphics card's. */
export function* roomSteps(config: RoomMapConfig, options: RoomSceneOptions): Generator<undefined, RoomScene> {
  const dims = config.dimensions;
  const W = dims.widthMeters;
  const D = dims.depthMeters;
  const H = dims.heightMeters;
  // No background: the view's own backdrop shows through the canvas.
  const scene = new Scene();

  const lights = roomLights(W, D, H, options.shadows);
  scene.add(lights.hemisphere, lights.key, lights.fill);

  const solid = (roughness: number, metalness = 0): Material =>
    options.lambert ? new MeshLambertMaterial({ vertexColors: true }) : new MeshStandardMaterial({ vertexColors: true, roughness, metalness });

  // The rectangle is drawn as no outline at all.
  const footprint = resolveRoomFootprint(config);
  const corners = footprint.length > 4 ? footprint : null;
  const edges = roomEdges(W, D, corners);
  const finish = resolveRoomSurfaces(config);
  const paintOf = resolveWallColors(config);
  const gaps = doorGaps(config, edges);
  const laidFloor = [...floorParts(W, D, corners, edges, finish.floor, gaps), ...thresholds(gaps, edges)];
  for (const { geometry } of laidFloor) {
    if (geometry.getAttribute("uv")) continue;
    geometry.setAttribute("uv", new BufferAttribute(new Float32Array(geometry.getAttribute("position").count * 2).fill(NOT_FLOOR), 2));
  }
  const { kind: floorKind, seam } = floorFinish(finish.floor);
  const floor = mergeParts(laidFloor, finishMaterial(floorKind, { lambert: options.lambert, seam }), false);
  if (floor) {
    floor.name = FLOOR_NAME;
    floor.castShadow = false;
    scene.add(floor);
  }

  yield;

  const models = classifyFurniture(config);
  const stands = standsIn(config, models);
  const byFinish = new Map<string, { kind: FinishKind; castShadow: boolean; parts: Part[]; owners: (string | null)[]; at: number[] }>();
  const runs: Painted["parts"] = new Map();
  const shadows: BufferGeometry[] = [wallFootShade(edges, gaps)];
  const shadowOwners: (string | null)[] = [null];
  const liftables = new Map<string, Liftable>();
  const liftable = (id: string, x: number, z: number) => {
    const entry: Liftable = { spans: [], extras: [], pivot: { x, z } };
    liftables.set(id, entry);
    return entry;
  };
  const surfaces: Surface[] = [];
  const pickables: Pickable[] = [];
  const kindOf = (part: Part): FinishKind => part.finish ?? (SATIN.has(part.color) ? "satin" : "matte");
  const made = new Map<string | null, number>();
  const sort = (parts: readonly Part[], owner: string | null = null) => {
    for (const part of parts) {
      const at = made.get(owner) ?? 0;
      made.set(owner, at + 1);
      const kind = kindOf(part);
      const castShadow = part.castShadow !== false;
      const key = castShadow ? kind : `${kind}:overhead`;
      const list = byFinish.get(key);
      if (list) {
        list.parts.push(part);
        list.owners.push(owner);
        list.at.push(at);
      } else byFinish.set(key, { kind, castShadow, parts: [part], owners: [owner], at: [at] });
    }
  };
  for (const item of config.furniture) {
    const model = models.get(item.id);
    if (!model) continue;
    yield;
    const base = baseOf(model);
    const centre = roomToScene(item.x + item.width / 2, item.y + item.height / 2, 0, dims);
    const place = new Matrix4()
      .makeTranslation(centre.x, base, centre.z)
      .multiply(new Matrix4().makeRotationY(-((item.rotation ?? 0) * Math.PI) / 180));
    // A keyboard of the user's own lies where the desk has one drawn.
    const bare = model.kind === "desk" && (model.screenX !== null || model.keys !== undefined) && hasOwnKeys(config, item);
    const parts = furnitureParts(item, model.kind === "monitor" ? { ...model, pole: stands.get(item.id) } : bare ? { ...model, bare } : model, options.accents);
    transformParts(parts, place);
    const id = furnitureObjectId(item.id);
    liftable(id, centre.x, centre.z).turn = -((item.rotation ?? 0) * Math.PI) / 180;
    sort(parts, id);
    for (const s of groundShade(item, model)) {
      shadows.push(contactShadow(s.hw, s.hd, s.shade, place.clone().multiply(new Matrix4().makeTranslation(s.x, 0, s.z)), s.round, s.margin));
      shadowOwners.push(id);
    }
    // A lamp over a wall shelf stands on its board.
    const top = model.kind === "wallShelf" ? SHELF_BOARD : placedSurfaceTop(model, resolveFurnitureTop(item));
    const height = Math.max(drawnTop(item, model), 0.02);
    const angle = ((item.rotation ?? 0) * Math.PI) / 180;
    const covered = coveredRects(item).map((r) => ({
      ...r,
      centre: { x: centre.x + r.x * Math.cos(angle) - r.y * Math.sin(angle), y: base + height / 2, z: centre.z + r.x * Math.sin(angle) + r.y * Math.cos(angle) },
    }));
    pickables.push({
      id,
      kind: "furniture",
      centre: { x: centre.x, y: base + height / 2, z: centre.z },
      half: [item.width / 2, height / 2, item.height / 2],
      angle,
      ...(model.kind === "computer" && model.under ? { under: model.under } : {}),
      ...((model.kind === "monitor" || model.kind === "wallShelf") && { raised: true, rises: true }),
      // An L's open corner is the floor's: the chair standing in it was behind the desk's own box.
      ...(covered.length > 1 && {
        legs: covered.map((r): PickLeg => ({ centre: r.centre, half: [r.hw, height / 2, r.hd], angle })),
        outline: deskOutline(item.width, item.height, deskPlan(item.width, item.height, resolveDeskStyle(item)?.shape)),
      }),
    });
    // A light is not let down onto a computer or a speaker by chance, but one that is over it stands on it.
    const stand = model.kind === "computer" || model.kind === "speaker" ? base + height : top > 0 ? base + top : 0;
    if (stand > 0) for (const { centre: at, hw, hd } of covered) surfaces.push({ x: at.x, z: at.z, angle, hw, hd, top: stand });
  }

  // Hue lights as their fixtures; the bodies join the furniture's meshes, the lit parts the glow.
  const mount = tvMountHeight(config.tvAnchor, dims);
  // A fixture stands or hangs at a height of its own, so what is held is drawn by the same rules.
  const fixtures = new Map<string, (at: ScenePoint, facing: number) => LampFixture>();
  const stand = (id: string, family: LampFamily, point: ScenePoint, facing: number, lying = false) => {
    const build = (at: ScenePoint, turn: number) => lampFixture(family, at, surfaceUnder(at.x, at.z, at.y, surfaces), H, turn, lying);
    fixtures.set(id, build);
    return build(point, facing);
  };
  const overhead = (family: LampFamily, height: number) => options.calm === true && isOverhead(family, height, H);
  /** The lamps' lit parts, a piece for each zone: `hues` has them whole, one for each light of the room. */
  const lamps: Lamp[] = [];
  const strays: number[] = [];
  const channels = channelStops(config.hueChannels);
  const looks = options.looks?.lookRoom({ kit: KIT, Box3, Color, Matrix4, Quaternion, Vector3, BLOOM_LAYER, FROST, glowPass, lampHue, lampLevel, litMaterial, mergeParts, devices: options.devices });
  /** A pair of speakers goes to both sides of the screen, however wide it is. */
  const apart = Math.max((config.tvAnchor?.width ?? 0) / 2 + 0.1, 0.42);
  const piecesOf = new Map<Lamp, Lamp[]>();
  /** The boxes of the looks on each wall, by edge index. */
  const looksOn = new Map<number, Pickable[]>();
  const hues: Lamp[] = config.hueChannels.map((channel, index) => {
    const point = hueChannelScenePoint(channel, config.zones, dims, mount);
    const spots = segmentsOf(channel, config).map((one) => hueChannelScenePoint(one, config.zones, dims, mount));
    const stops = channels[index]!;
    const brand = brandOf(channel);
    const drawnAs = resolveHueFixture(channel) ?? options.lampFamilies?.get(channel.channelIndex) ?? "bulb";
    const stored = resolveHueFacing(channel);
    const aims = ONE_SIDED.has(drawnAs);
    const toWall = aims && stored !== undefined ? (stored * Math.PI) / 180 : nearestWallFacing(point.x, point.z, edges);
    const id = hueChannelObjectId(channel.channelIndex);
    if (!options.calm) strays.push(...astray(spots, drawnAs));
    const away = edges.map((e) => distanceToEdge(point.x, point.z, e));
    const wall = Math.min(...away);
    const edge = away.indexOf(wall);
    const drawnApart =
      looks &&
      hasOwnModel(drawnAs) &&
      looks.stand(drawnAs, point, {
        spots,
        stops,
        surface: surfaceUnder(point.x, point.z, point.y, surfaces),
        ceiling: H,
        wall,
        edge,
        facing: toWall,
        colourOf: lampColour,
        // A device lights itself and the top it stands on: no wall, no ceiling and nobody's face.
        outside: isDevice(drawnAs) || (corners !== null && outsideOutline(point.x + W / 2, point.z + D / 2, corners)),
        id,
        variant: brand ? variantOf(brand.lightId ?? brand.structureId) : 0,
        apart: Math.min(apart, 0.7),
      });
    if (drawnApart) {
      const { parts, pick, held, lamp, onWall } = drawnApart;
      if (onWall && !liftables.has(wallLooksId(edge))) liftable(wallLooksId(edge), 0, 0);
      // In the hand it is itself, as a piece of furniture is.
      if (isDevice(drawnAs)) liftable(id, point.x, point.z).turn = -toWall;
      if (!overhead(drawnAs, point.y)) sort(parts, onWall ? wallLooksId(edge) : isDevice(drawnAs) ? id : null);
      fixtures.set(id, held);
      const pickable: Pickable = { id, kind: "light", ...pick, aims, rises: true, stored: point };
      pickables.push(pickable);
      if (onWall) looksOn.set(edge, [...(looksOn.get(edge) ?? []), pickable]);
      lamps.push(lamp);
      return lamp;
    }
    const family = nearestTo(drawnAs);
    const facing = ONE_SIDED.has(family) ? toWall : liesAt(spots);
    const fixture = stand(id, family, point, facing, channel.lying === true);
    const run = family === "lightstrip" && spots.length > 1 ? stripThrough(spots.map((at) => ({ ...at, y: Math.max(at.y, surfaceUnder(at.x, at.z, at.y, surfaces) + 0.05) })), fixture.glow) : null;
    const pieces = run?.pieces ?? (spots.length > 1 ? cutAlong(fixture.glow, spots) : [fixture.glow]);
    if (!overhead(family, point.y)) sort([...fixture.body, ...(run?.pieces ?? [fixture.glow]).map(frostedShade)]);
    if (run) {
      const { centre, half } = run.whole;
      fixtures.set(id, (at) => ({ body: [], glow: { at: { x: at.x + centre.x - point.x, y: at.y + centre.y - point.y, z: at.z + centre.z - point.z }, radii: half, shape: "bar" } }));
    }
    pickables.push({
      id,
      kind: "light",
      centre: run?.whole.centre ?? fixture.glow.at,
      half: run?.whole.half ?? glowHalf(fixture.glow),
      angle: run ? 0 : facing,
      ...(run && { legs: run.legs }),
      aims: ONE_SIDED.has(family),
      rises: true,
      stored: point,
    });
    const outside = corners !== null && outsideOutline(fixture.glow.at.x + W / 2, fixture.glow.at.z + D / 2, corners);
    const whole: Lamp = { ...fixture.glow, beam: fixture.beam, back: fixture.back, color: lampColour(stops[0]!), stops, outside };
    const own = pieces.length === 1 ? [whole] : pieces.map((piece, i): Lamp => ({ ...whole, ...piece, stops: [stops[i]!], share: 1 / pieces.length }));
    piecesOf.set(whole, own);
    lamps.push(...own);
    return whole;
  });
  if (strays.length > 0) {
    const lines = new LineSegments(new BufferGeometry().setAttribute("position", new Float32BufferAttribute(strays, 3)), new LineBasicMaterial({ color: STRAY, transparent: true, opacity: 0.7, toneMapped: false }));
    lines.userData[OVERLAY] = true;
    scene.add(lines);
  }

  // The house's own lights after the Hue ones.
  for (const light of decorLights(config, H)) {
    const point = roomToScene(light.x, light.y, light.height, dims);
    const id = decorLightObjectId(light.id);
    const fixture = stand(id, light.fixture, point, 0);
    if (!overhead(light.fixture, light.height)) sort([...fixture.body, frostedShade(fixture.glow)]);
    pickables.push({
      id,
      kind: "light",
      centre: fixture.glow.at,
      half: glowHalf(fixture.glow),
      angle: 0,
      rises: true,
      stored: point,
    });
    const outside = corners !== null && outsideOutline(fixture.glow.at.x + W / 2, fixture.glow.at.z + D / 2, corners);
    lamps.push({
      ...fixture.glow,
      beam: fixture.beam,
      back: fixture.back,
      color: light.colour,
      own: true,
      outside,
    });
  }

  yield;

  const live = createLiveColours(config.usbStrips.map((strip) => usbStripObjectId(strip.stripId)));
  const backlight = backlightOf(config)?.strip;
  const behind = backlight && usbStripObjectId(backlight.stripId);
  const tapeOf = (strip: UsbStripPlacement) => placementTape(strip, config.usbStrips, options.strips ?? []);
  const screen = buildScreen(config, models, options.accents, tapeOf, live.row(behind ?? ""));
  scene.userData.textures = [live.texture, ...(screen ? [screen.soft] : [])] satisfies Texture[];
  if (screen) {
    sort(screen.parts, TV_ANCHOR_OBJECT_ID);
    const { centre, width, height } = screen.layout;
    const by = screen.turned?.by ?? 0;
    pickables.push({ id: TV_ANCHOR_OBJECT_ID, kind: "tv", centre, half: [width / 2, height / 2, 0.06], angle: 0 - by, rises: true });
    for (const f of screen.footprints) {
      const place = new Matrix4().makeTranslation(f.x, 0, f.z);
      shadows.push(contactShadow(f.hw, f.hd, f.shade, screen.turned ? place.premultiply(screen.turned.place) : place));
      shadowOwners.push(TV_ANCHOR_OBJECT_ID);
    }
    const own = [screen.panel, ...(screen.rim ? [screen.rim.group, screen.rim.through] : [])];
    scene.add(...own);
    const lifts = liftable(TV_ANCHOR_OBJECT_ID, centre.x, centre.z);
    if (by !== 0) lifts.turn = by;
    lifts.extras.push(...own);
  }
  // The USB strips: one behind the screen is its backlight, picked there; any other runs as a lit line
  // a centimetre wide at its height. A strip was listed in the dock and drawn nowhere.
  const stripMaterials: MeshBasicMaterial[] = [];
  const tapes: LedTape[] = [];
  const drawnStrips = new Map<string, { drawn: DrawnStrip; pickable: Pickable }>();
  /** What of the strips lies on each wall, by edge index. */
  const onWall = new Map<number, { objects: Object3D[]; picks: { hidden?: boolean }[] }>();
  for (const strip of config.usbStrips) {
    const id = usbStripObjectId(strip.stripId);
    if (screen && strip === backlight) {
      const { centre, width, height } = screen.layout;
      pickables.push({ id, kind: "light", centre, half: [width / 2 + 0.05, height / 2 + 0.05, 0.08], angle: 0 - (screen.turned?.by ?? 0), around: TV_ANCHOR_OBJECT_ID, through: screen.rim !== null });
      continue;
    }
    yield;
    const drawn = drawStrip(strip, config, models, undefined, options.lambert, tapeOf(strip)?.spare);
    if (!drawn) continue;
    stripMaterials.push(readsLive(drawn.lit, live.row(id)));
    tapes.push(...drawn.tapes);
    scene.add(...drawn.objects);
    liftable(id, drawn.pivot.x, drawn.pivot.z).extras.push(...drawn.objects);
    const pickable: Pickable = { id, kind: "light", ...drawn.pick, line: true, rises: true };
    pickables.push(pickable);
    drawnStrips.set(id, { drawn, pickable });
    for (const { wall, leg, top, objects } of drawn.onWalls) {
      if (top <= WALL_CUT_HEIGHT) continue;
      const edge = edges.findIndex((e) => {
        const alongX = e.outwardZ !== 0;
        const from = alongX ? Math.min(e.ax, e.bx) + W / 2 : Math.min(e.az, e.bz) + D / 2;
        return alongX === wall.alongX && Math.abs((alongX ? e.az + D / 2 : e.ax + W / 2) - wall.at) < 1e-6 && Math.abs(from - wall.lo) < 1e-6;
      });
      const there = onWall.get(edge) ?? { objects: [], picks: [] };
      onWall.set(edge, there);
      there.objects.push(...objects);
      there.picks.push(pickable.legs?.[leg] ?? pickable);
    }
  }

  yield;

  // Never below a mounted screen's top edge, nor so low a window's top would notch it.
  const screenTop = screen ? screen.layout.centre.y + screen.layout.height / 2 + OVER_SCREEN : 0;
  const standingIn = (room: RoomMapConfig) => Math.min(H, Math.max(H * WALL_STANDING_SHARE, screenTop, Math.min(Math.max(openingsTop(room), stripsTop(room, backlight), looks?.top() ?? 0), H * WALL_OPENINGS_SHARE)));
  const builtStanding = standingIn(config);
  let standing = builtStanding;
  const build = planStructures(config, edges, paintOf, standing, options.accents);
  const doors = new Map<string, { edge: number; along: number; shut: () => Part[] }>();
  for (const [edge, list] of build.hangings) {
    for (const { pick, parts, shut } of list) {
      liftable(pick.id, pick.centre.x, pick.centre.z).turn = -pick.angle;
      sort(parts, pick.id);
      pickables.push(pick);
      if (shut) doors.set(pick.id, { edge, along: edges[edge]!.outwardZ !== 0 ? pick.centre.x : pick.centre.z, shut });
    }
  }
  for (const column of build.columns) {
    const at = roomToScene(column.x, column.y, 0, dims);
    const place = new Matrix4().makeTranslation(at.x, 0, at.z).multiply(new Matrix4().makeRotationY(-((column.rotation ?? 0) * Math.PI) / 180));
    shadows.push(contactShadow(column.width / 2, column.depth / 2, 0.34, place, column.shape === "round"));
    shadowOwners.push(null);
    const foot = columnFoot(column);
    transformParts([foot], place);
    sort([foot]);
  }
  for (const [edge, parts] of build.wallParts) {
    liftable(wallItemsId(edge), 0, 0);
    sort(parts, wallItemsId(edge));
  }

  // One mesh per material: a room is still a handful of draws.
  const into = (owner: string) => liftables.get(owner);
  const materials = new Map<FinishKind, Material>();
  const materialOf = (kind: FinishKind) => {
    const material = materials.get(kind) ?? finishMaterial(kind, { lambert: options.lambert });
    materials.set(kind, material);
    return material;
  };
  for (const { kind, castShadow, parts, owners, at } of byFinish.values()) {
    yield;
    const counts = parts.map(({ geometry }) => geometry.getAttribute("position").count);
    const mesh = mergeParts(parts, materialOf(kind));
    if (!mesh) continue;
    mesh.castShadow = castShadow;
    scene.add(mesh);
    spansOf(mesh, counts, owners, into);
    let start = 0;
    counts.forEach((count, i) => {
      if (owners[i]) noteRun(runs, owners[i], at[i]!, mesh.geometry, start, count);
      start += count;
    });
  }
  {
    const counts = shadows.map((g) => g.getAttribute("position").count);
    const mesh = new Mesh(
      joined(shadows),
      new MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        side: DoubleSide,
      }),
    );
    scene.add(mesh);
    spansOf(mesh, counts, shadowOwners, into);
  }

  yield;

  // Walls: one mesh per edge of the outline, so a cut is a scale change rather than a rebuild.
  // `outward` points away from the room; a wall whose outward side faces the camera is the one to
  // cut. A wall along x wraps each corner the room bulges out at, so the walls meet there; at a
  // corner it turns in at, the next wall already covers the joint from outside, and a wrap would
  // poke into the room.
  const lookGlows = (options.calm ? undefined : looks?.glow()) ?? [];
  for (const lit of lookGlows) {
    scene.add(lit.mesh);
    for (const [id, entry] of liftables) entry.spans.push(...lit.of(id));
  }
  const looksOnWall = (edge: number) => lookGlows.flatMap((lit) => lit.onWall(edge));
  const wallMaterial = solid(0.95);
  const walls = edges.map((e, i) => {
    const alongX = e.outwardZ !== 0;
    const wrapA = alongX && e.convexA ? WALL_THICKNESS : 0;
    const wrapB = alongX && e.convexB ? WALL_THICKNESS : 0;
    const dx = (e.bx - e.ax) / e.length;
    const dz = (e.bz - e.az) / e.length;
    const x = (e.ax + e.bx) / 2 + (dx * (wrapB - wrapA)) / 2 + (e.outwardX * WALL_THICKNESS) / 2;
    const z = (e.az + e.bz) / 2 + (dz * (wrapB - wrapA)) / 2 + (e.outwardZ * WALL_THICKNESS) / 2;
    const span = e.length + wrapA + wrapB;
    const shaped = (gaps: readonly WallGap[] = []) =>
      gaps.length > 0 ? (gappedWallGeometry(alongX, span, alongX ? x : z, gaps, WALL_THICKNESS, paintOf(i)) ?? wallGeometry(alongX, 0.01, paintOf(i))) : wallGeometry(alongX, span, paintOf(i));
    const mesh = new Mesh(shaped(build.gaps.get(i)), wallMaterial);
    mesh.position.set(x, 0, z);
    mesh.scale.y = standing;
    mesh.receiveShadow = true;
    scene.add(mesh);
    const hangings = build.hangings.get(i)?.map(({ pick }) => pick) ?? [];
    const spans = [...[wallItemsId(i), wallLooksId(i), ...hangings.map(({ id }) => id)].flatMap((id) => liftables.get(id)?.spans ?? []), ...looksOnWall(i)];
    return {
      mesh,
      shaped,
      outward: new Vector3(e.outwardX, 0, e.outwardZ),
      items: spans.length > 0 ? spanHider(spans) : null,
      picks: [...hangings, ...(onWall.get(i)?.picks ?? []), ...(looksOn.get(i) ?? [])],
      strips: [...(onWall.get(i)?.objects ?? [])],
      lowered: false,
    };
  });
  // A column is cut only in the camera's line to the room: cut for merely being near, it read as a stool.
  // One with a strip round it, one carried onto it too, stands as high as that goes and is never cut: the lit
  // tape hung in the air.
  const wound = woundColumns(config.usbStrips.filter((strip) => strip !== backlight), config);
  let heldRound: ReadonlyMap<string, number> = new Map();
  const woundTo = (id: string) => Math.min(H, Math.max(wound.get(id) ?? 0, heldRound.get(id) ?? 0));
  const columns = build.columns.map((column) => {
    const mesh = new Mesh(columnGeometry(column, finish.walls), wallMaterial);
    const at = roomToScene(column.x, column.y, 0, dims);
    mesh.position.set(at.x, 0, at.z);
    mesh.rotation.y = -((column.rotation ?? 0) * Math.PI) / 180;
    mesh.scale.y = Math.max(standing, woundTo(column.id));
    // Walls cast none, so a column's 2 m shadow was the heaviest shape on the floor.
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return { mesh, id: column.id, reach: Math.hypot(column.width, column.depth) / 2 + COLUMN_SIGHT };
  });
  const beams = (options.calm ? [] : build.beams).map((beam) => {
    const mesh = new Mesh(beamGeometry(beam, dims, standing, finish.walls), wallMaterial);
    mesh.receiveShadow = true;
    scene.add(mesh);
    const ends = [roomToScene(beam.x1, beam.y1, 0, dims), roomToScene(beam.x2, beam.y2, 0, dims)];
    const restsOn = edges.flatMap((e, i) => (ends.some((end) => distanceToEdge(end.x, end.z, e) <= BEAM_REST) ? [i] : []));
    return { mesh, restsOn };
  });
  // The room's own surfaces: a mesh each, and as many for the same outline.
  [floor, ...[...walls, ...columns, ...beams].map(({ mesh }) => mesh)].forEach((mesh, i) => {
    if (mesh) noteRun(runs, "surfaces", i, mesh.geometry, 0, mesh.geometry.getAttribute("position").count);
  });
  const paint = (): Painted => ({ parts: runs, tints: zoneBoxes.tints });
  let bringIn: ((share: number) => void) | null = null;
  let settling = false;
  const planes: WallPlane[] = edges.map((e) => ({
    normal: new Vector3(-e.outwardX, 0, -e.outwardZ),
    offset: e.ax * e.outwardX + e.az * e.outwardZ,
    centre: e.outwardZ !== 0 ? (e.ax + e.bx) / 2 : (e.az + e.bz) / 2,
    halfLength: e.length / 2,
  }));

  // Only the Hue lights get the few real lights and set the rig; the house's own are a glow.
  const lampLit = !options.calm && hues.some((lamp) => !lamp.outside);
  const real = lampLit ? lampLights(hues, Math.max(W, D) * 1.1, options.shadows, planes) : null;
  // One real light for a lamp, whatever its zones are: there are few of them.
  for (const [whole, pieces] of piecesOf) for (const piece of pieces) piece.litByLight = whole.litByLight;
  if (real) scene.add(...real.objects);

  yield;

  const surface = poolTexture(128);
  const glow = options.calm ? null : buildGlow([...lamps, ...(looks?.spills ?? [])], planes, H, surface, standing);
  let throws: Beams | null = null;
  /** The object each channel is sent under, by its place in the room's list. */
  const sentAs: string[] = [];
  config.hueChannels.forEach((lamp, i) => segmentsOf(lamp, config).forEach((zone, k) => (sentAs[channels[i]![k]!] = hueChannelObjectId(zone.channelIndex))));
  const zonesSent = new Map<number, Float32Array>();
  const sent: SentLight = { light: new Float32Array(sentAs.length * 3), has: new Uint8Array(sentAs.length), share: 0, gain: 1, zones: zonesSent };
  let painted: Parameters<Beams["paint"]> = [null, 1, undefined, 0, sent];
  const paintLamps = () => {
    const [lampColour, level, palette] = painted;
    for (const each of [real, glow, ...lookGlows]) each?.paint(lampColour, level, palette, sent);
    throws?.paint(...painted);
  };
  if (glow) scene.add(...glow.objects);
  else surface.dispose();

  if (screen && !options.calm) {
    const spill = screen.spill({ width: W, top: standing, hung: build.hung });
    scene.add(spill);
    liftables.get(TV_ANCHOR_OBJECT_ID)?.extras.push(spill);
  }

  yield;

  const mark = buildSelectionMark(pickables);
  scene.add(mark.group);
  let marked: string | null = null;
  const groupMarks = new Map<string, SelectionMark>();
  const zoneLights: ZoneLight[] = config.hueChannels.flatMap((channel) => {
    const pick = pickables.find((p) => p.id === hueChannelObjectId(channel.channelIndex));
    if (!channel.zoneId || !channel.zoneRelativePosition || !pick) return [];
    const { half, angle } = pick;
    return [{ zoneId: channel.zoneId, rel: channel.zoneRelativePosition, half, angle, standAt: (at) => fixtures.get(pick.id)!(at, angle).glow.at }];
  });
  const zoneBoxes = buildZoneBoxes(config.zones, dims, { lights: zoneLights, outline: corners, above: options.calm });
  scene.add(zoneBoxes.group);
  const heldLight = new LineSegments(new EdgesGeometry(new BoxGeometry(1, 1, 1)), new LineBasicMaterial({ color: HELD_LIGHT }));
  heldLight.visible = false;
  scene.add(heldLight);

  // A room with no lamps keeps its evening light whatever the mode; the Ambient light moves it
  // toward night or day. A lamp-lit room's unlit end is a dusk, so the lamps going out reads.
  const evening: Rig = { sky: lights.hemisphere.color.clone(), ground: lights.hemisphere.groundColor.clone(), hemi: lights.hemisphere.intensity, key: lights.key.intensity, keyColour: lights.key.color.clone(), fill: lights.fill.intensity };
  const rigs = {
    lit: { sky: new Color(0xffe4c8), ground: new Color(0x6a4c38), hemi: 0.68, key: 0.6, keyColour: evening.keyColour, fill: 0.22 },
    // Off at night keeps a cool moonlight that holds walls and floor.
    night: { sky: new Color(0x8d9ccc), ground: new Color(0x1c1a26), hemi: 0.25, key: 0.4, keyColour: new Color(0x9fb4ff), fill: 0.08 },
    dusk: { sky: new Color(0xb4bbdc), ground: new Color(0x2c2422), hemi: 0.5, key: 0.75, keyColour: new Color(0xd8d6f2), fill: 0.18 },
    day: { sky: new Color(0xf2f5ff), ground: new Color(0x6e5c4a), hemi: 1.15, key: 1.7, keyColour: new Color(0xfff6ea), fill: 0.5 },
  } satisfies Record<string, Rig>;
  const unlit = scratchRig();
  const target = scratchRig();
  const bounce = new Color();
  const glass = new Color();
  const outside = new Color();
  const hsl = { h: 0, s: 0, l: 0 };
  let paintStrip = (_material: MeshBasicMaterial, _i: number): void => {};
  let dark: ReadonlySet<string> = new Set();
  const stripOf = new Map([...drawnStrips].map(([id, { drawn }]) => [drawn.lit, id]));
  let mood: Parameters<RoomScene["setMood"]> | null = null;
  const setMood: RoomScene["setMood"] = (lampColour, levels, palette) => {
    mood = [lampColour, levels, palette];
    const { level, ambient, strip, daylight } = levels;
    const middle = lampLit ? rigs.dusk : evening;
    if (daylight <= DUSK_AT) lerpRig(unlit, rigs.night, middle, daylight / DUSK_AT);
    else lerpRig(unlit, middle, rigs.day, pastDusk(daylight));
    if (lampLit) {
      lerpRig(target, rigs.lit, rigs.day, pastDusk(daylight) * DAY_OVER_LAMPS);
      // The bounce takes some of the lamps' colour, so a red room is not lit by a peach sky.
      // An effect's mean is a pure-RGB average: at full strength its teal washed the wood out.
      if (lampColour !== null) {
        bounce.set(lampColour);
        if (palette && palette.length > 1) {
          bounce.getHSL(hsl);
          bounce.setHSL(hsl.h, hsl.s * PALETTE_BOUNCE_SATURATION, hsl.l);
        }
        target.sky.lerp(bounce, LAMP_BOUNCE);
      }
      lerpRig(unlit, unlit, target, ambient);
    }
    lights.hemisphere.color.copy(unlit.sky);
    lights.hemisphere.groundColor.copy(unlit.ground);
    lights.hemisphere.intensity = unlit.hemi;
    lights.key.color.copy(unlit.keyColour);
    lights.key.intensity = unlit.key;
    lights.fill.intensity = unlit.fill;
    painted = [lampColour, level, palette, painted[3], sent];
    paintLamps();
    // The sky outside follows the room's own hour, not its lamps.
    if (daylight <= DUSK_AT) outside.lerpColors(SKY_OUTSIDE.night, SKY_OUTSIDE.dusk, daylight / DUSK_AT);
    else outside.lerpColors(SKY_OUTSIDE.dusk, SKY_OUTSIDE.day, pastDusk(daylight));
    (materials.get("pane") as MeshBasicMaterial | undefined)?.color.copy(outside);
    // By the strip's level: Ambilight keeps the lamps at a fifth, which left the picture all but gone.
    glass.copy(unlit.sky).multiplyScalar(unlit.hemi);
    (materials.get("glass") as MeshBasicMaterial | undefined)?.color.copy(glass);
    screen?.paint(lampColour, strip, palette, filmShare({ level, strip }), glass, behind === undefined || !dark.has(behind));
    paintStrip = (material, i) => material.color.set(paletteColour(palette, i + 1) ?? lampColour ?? STRIP_GLOW).lerp(UNLIT_STRIP, dark.has(stripOf.get(material) ?? "") ? 1 : 1 - strip);
    stripMaterials.forEach(paintStrip);
  };
  setMood(null, { level: 1, ambient: 1, strip: 1, daylight: DUSK_AT });

  const zoneLight = new Color();
  const one = [0, 0, 0];
  /** What the lamps are sent, a zone each; true when they have to be drawn again. */
  const showSent = (of: LiveLightColours | null, share: number, gain: number): boolean => {
    let changed = false;
    sentAs.forEach((id, i) => {
      const bytes = of?.get(id);
      changed ||= sent.has[i] !== Number(bytes !== undefined);
      sent.has[i] = Number(bytes !== undefined);
      const count = bytes ? Math.floor(bytes.length / 3) : 0;
      if (count < 2) zonesSent.delete(i);
      if (!bytes) return;
      if (count < 2) {
        const [r, g, b] = asSeen(bytes);
        zoneLight.setRGB(r! / 255, g! / 255, b! / 255, SRGBColorSpace).toArray(one);
        changed ||= one.some((part, c) => Math.fround(part) !== sent.light[i * 3 + c]);
        sent.light.set(one, i * 3);
        return;
      }
      const last = zonesSent.get(i);
      const all = last?.length === count * 3 ? last : new Float32Array(count * 3);
      changed ||= all !== last;
      const mean = [0, 0, 0];
      for (let zone = 0; zone < count; zone++) {
        const [zr, zg, zb] = asSeen(bytes.subarray(zone * 3, zone * 3 + 3));
        zoneLight.setRGB(zr! / 255, zg! / 255, zb! / 255, SRGBColorSpace).toArray(one);
        for (let c = 0; c < 3; c++) {
          changed ||= Math.abs(all[zone * 3 + c]! - one[c]!) > 1e-4;
          all[zone * 3 + c] = one[c]!;
          mean[c]! += one[c]! / count;
        }
      }
      sent.light.set(mean, i * 3);
      zonesSent.set(i, all);
    });
    changed ||= sent.has.includes(1) && (sent.share !== share || sent.gain !== gain);
    [sent.share, sent.gain] = [share, gain];
    if (changed) paintLamps();
    return changed;
  };
  let own: { of: LiveLightColours | null; share: number; gain: number } = { of: null, share: 0, gain: 1 };
  /** A strip nobody sent colours for keeps the mode's, and one that cannot be lit stays dark. */
  const showOwn = (next: typeof own) => {
    own = next;
    let changed = false;
    for (const id of config.usbStrips.map((strip) => usbStripObjectId(strip.stripId))) {
      const row = live.row(id);
      const share = own.of?.has(id) && !dark.has(id) ? own.share : 0;
      changed ||= row.lmOwn.value !== share || (share > 0 && row.lmGain.value !== own.gain);
      row.lmOwn.value = share;
      row.lmGain.value = own.gain;
    }
    if (changed) screen?.live();
    return changed;
  };

  // What each held strip was built as, and the wall of a door in the hand, out of sight but in the scene, which frees it.
  const aside = new Group();
  aside.visible = false;
  scene.add(aside);
  /** Lifted, a door leaves no gap: its wall is whole there, and the leaf goes along shut on the face of the walls. */
  const liftDoor = (id: string): LiftedPiece | null => {
    const door = doors.get(id);
    const stood = liftables.get(id);
    if (!door || !stood) return null;
    const { mesh: wall, shaped } = walls[door.edge]!;
    const hide = spanHider(stood.spans);
    hide(true);
    const gapped = new Mesh(wall.geometry, wallMaterial);
    aside.add(gapped);
    wall.geometry = shaped(build.gaps.get(door.edge)?.filter(({ from, to }) => door.along < from || door.along > to));
    const parts = door.shut();
    const kinds = new Set(parts.map((part) => part.finish ?? "matte"));
    const leaf = [...kinds].flatMap((kind) => mergeParts(parts.filter((part) => (part.finish ?? "matte") === kind), materials.get(kind) ?? wallMaterial) ?? []);
    const lifted = liftPiece(scene, { spans: [], extras: leaf, pivot: stood.pivot, turn: stood.turn });
    return {
      ...lifted,
      restore() {
        lifted.restore();
        for (const mesh of leaf) {
          mesh.removeFromParent();
          mesh.geometry.dispose();
        }
        wall.geometry.dispose();
        wall.geometry = gapped.geometry;
        gapped.removeFromParent();
        hide(false);
      },
    };
  };
  /** What is drawn anew on each wall, by edge index, and which of the wall's things it stands for. */
  const rehung = new Map<number, { group: Group; ids: Set<string> }>();
  const rehang: RoomScene["rehang"] = (next, changed) => {
    const high = standingIn(next);
    const ids = new Set([...changed, ...[...rehung.values()].flatMap((wall) => [...wall.ids]), ...(high === builtStanding ? [] : doors.keys())]);
    const plan = planStructures(next, edges, paintOf, high, options.accents, ids);
    const there = new Map([...plan.hangings].flatMap(([edge, list]) => list.map((item) => [item.pick.id, { edge, ...item }] as const)));
    const edgeOf = (id: string) => [...build.hangings].find(([, list]) => list.some(({ pick }) => pick.id === id))?.[0];
    if ([...ids].some((id) => edgeOf(id) === undefined || there.get(id)?.edge !== edgeOf(id))) return false;
    standing = high;
    for (const { mesh } of beams) mesh.position.y = high - builtStanding;
    for (const edge of new Set([...there.values()].map((item) => item.edge))) {
      const wall = walls[edge]!;
      const mine = [...there.values()].filter((item) => item.edge === edge);
      const at = rehung.get(edge) ?? { group: new Group(), ids: new Set<string>() };
      if (!rehung.has(edge)) {
        rehung.set(edge, at);
        scene.add(at.group);
        at.group.visible = !wall.lowered;
        wall.strips.push(at.group);
      }
      const fresh = mine.filter(({ pick }) => !at.ids.has(pick.id));
      if (fresh.length > 0) {
        // Put back whole before they are taken out of it, or the wall coming up again would bring them with it.
        wall.items?.(false);
        for (const { pick } of fresh) {
          at.ids.add(pick.id);
          spanHider(liftables.get(pick.id)!.spans)(true);
        }
        const rest = [wallItemsId(edge), wallLooksId(edge), ...build.hangings.get(edge)!.map(({ pick }) => pick.id).filter((id) => !at.ids.has(id))];
        wall.items = spanHider([...rest.flatMap((id) => liftables.get(id)?.spans ?? []), ...looksOnWall(edge)]);
        wall.items(wall.lowered);
      }
      freeObjects(at.group, [...materials.values()]);
      const parts = mine.flatMap((item) => item.parts);
      for (const kind of new Set(parts.map(kindOf))) {
        const mesh = mergeParts(parts.filter((part) => kindOf(part) === kind), materialOf(kind));
        if (mesh) at.group.add(mesh);
      }
      for (const { pick } of mine) Object.assign(pickables.find((p) => p.id === pick.id)!, { stored: undefined }, pick, { hidden: wall.lowered });
      if (!plan.gaps.has(edge)) continue;
      wall.mesh.geometry.dispose();
      wall.mesh.geometry = wall.shaped(plan.gaps.get(edge));
    }
    mark.refresh();
    for (const other of groupMarks.values()) other.refresh();
    return true;
  };
  const held = new Map<string, { strip: UsbStripPlacement; group: Group; tapes: LedTape[]; was: Pickable | null; lit: MeshBasicMaterial }>();
  const measureHeld = () => {
    heldRound = woundColumns([...held.values()].map(({ strip }) => strip), config);
  };
  const letGo = (id: string) => {
    const own = held.get(id);
    if (!own) return;
    const { group, was, lit } = own;
    held.delete(id);
    measureHeld();
    group.removeFromParent();
    freeObjects(group, stripMaterials);
    if (!was) {
      stripMaterials.splice(stripMaterials.indexOf(lit), 1);
      lit.dispose();
    }
    const at = pickables.findIndex((p) => p.id === id);
    if (was) Object.assign(pickables[at]!, { legs: undefined, outline: undefined }, was);
    else if (at >= 0) pickables.splice(at, 1);
    const drawn = drawnStrips.get(id)?.drawn;
    if (drawn) scene.add(...drawn.objects);
  };

  /** Brings the strip behind the screen out through it while it is marked, alone or with others. */
  const showsThrough = () => {
    const seen = pickables.some((p) => p.through && (p.id === marked || groupMarks.has(p.id)));
    const rim = screen?.rim;
    if (!rim || seen === rim.through.visible) return false;
    rim.through.visible = seen;
    rim.showThrough(1);
    return true;
  };

  return {
    scene,
    pickables,
    select(objectId) {
      marked = objectId;
      const changed = mark.select(objectId);
      return showsThrough() || changed;
    },
    selectGroup(objectIds) {
      let changed = false;
      for (const [id, other] of groupMarks) {
        if (objectIds.includes(id)) continue;
        groupMarks.delete(id);
        other.group.removeFromParent();
        freeObjects(other.group);
        changed = true;
      }
      for (const id of objectIds) {
        if (groupMarks.has(id)) continue;
        const other = buildSelectionMark(pickables, GROUP_MARK);
        other.select(id);
        scene.add(other.group);
        groupMarks.set(id, other);
        changed = true;
      }
      return showsThrough() || changed;
    },
    showThrough(share) {
      if (!screen?.rim?.through.visible) return false;
      screen.rim.showThrough(share);
      return true;
    },
    markZones: zoneBoxes.mark,
    holdZone: zoneBoxes.hold,
    holdLight(objectId, at, facing) {
      const item = at && pickables.find((p) => p.id === objectId && p.kind === "light");
      // A facing stays stored when the model changes to one that shines all round.
      const turned = item?.aims && facing !== undefined ? (facing * Math.PI) / 180 : undefined;
      const by = item && turned !== undefined ? turned - item.angle : 0;
      const index = config.hueChannels.findIndex((c) => hueChannelObjectId(c.channelIndex) === objectId);
      throws?.turn(index, item?.stored ?? { x: 0, y: 0, z: 0 }, by);
      const angle = turned ?? item?.angle ?? 0;
      const glow = item && fixtures.get(objectId)?.(at, angle).glow;
      if (!glow) {
        if (!heldLight.visible) return false;
        heldLight.visible = false;
        return true;
      }
      const [hx, hy, hz] = glowHalf(glow);
      heldLight.scale.set(hx * 2, hy * 2, hz * 2);
      heldLight.position.set(glow.at.x, Math.max(glow.at.y, 0.025), glow.at.z);
      heldLight.rotation.y = 0 - angle;
      heldLight.visible = true;
      return true;
    },
    holdStrip(objectId, strip) {
      const remark = () => {
        mark.refresh();
        groupMarks.get(objectId)?.refresh();
      };
      if (strip === null) {
        letGo(objectId);
        remark();
        return;
      }
      const own = drawnStrips.get(objectId);
      let at = held.get(objectId);
      if (!at) {
        if (own) aside.add(...own.drawn.objects);
        // One too short to be drawn before has no colour of its own yet.
        const lit = own?.drawn.lit ?? stripPaint();
        if (!own) {
          stripOf.set(lit, objectId);
          paintStrip(lit, stripMaterials.length);
          stripMaterials.push(lit);
        }
        at = { strip, group: new Group(), tapes: [], was: own ? { ...own.pickable } : null, lit };
        held.set(objectId, at);
        scene.add(at.group);
      }
      freeObjects(at.group, stripMaterials);
      const drawn = drawStrip(strip, config, models, at.lit, options.lambert, tapeOf(strip)?.spare);
      at.strip = strip;
      at.tapes = drawn?.tapes ?? [];
      measureHeld();
      if (!drawn) return;
      at.group.add(...drawn.objects);
      const box = { legs: undefined, outline: undefined, ...drawn.pick, hidden: false };
      const pickable = pickables.find((p) => p.id === objectId);
      if (pickable) Object.assign(pickable, box);
      else pickables.push({ id: objectId, kind: "light", ...box, line: true, rises: true });
      remark();
    },
    rehang,
    setThrows(editing) {
      if (options.calm) return;
      if (!throws) {
        throws = buildBeams(hues, { w: W, d: D, h: H });
        if (throws) scene.add(throws.group);
      }
      painted[3] = editing;
      throws?.paint(...painted);
    },
    faceCamera(q, camera) {
      for (const each of [mark, ...groupMarks.values()]) each.orient(q);
      zoneBoxes.orient(q, camera);
    },
    paint,
    repaintFrom(before) {
      const step = recolour(before.paint(), paint());
      bringIn = step;
      return (
        step &&
        ((share) => {
          if (bringIn) step(share);
          if (share === 1) bringIn = null;
        })
      );
    },
    lift(objectId: string, withRiders = true, group: readonly string[] = []) {
      bringIn?.(1);
      bringIn = null;
      if (doors.has(objectId)) return liftDoor(objectId);
      const riders = new Map(group.flatMap((id) => (id !== objectId && liftables.has(id) ? [[id, liftables.get(id)!] as const] : [])));
      const { x, z } = pickables.find((p) => p.id === objectId)?.centre ?? { x: 0, z: 0 };
      // A lamp has nothing to lift, and still takes its group along.
      const piece = liftables.get(objectId) ?? (riders.size > 0 ? { spans: [], extras: [], pivot: { x, z } } : null);
      if (!piece || (piece.spans.length === 0 && piece.extras.length === 0 && riders.size === 0)) return null;
      const taken = new Set([objectId, ...group]);
      const devices = () => lampsOn(config, taken, models).map(({ channelIndex }) => hueChannelObjectId(channelIndex));
      for (const id of withRiders ? [...ridersOf(config, taken, models), ...devices()] : []) {
        const rider = liftables.get(id);
        if (rider) riders.set(id, rider);
      }
      return liftPiece(scene, piece, riders, (id, radians) => (id === TV_ANCHOR_OBJECT_ID ? this.screenTurns(objectId, radians) : radians));
    },
    screenTurns(objectId, radians) {
      const desk = config.furniture.find((f) => furnitureObjectId(f.id) === objectId);
      const { tvAnchor } = config;
      if (!desk || !tvAnchor) return radians;
      return ((facesAfter(tvAnchor, (radians * 180) / Math.PI, desk) - resolveScreenRotation(tvAnchor)) * Math.PI) / 180;
    },
    shiftMark(dx, dz, objectId, as) {
      if (objectId === undefined || objectId === marked) mark.shift(dx, dz, as);
      else groupMarks.get(objectId)?.shift(dx, dz, as);
    },
    setMood,
    setLive(colours, share, gain) {
      let changed = false;
      for (const [id, sent] of colours ?? []) {
        const leds = asSeen(sent);
        if (!live.write(id, leds)) continue;
        changed = true;
        if (id === behind) screen?.live(leds);
      }
      changed = showSent(colours, share, gain) || changed;
      if (own.share !== share || own.gain !== gain || own.of !== colours) changed = showOwn({ of: colours, share, gain }) || changed;
      return changed;
    },
    setUnlit(ids) {
      dark = ids;
      showOwn(own);
      if (mood) setMood(...mood);
    },
    target: new Vector3(0, H * 0.3, 0),
    radius: Math.hypot(W, D, H) / 2,
    settling: () => settling,
    get standing() {
      return standing;
    },
    standFrom(height) {
      for (const { mesh } of [...walls, ...columns]) if (mesh.scale.y === standing) mesh.scale.y = height;
    },
    cutWalls(direction: Vector3, dtMs = Number.POSITIVE_INFINITY) {
      let changed = false;
      settling = false;
      const ease = (from: number, to: number) => {
        const next = from + (to - from) * (1 - Math.exp(-dtMs / CUT_EASE_MS));
        const height = Math.abs(to - next) < 0.004 ? to : next;
        if (height !== to) settling = true;
        return height;
      };
      const cut = walls.map((wall) => {
        const { mesh, outward, items } = wall;
        // Its outer side faces the camera, or it stands on the camera's side of the room's middle:
        // a U's or T's inner wall faces away from the camera yet still hid the room behind it.
        const nearSide = mesh.position.x * direction.x + mesh.position.z * direction.z > 0.15;
        const isCut = outward.dot(direction) > 0.05 || (nearSide && outward.dot(direction) < -0.05);
        const height = ease(mesh.scale.y, isCut ? WALL_CUT_HEIGHT : standing);
        if (mesh.scale.y !== height) {
          mesh.scale.y = height;
          changed = true;
        }
        // What is on its face goes as it starts down and comes back once it stands again: drawn on a
        // moving wall, it floated over the wall's top.
        // One that only grows to a new height keeps what hangs on it.
        const lowered = isCut || (wall.lowered && height < standing);
        if (wall.lowered !== lowered) {
          wall.lowered = lowered;
          items?.(lowered);
          for (const pick of wall.picks) pick.hidden = lowered;
          for (const strip of wall.strips) strip.visible = !lowered;
          changed = true;
        }
        return lowered;
      });
      if (changed) for (const each of [mark, ...groupMarks.values()]) each.followHidden();
      const flat = Math.hypot(direction.x, direction.z) || 1;
      for (const { mesh: column, id, reach } of columns) {
        const toward = (column.position.x * direction.x + column.position.z * direction.z) / flat;
        const aside = Math.abs(column.position.x * direction.z - column.position.z * direction.x) / flat;
        const round = woundTo(id);
        const height = ease(column.scale.y, round === 0 && toward > 0.15 && aside <= reach ? WALL_CUT_HEIGHT : Math.max(standing, round));
        if (column.scale.y !== height) {
          column.scale.y = height;
          changed = true;
        }
      }
      for (const beam of beams) {
        const shown = beam.restsOn.length === 0 || !beam.restsOn.every((i) => cut[i]);
        if (beam.mesh.visible !== shown) {
          beam.mesh.visible = shown;
          changed = true;
        }
      }
      if (glow?.setCutWalls(cut)) changed = true;
      return changed;
    },
    setPixelsPerMetre(ppm: number) {
      for (const each of [mark, ...groupMarks.values()]) each.setPixelsPerMetre(ppm);
      zoneBoxes.setPixelsPerMetre(ppm);
      for (const tape of tapes) tape.setPixelsPerMetre(ppm);
      for (const { tapes: own } of held.values()) for (const tape of own) tape.setPixelsPerMetre(ppm);
      screen?.rim?.setPixelsPerMetre(ppm);
    },
  };
}

/** Frees every geometry, material, texture, instance buffer and shadow map the scene holds; the
 *  renderer is the caller's. */
export function disposeScene(scene: Scene): void {
  freeObjects(scene);
  // Read by shaders alone, so no material names them.
  for (const texture of (scene.userData.textures ?? []) as Texture[]) texture.dispose();
}

/** The same for one part of a scene, all but the materials in `kept`, which the rest of it still draws with. */
function freeObjects(root: Object3D, kept: readonly Material[] = []): void {
  const seen = new Set<object>(kept);
  root.traverse((object) => {
    if (object instanceof InstancedMesh || object instanceof Light) object.dispose();
    const mesh = object as Mesh;
    if (mesh.geometry && !seen.has(mesh.geometry)) {
      seen.add(mesh.geometry);
      mesh.geometry.dispose();
    }
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials) {
      if (seen.has(material)) continue;
      seen.add(material);
      const map = (material as MeshBasicMaterial).map;
      if (map && !seen.has(map)) {
        seen.add(map);
        map.dispose();
      }
      material.dispose();
    }
  });
  root.clear();
}
