// The 3D room. Draws only on a change, and hands back everything — context included — on unmount. The rules it follows are
// in docs/architecture/ui-and-shell.md, "Per-window bundles".
import { carriedTo } from "@/features/room-map/model/carryLanding";
import { facesCarriedTo } from "@/features/room-map/model/screenTurned";
import { carryGroup, groupStep } from "@/features/room-map/model/groupMove";
import { hueToMetres, metresToHue, moveHueChannelToWorld, planMetresToHue } from "@/features/room-map/model/hueChannelPosition";
import { everySegment } from "@/features/room-map/model/hueLamps";
import { lightHeightMetres, pieceUnder, seatMovedLight, SITTING_METRES } from "@/features/room-map/model/lightSeat";
import type { ZoneMarks } from "@/features/room-map/model/zoneMarks";
import { furnitureObjectId, hueChannelObjectId, parseObjectId, usbStripObjectId } from "@/features/room-map/model/objectId";
import { anchorWallItem, type WallAnchor, wallFacing } from "@/features/room-map/model/roomStructures";
import { type Aside, NOTHING_ASIDE } from "@/features/room-map/model/makeWay";
import { gripOn, picturesUpTo, wallItemOf, type WallGrip, wallSpot } from "@/features/room-map/model/wallItems";
import { bottomKeptCenterZ } from "@/features/room-map/model/zoneCube";
import { IS_MAC } from "@/features/room-map/ui/keyCaps";
import { wheelGesture } from "@/features/room-map/model/wheelGesture";
import { sideToGrid, wallHeld } from "@/features/room-map/model/pieceGeometry";
import { CLICK_SLOP_PX, computeSnap, getObjectRects, type ObjectRect, SNAP_ENGAGE_PX, SNAP_RELEASE_PX, type SnapGuide, type SnapHold, snapReach } from "@/features/room-map/model/snapGeometry";
import { rectToZone, resizeZoneRect, type ZoneHandle, type ZoneRect, zoneRect } from "@/features/room-map/model/zoneRect";
import { type MutableRefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  BoxGeometry,
  Color,
  DoubleSide,
  Group,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  type MeshStandardMaterial,
  MOUSE,
  OrthographicCamera,
  PCFShadowMap,
  Plane,
  PlaneGeometry,
  type Ray,
  Raycaster,
  Scene,
  Spherical,
  SRGBColorSpace,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

import { type FurniturePlacement, type HueChannelPlacement, type HueZone, type RoomMapConfig, resolveHueFacing, resolveScreenRotation, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { SavedStrip } from "@/features/strips/model/placementStrip";

import { LAMP_COLOURS } from "../model/lampColours";
import type { LampFamily } from "../model/lampFamily";
import { DUSK_AT, MOOD_LEVELS as LEVELS, type RoomMood } from "../model/roomMood";
import { stepLivePaceDown } from "../state/livePace";
import { needsAccents } from "../model/accentNeed";
import { needsDevices, needsLooks } from "../model/lampLooks";
import { CARRIED_KINDS, draggedFrom, pressStartsCarry } from "../model/carryIntent";
import { lightPickHalf, type Pickable, type PickKind, pickObject, rayBoxDistance } from "../model/picking";
import { baseOf, classifyFurniture, type FurnitureModel, isStood } from "../model/furnitureModel";
import { hueChannelScenePoint, roomToScene, tvMountHeight, zoneSceneBox } from "../model/roomSpace";
import { planMorph } from "../model/templateMorph";
import { GRIP_CURSOR, gripAt, insideRect, moveZoneRect, type PlanPoint, sameRect, sceneToPlan, zoneAtFloor, zoneGrips } from "../model/zoneGesture";
import { usePreference } from "@/features/persistence/preferences";
import { isWindowVisible } from "@/features/shell/windowVisibility";
import { formatNumber } from "@/shared/lib/formatNumber";
import { clamp } from "@/shared/lib/math";
import { prefersReducedMotion } from "@/shared/lib/motion";
import { nextTurn, SLICE_MS } from "@/shared/lib/nextTurn";
import { pressedLetter } from "@/shared/lib/pressedLetter";
import { watchHand } from "@/shared/lib/watchHand";

import { createLiveFade } from "./liveFade";
import { buildRoomScene, disposeScene, type LiveLightColours, type RoomScene, roomSteps } from "./roomScene";
import type * as Accents from "./scene/accents";
import type * as Devices from "./scene/devices";
import type * as Looks from "./scene/lookRoom";
import { type Bloom, createBloom, setRoomCurve } from "./scene/bloom";
import { compileScene } from "./scene/compile";
import { EDIT_KIT } from "./scene/editKit";
import { finishMaterial } from "./scene/finishes";
import type { FloorLaying } from "./scene/floorLaying";
import type { FloorPlans } from "./scene/floorPlans";
import { furnitureParts } from "./scene/furniture";
import { firstSurfaceHit } from "./scene/surfaceHit";
import type { LiftedPiece } from "./scene/lift";
import type { SnapGuides3D } from "./scene/snapGuides";
import { PALETTE } from "./scene/palette";
import { block, mergeParts } from "./scene/parts";
import { type Morph, startMorph } from "./scene/morph";
import { type Plumb, PLUMB_FROM, plumbGuide } from "./scene/plumb";
import { floorBand, floorLift } from "./scene/selection";
import { createFrameWatch } from "./frameWatch";
import styles from "./RoomView3D.module.css";
import { createSlidPieces } from "./slidPieces";
import { type AboveFrame, type AboveGrab, type AboveGround, type Aimed, cameraOver, type FloorPlan, type FloorPlanPlace, planCorner, wholeRoomScale } from "./aboveView";
import { type StandingSpot, standingSpot } from "./standingSpot";
import type { ShapedStrip, StripShaping } from "./stripShaping";
import type { AsidePictures } from "./asidePictures";
import type { WoundCarry, WoundGroup } from "./woundCarry";
import type { EditTools, editTools } from "./editTools";

/** How the room is drawn. Lean is for a computer that cannot turn the full one: no glow, no fallen
 *  shadows, plain shading, no smoothed edges, fewer pixels on a dense screen, and a little more light
 *  for the haze the glow lent the room. Measured in docs/architecture/room-map.md. */
const FULL = { bloom: true, shadows: true, lambert: false, sharpest: 2, exposure: 1 };
const LEAN: typeof FULL = { bloom: false, shadows: false, lambert: true, sharpest: 1.5, exposure: 1.15 };
/** From straight above: to place things by, not to look at. A second view over the full one, since a view cannot
 *  change how it draws without standing still for a second or two; the lean one draws both. */
const CALM: typeof FULL = { ...LEAN, sharpest: 2, exposure: 0.95 };
/** Flat daylight, with nothing that shines. */
const CALM_MOOD = { level: 0, ambient: 0, strip: 0, daylight: 1 };
// Decided once, by how long frames took while something moved, and kept while the app runs: judged
// again on the lighter drawing, the two would swap back and forth.
let lean = false;

const ON_A_WALL: ReadonlySet<string> = new Set<PickKind>(["window", "door", "picture"]);
/** What a height stick stands beside. */
const STICKS: ReadonlySet<PickKind> = new Set<PickKind>(["light", "tv", "picture"]);

/** The models few rooms have, once a room has asked for them; null where they could not be fetched. */
let accents: typeof Accents | null | undefined;
/** The lamps drawn apart, by the same rule. */
let looks: typeof Looks | null | undefined;
let devices: typeof Devices | null | undefined;
/** One reading of a chunk for all who ask for it. */
const once = <M,>(read: () => Promise<M>, keep: (module: M | null) => void) => {
  let fetching: Promise<void> | null = null;
  return {
    fetch: () =>
      (fetching ??= read().then(keep, (error: unknown) => {
        keep(null);
        console.warn("[LumaSync] room 3D: some models could not be read, the room is drawn without them", error);
      })),
    forget: () => {
      fetching = null;
    },
  };
};
const accentChunk = once(() => import("./scene/accents"), (module) => (accents = module));
const lookChunk = once(() => import("./scene/lookRoom"), (module) => (looks = module));
const deviceChunk = once(() => import("./scene/devices"), (module) => (devices = module));

/** How long a lost context may take to come back, as it does after a sleep, before the view gives up. */
const LOST_WAIT_MS = 1500;

/** A run of edits builds the room once it rests this long: a build is ~90 ms in a furnished room,
 *  and the inspector's X dragged stepped it a few times a frame. */
const SETTLE_MS = 250;
/** A build this soon after the last waits for the run to rest instead. */
const REBUILD_GAP_MS = 200;

/** A library card held over the room: its piece where it would land, `model` null for a screen. */
export interface DropGhost {
  piece: FurniturePlacement;
  model: FurnitureModel | null;
  valid: boolean;
}

/** Where a library card can be let go. */
export interface CardTarget {
  /** The floor under a client point, in the scene frame. */
  floorAt(clientX: number, clientY: number): { x: number; z: number } | null;
  preview(ghost: DropGhost | null): void;
  /** Lets the held card down where it was dropped, then takes it away. */
  settle(): void;
}

export interface RoomDropTarget extends CardTarget {
  /** A zone's whole cube held at `zone` without building the room, for the dock's dragged fields; null puts it back. */
  holdZone(zoneId: string, zone: HueZone | null): void;
  /** The same for a light, shown where `channel` would stand; null hides it. */
  holdLight(channelIndex: number, channel: HueChannelPlacement | null): void;
  /** The same for any light, `rise` metres from where it stands. */
  raiseLight(objectId: string, rise: number | null): void;
  /** A piece at the size and turn its handles have it, without building the room; null puts it back. */
  holdPiece(objectId: string, to: HeldShape | null): void;
  /** A floor plan carried or pulled by a corner; null where the map has it. */
  holdPlan(planId: string, at: FloorPlanPlace | null): void;
  /** The next room, of another size, is drawn from above with all of it where it stands on screen now: `by` is how
   *  far everything in it moved on the plan. */
  stay(by: PlanPoint): void;
  /** Gives up a room asked for that is not on show yet, and says whether there was one. */
  giveUp(): boolean;
  /** What a press at a client point would be on, if anything. */
  pieceAt(clientX: number, clientY: number): string | null;
  /** How far round the room the camera stands (radians from the plan's foot), for keys meant as seen. */
  azimuth(): number;
}

/** A piece held by its handles, in the scene: its middle, how far it is turned, and its sides over the ones it was built with. */
export interface HeldShape {
  x: number;
  z: number;
  turn: number;
  scaleX: number;
  scaleZ: number;
  /** Turned, not sized: what stands on it goes round with it. */
  rides?: boolean;
}

/** What the room is drawn by beside its map. */
interface DrawnBy {
  lampFamilies: ReadonlyMap<number, LampFamily>;
  strips: readonly SavedStrip[];
}

const sameDrawn = (a: DrawnBy, b: DrawnBy) => a.lampFamilies === b.lampFamilies && a.strips === b.strips;

/** Everything selected when it is more than one, each with whether it moves with the rest. */
export type GroupMembers = ReadonlyMap<string, boolean>;

interface RoomView extends RoomDropTarget {
  /** `morph`: the room becomes this one piece by piece, as a template does, instead of at once. `previewing`: it
   *  stands in the room's place for now, seen whole, and the room is looked at as before once it is back. */
  show(config: RoomMapConfig, by: DrawnBy, morph?: boolean, previewing?: boolean): void;
  select(objectId: string | null): void;
  group(members: GroupMembers | null): void;
  zones(marks: ZoneMarks | null): void;
  /** The floor plans under the room from above; `faded` while one of them is in the hand. */
  plans(plans: readonly FloorPlan[], faded: boolean): void;
  /** Brings out the squares a strip is shaped by; null puts them away. */
  shape(strip: ShapedStrip | null): void;
  /** Called once the room that answers a landing has been handed over: one that changed nothing puts
   *  the piece or zone back. */
  landed(): void;
  /** Pixels at the foot, the head and the sides something floats over; the room is fitted between them. `fitsNext`: a
   *  `show` that comes or goes with a template follows and fits the room by them: fitted here as well, the room that
   *  stands was framed for the cards of a template it never became. */
  setInsets(bottom: number, top: number, left?: number, right?: number, fitsNext?: boolean): void;
  /** Rings this one as well, as one of a group is: what the pointer is on in a list beside the room. */
  hint(objectId: string | null): void;
  /** The camera's own controls, beside the drag and the wheel. */
  camera(command: CameraCommand): void;
  setMood(mood: RoomMood): void;
  /** The strips that cannot be lit, by object id: drawn dark whatever runs. */
  setUnlit(ids: ReadonlySet<string>): void;
  /** The strips' own colours by object id, for as long as they come; null once none follow. */
  setLive(colours: LiveLightColours | null): void;
  /** Turns straight up over the room, or back to where it looked from, and says when it is there. `calm`: it draws
   *  the calm room itself, where no second view does. */
  turn(above: boolean, calm: boolean, there?: () => void): void;
  /** Whether it can draw: its programs are compiled and it has its context. One that cannot is closed rather than parked. */
  ready(): boolean;
  /** Takes the canvas off the page and stops drawing, keeping the context and the scene. */
  park(): void;
  adopt(host: HTMLElement): void;
  close(): void;
}

export type Project = (at: { x: number; y: number; z: number }) => { x: number; y: number };

/** A press on the view's corner controls, or an arrow key that turns the room; `seq` makes the same press twice two commands. */
export interface CameraCommand {
  kind: "in" | "out" | "reset" | "left" | "right" | "up" | "down";
  /** An arrow with ⇧, which moves the view from above further. */
  far?: boolean;
  seq: number;
}

const ZOOM_STEP = 1.25;
/**
 * Where the camera was, kept for the session: going to another page and back reopens the room as
 * it was left instead of from the default corner. For the same room size only.
 */
let sessionCamera: { position: Vector3; target: Vector3; zoom: number; room: string } | null = null;
/** The same for the view from above, its zoom as a share of the one that shows the whole room. */
let sessionAbove: { target: Vector3; share: number; room: string } | null = null;
const roomKey = (config: RoomMapConfig) => `${config.dimensions.widthMeters}x${config.dimensions.depthMeters}`;
/** As it is written: one lamp stands for all its zones, and where each is does not show in it. */
const spelled = (config: RoomMapConfig): RoomMapConfig => ({ ...config, hueChannels: everySegment(config) });
const sameRoom = (a: RoomMapConfig, b: RoomMapConfig) => {
  const keys = Object.keys({ ...a, ...b }) as (keyof RoomMapConfig)[];
  // The floor plans are laid under the room by themselves (`plans`), so moving one builds nothing.
  // Read from the file again, as each time the page is opened, it is the same room in new objects.
  const [as, bs] = [spelled(a), spelled(b)];
  return keys.every((key) => key === "imageLayers" || a[key] === b[key] || JSON.stringify(as[key]) === JSON.stringify(bs[key]));
};
export interface Snapping {
  on: boolean;
  /** Seen from straight above with the grid out, how far apart its lines are; 0 for none to land on. */
  grid: number;
  symmetric: string;
  seat: (metres: number) => string;
  /** How high a strip's point is while it is raised, and by how much the tape misses its run, or less than 0 is over. */
  strip: (height: number | null, missing: number | null) => string;
}
const NO_SNAPPING: Snapping = { on: false, grid: 0, symmetric: "", seat: () => "", strip: () => "" };
/** The frame of a piece being carried: the app's amber. */
const CARRY_COLOUR = 0xffb020;
const carryFrame = (hx: number, hy: number, hz: number) => new EdgesGeometry(new BoxGeometry(hx * 2, Math.max(hy * 2, 0.05), hz * 2));
const REFUSED_COLOUR = 0xff5a4f;
// A held card floats this far off the floor, so it reads as not yet put down.
const DROP_FLOAT_M = 0.12;
// Warm on a held card, red on a refused one, so neither reads as a placed piece.
const DROP_TINT = 0x2a1a00;
const REFUSED_TINT = 0x3a0a08;
const DROP_TINT_INTENSITY = 0.6;
const LAND_MS = 200;
/** A camera move from the corner buttons or a double-click: short and settling, as the app's
 *  motion is (`--lm-dur-slow`, an ease-out); a jump read as the view breaking. */
const CAMERA_MOVE_MS = 320;
const MOOD_MS = 900;
/** A new paint comes in as the picker's ring lands (`--lm-dur-slow`). */
const PAINT_MS = 320;
/** What paints a thing and changes nothing else of it. */
const PAINTS = new Set(["tone", "borderColor", "deskLegTone", "curtainTone", "surfaces", "laidOut"]);
const unpainted = (config: RoomMapConfig) => JSON.stringify(spelled(config), (key, value: unknown) => (PAINTS.has(key) ? undefined : value));
/** A picture of the strips' own colours is looked at after the first, and is slow when that look comes later than the second, or
 *  when it is not done by the third: a strong GPU half asleep takes 20 ms for a large window. */
const LIVE_LOOK_MS = 20;
const LIVE_HELD_MS = 25;
const LIVE_DONE_MS = 40;
/** A selected strip coming through the screen. */
const THROUGH_MS = 120;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const DOLLY_MS = 760;
const TURN_UP_MS = 300;
/** `--lm-dur-slow`, in which the calm room comes in over the full one. */
const FADE_MS = 320;
/** An arrow's step across the view from above. */
const PAN_PX = 32;
const PAN_FAR_PX = 160;
const easeOutExpo = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));
const DOLLY_ZOOM = 1.55;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** The DOM's own map leaves the two of WebGL out. */
type CanvasEvents = HTMLElementEventMap & Record<"webglcontextlost" | "webglcontextrestored", Event>;

/** What a piece moved out from under the dock is left clear of it by: the keys' hint sits there. */
const CLEAR_PX = 48;

const POLAR = 0.8;
/** A turn let go keeps this much less of itself each sixtieth of a second; three's own default. */
const DAMPING = 0.05;
/** A frame after a rest is not a long one. */
const MAX_DAMPED_MS = 200;
const TURN = Math.PI / 12;
/** How far beside straight ahead a faced strip is seen from at most, how high from, and what is left round it. */
const FACED_ASIDE = 0.45;
const FACED_POLAR = 1.05;
const FACED_ROOM_M = 0.6;
/** A zone's grip is a 10 px mark taken anywhere within a 32 px target. */
const GRIP_HIT_PX = 16;

/** The renderer, camera and controls live as long as the view; a room-map change swaps only the
 *  scene. `from`: over the room already, and drawing the calm one. Throws when no WebGL context can be had. */
function openRoomView(firstHost: HTMLElement, handlers: Handlers, from: { above: boolean; calm: boolean } = { above: false, calm: false }): RoomView {
  let host = firstHost;
  const { bloom: glows, shadows, lambert, sharpest, exposure } = lean ? LEAN : from.calm ? CALM : FULL;
  let { above, calm } = from;
  let turning = false;
  // Measured: MSAA added ~50 MB to the page process at 2×, where the pixel density already
  // smooths the edges, so it is on only for a 1× screen.
  const pixelRatio = Math.min(window.devicePixelRatio, sharpest);
  // Transparent, so the view's night backdrop (a CSS gradient) shows behind the room.
  const antialias = !lean && pixelRatio < 2;
  const renderer = new WebGLRenderer({ antialias, alpha: true });
  let bloom: Bloom | null = null;
  let closed = false;
  let room: RoomScene | null = null;
  // Disposed after the next draw: freed first, their programs were released and the new scene compiled
  // them again on the main thread, about 30 ms on every edit.
  const replaced: RoomScene["scene"][] = [];
  const disposeReplaced = () => {
    for (const scene of replaced) disposeScene(scene);
    replaced.length = 0;
  };
  let frame = 0;
  let observer: ResizeObserver | null = null;
  let controls: OrbitControls | null = null;
  let selected: string | null = null;
  let group: GroupMembers | null = null;
  let zoneMarks: ZoneMarks | null = null;
  let pixelsPerMetre = 0;
  let made: EditTools | null = null;
  /** What Edit brought. The other face has none, and keeps those of the Edit before it. */
  const edit = () => (made ??= handlers.tools()?.(EDIT_KIT) ?? null);
  let bottomInset = 0;
  let topInset = 0;
  /** Where the left one is going, and how far it is. */
  let leftInset = 0;
  let leftNow = 0;
  let stopLeft = () => {};
  let rightInset = 0;
  let hinted: string | null = null;
  const listening = new AbortController();
  const closeHooks: (() => void)[] = [];

  const close = () => {
    if (closed) return;
    closed = true;
    closeHooks.forEach((hook) => hook());
    listening.abort();
    observer?.disconnect();
    if (frame !== 0) cancelAnimationFrame(frame);
    controls?.dispose();
    disposeReplaced();
    if (room) disposeScene(room.scene);
    bloom?.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    // Measured: without this WebKit kept ~120 MB in its GPU process after the view closed,
    // until something else collected the canvas.
    renderer.domElement.width = 1;
    renderer.domElement.height = 1;
    renderer.domElement.remove();
  };

  try {
    renderer.setPixelRatio(pixelRatio);
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = SRGBColorSpace;
    setRoomCurve(renderer);
    renderer.shadowMap.enabled = shadows;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    if (glows) bloom = createBloom(renderer, antialias);
    host.appendChild(renderer.domElement);

    const canvas = renderer.domElement;
    const on = <K extends keyof CanvasEvents>(type: K, run: (event: CanvasEvents[K]) => void, options?: AddEventListenerOptions) =>
      canvas.addEventListener(type, run as EventListener, { signal: listening.signal, ...options });
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    const orbit = new OrbitControls(camera, renderer.domElement);
    controls = orbit;
    // A right drag (two fingers on a trackpad with the button) moves what the room turns about, and
    // the wheel zooms toward the pointer: the view is no longer pinned to the room's middle.
    orbit.enablePan = true;
    orbit.screenSpacePanning = true;
    orbit.zoomToCursor = true;
    orbit.enableDamping = !prefersReducedMotion();
    /** The zoom that shows the whole room from above. */
    let wholeRoom = 1;
    /** Over the room it is locked: neither tilts nor turns, so the arrows and the TV wall stay where they are. */
    const holdOrbit = () => {
      const locked = above && !turning;
      orbit.enableRotate = !above;
      orbit.minPolarAngle = above || turning ? 0 : 0.6;
      orbit.maxPolarAngle = locked ? 0 : 1.2;
      orbit.minAzimuthAngle = locked ? 0 : Number.NEGATIVE_INFINITY;
      orbit.maxAzimuthAngle = locked ? 0 : Number.POSITIVE_INFINITY;
      orbit.minZoom = 0.6 * (above ? wholeRoom : 1);
      orbit.maxZoom = 8 * (above ? wholeRoom : 1);
      orbit.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: above ? MOUSE.PAN : MOUSE.DOLLY, RIGHT: MOUSE.PAN };
    };
    holdOrbit();

    const cornerAt = (current: RoomScene, azimuth: number) => {
      const distance = current.radius * 4;
      return new Vector3(
        current.target.x + distance * Math.sin(POLAR) * Math.sin(azimuth),
        current.target.y + distance * Math.cos(POLAR),
        current.target.z + distance * Math.sin(POLAR) * Math.cos(azimuth),
      );
    };
    interface Pose {
      position: Vector3;
      target: Vector3;
      zoom: number;
    }
    const over = (target: Vector3, share: number): Pose => ({ target, position: cameraOver(target, (room?.radius ?? 5) * 4), zoom: share * wholeRoom });
    const overWholeRoom = (current: RoomScene) => over(current.target.clone(), 1);
    /** All of it, as it is first opened. */
    const whole = (current: RoomScene): Pose => (above ? overWholeRoom(current) : { position: cornerAt(current, Math.PI / 4), target: current.target.clone(), zoom: 1 });
    /** Where it was looked at from above last, or all of it. */
    const overAsLeft = (current: RoomScene, key: string) => (sessionAbove?.room === key ? over(sessionAbove.target.clone(), sessionAbove.share) : overWholeRoom(current));
    const take = (pose: Pose) => {
      camera.position.copy(pose.position);
      orbit.target.copy(pose.target);
      camera.zoom = pose.zoom;
      camera.lookAt(orbit.target);
      camera.updateProjectionMatrix();
    };
    const placeCamera = (current: RoomScene, azimuth: number) => {
      camera.position.copy(cornerAt(current, azimuth));
      camera.lookAt(current.target);
    };
    const direction = new Vector3();
    let lastCut = 0;
    // Without `now` (a room just built) the walls take their heights at once.
    const cut = (current: RoomScene, now?: number) => {
      // From above no wall stands in the way, and every one of them is something to place by.
      if (above) direction.set(0, 0, 0);
      else direction.subVectors(camera.position, current.target).setY(0).normalize();
      // Idle frames between two moves count as one frame, so a wall starting to move eases from where it stood.
      const dt = now === undefined || prefersReducedMotion() ? Number.POSITIVE_INFINITY : lastCut === 0 ? 1000 / 60 : Math.min(now - lastCut, 1000 / 30);
      if (current.cutWalls(direction, dt) && shadows) renderer.shadowMap.needsUpdate = true;
      lastCut = current.settling() && now !== undefined ? now : 0;
    };

    let ready = false;
    /** The picture on the canvas stays while a new room's programs are made: linked by its first frame, they held the
     *  whole page for up to a second. */
    let compiling = 0;
    let shown = false;
    let lost = false;
    const watch = lean || calm ? null : createFrameWatch();
    const liveWatch = createFrameWatch();
    /** The next frame is one of the strips' own colours. */
    let isLive = false;
    let slow = false;
    /** The dock's fields hold a light or a zone in this scene, which another view would know nothing of. */
    let lent = false;
    let drewAt = 0;
    // At rest, with nothing in the hand and the camera not lent to a light it has to come back from.
    const lighten = () => {
      if (slow && !closed && !away && !above && !turning && frame === 0 && !press && !handling && !carry && !zoneDrag && !shapingHeld() && !lent && !home) handlers.slow();
    };
    // The frame after a drawn one, drawn or not, says how long that one took on the screen, which the
    // time spent here does not: without a GPU the drawing is done elsewhere.
    const timeFrame = (at: number) =>
      requestAnimationFrame((now) => {
        if (closed || away) return;
        if (watch?.frame(now - at)) slow = true;
        if (frame !== 0 || drewAt === now) return;
        watch?.rest();
        lighten();
      });
    // Drawn a few times a second, a room leaves the screen's own frames on time however long it takes, and one
    // without a GPU had four processors at it. So what counts is when the picture begun at `from` is done.
    const timeLive = (from: number) => {
      const gl = renderer.getContext() as WebGL2RenderingContext | undefined;
      const done = gl?.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!gl || !done) return;
      gl.flush();
      const judge = (late: boolean) => {
        gl.deleteSync(done);
        if (closed || away || lost || !liveWatch.frame(late ? Number.POSITIVE_INFINITY : 0)) return;
        if (lean) stepLivePaceDown();
        else {
          slow = true;
          lighten();
        }
      };
      const isDone = () => gl.getSyncParameter(done, gl.SYNC_STATUS) === gl.SIGNALED;
      const at = (ms: number, look: () => void) => setTimeout(look, ms - (performance.now() - from));
      at(LIVE_LOOK_MS, () => {
        // Software holds this thread while it draws, and the look comes late.
        if (performance.now() - from > LIVE_HELD_MS) judge(true);
        else if (isDone()) judge(false);
        else at(LIVE_DONE_MS, () => judge(!isDone()));
      });
    };
    const render = ({ scene }: RoomScene) => (bloom && !calm ? bloom.render(scene, camera) : renderer.render(scene, camera));
    const draw = (now: number) => {
      frame = 0;
      if (!room || lost || compiling > 0) return;
      const began = performance.now();
      // By the time gone, since three damps by the frame: at ten a second a turn let go drifted on for ten seconds.
      orbit.dampingFactor = 1 - (1 - DAMPING) ** Math.max(1, Math.min(now - drewAt, MAX_DAMPED_MS) / (1000 / 60));
      drewAt = now;
      // Damping moves the camera a little on every update; keep drawing only while it does.
      const moving = orbit.update();
      cut(room, performance.now());
      const laying = floorLaying?.step(now);
      pixelsPerMetre = host.clientHeight / ((camera.top - camera.bottom) / camera.zoom);
      room.setPixelsPerMetre(pixelsPerMetre);
      room.faceCamera(camera.quaternion, camera);
      shapes?.frame(pixelsPerMetre);
      if (carry?.guides) {
        carry.guides.setPixelsPerMetre(pixelsPerMetre);
        carry.guides.orient(camera.quaternion);
      }
      render(room);
      shapes?.drawOver(renderer, !(above && calm));
      disposeReplaced();
      handlers.spot()?.(spotOf(selected));
      handlers.project()?.(project);
      const arrived = above && calm && !turning;
      if (arrived) sessionAbove = { target: orbit.target.clone(), share: camera.zoom / wholeRoom, room: shownRoom };
      handlers.frame()?.(arrived ? frameNow() : null);
      if (!shown) {
        shown = true;
        host.setAttribute("data-ready", "");
        handlers.drawn();
      }
      if (moving || room.settling() || laying) request();
      if (watch) timeFrame(now);
      if (isLive) timeLive(began);
      isLive = false;
    };
    const projected = new Vector3();
    const project: Project = ({ x, y, z }) => {
      projected.set(x, y, z).project(camera);
      return { x: ((projected.x + 1) / 2) * host.clientWidth, y: ((1 - projected.y) / 2) * host.clientHeight };
    };
    /** Where a light, a picture or a screen stands on screen; null for anything else, and for one in the hand. */
    const spotOf = (objectId: string | null) => {
      if (carry || turning || !room || !builtConfig) return null;
      const stage = { width: host.clientWidth, height: host.clientHeight };
      const tall = builtConfig.dimensions.heightMeters;
      if (objectId === null) {
        const zone = !zoneDrag ? builtConfig.zones.find((z) => z.id === zoneMarks?.held) : undefined;
        if (!zone) return null;
        const { centre, size } = zoneSceneBox(zone, builtConfig.dimensions);
        return { ...standingSpot({ id: `zone-${zone.id}`, centre, half: [size.x / 2, size.y / 2, size.z / 2], angle: 0 }, camera, stage, tall), above };
      }
      const item = room.pickables.find((p) => p.id === objectId && (STICKS.has(p.kind) || p.raised));
      return item ? { ...standingSpot(item, camera, stage, tall, slid.of(objectId)), above } : null;
    };
    const frameNow = (): AboveFrame | null => {
      const drawn = drawnConfig ?? shownConfig;
      if (!drawn) return null;
      const dims = drawn.dimensions;
      const held = carry?.moved ? carry : null;
      const round = handled?.to.rides ? handled : null;
      // The strip behind the screen is part of it here, and a mark of its own from above.
      const goes = round ? [...round.lifted.riders, ...(room?.pickables ?? []).flatMap(({ id, around }) => (around === round.id ? [id] : []))] : [];
      return {
        pxPerMetre: pixelsPerMetre,
        ...planCorner(camera, dims, { width: host.clientWidth, height: host.clientHeight }),
        height: host.clientHeight,
        drawn,
        // The piece in its handles is drawn by them; what goes round with it only here.
        held: round && goes.length > 0
          ? {
              ids: goes,
              dx: round.to.x - round.lifted.pivot.x,
              dy: round.to.z - round.lifted.pivot.z,
              turn: (round.to.turn * 180) / Math.PI,
              pivot: sceneToPlan(round.lifted.pivot.x, round.lifted.pivot.z, dims),
              screenTurn: ((room?.screenTurns(handled!.id, round.to.turn) ?? round.to.turn) * 180) / Math.PI,
            }
          : held && {
              ids: held.from ? [...goers()] : [held.id, ...(held.lifted?.riders ?? [])],
              dx: held.ghost.position.x - held.origin.x,
              dy: held.ghost.position.z - held.origin.z,
              turn: held.turn,
              pivot: sceneToPlan(held.origin.x, held.origin.z, dims),
              screenTurn: held.kind === "furniture" ? ((room?.screenTurns(held.id, (held.turn * Math.PI) / 180) ?? 0) * 180) / Math.PI : held.turn,
              pictures: held.onWall?.shown,
            },
        strip: shapes?.now() ?? null,
        squares: (shapes?.squares() ?? []).map(({ at, hollow, picked, near }) => ({ ...sceneToPlan(at.x, at.z, dims), hollow, picked, near })),
      };
    };
    let away = false;
    const lend = (holds: boolean, changed: boolean) => {
      lent = holds;
      if (changed) request();
      lighten();
    };
    const request = () => {
      if (ready && compiling === 0 && frame === 0 && !closed && !away) frame = requestAnimationFrame(draw);
    };
    /** Hands `step` how far through `ms` it is, 0 to 1, each frame until it is through or stopped by what this returns. */
    const play = (ms: number, step: (t: number) => void) => {
      const start = performance.now();
      const next = () => {
        if (closed) return;
        const t = Math.min((performance.now() - start) / ms, 1);
        if (t < 1) id = requestAnimationFrame(next);
        step(t);
      };
      let id = requestAnimationFrame(next);
      return () => cancelAnimationFrame(id);
    };
    /** `request` for a change that moves a shadow too. */
    const redraw = () => {
      renderer.shadowMap.needsUpdate = shadows;
      request();
    };
    let shownRoom = "";
    const views = new Map<string, Pose>();
    /** A template stands in the room's place. */
    let previewing = false;
    /** The room it does so for, and where that was looked at from. */
    let ownView: { of: RoomMapConfig; above: boolean; pose: Pose } | null = null;
    const moodNow = { colour: new Color(LAMP_COLOURS[0]), level: 1, ambient: 1, strip: 1, daylight: DUSK_AT };
    let stopMood = () => {};
    let moodTarget: RoomMood | null = null;
    let paletteNow: readonly number[] | undefined;
    let unlitNow: ReadonlySet<string> = NONE_UNLIT;
    const live = createLiveFade({
      play: (ms, step) => play(ms, step),
      jumps: () => !ready || prefersReducedMotion(),
      draw(colours, share, gain) {
        const changed = room?.setLive(colours, share, gain) ?? false;
        if (changed) {
          isLive = true;
          request();
        }
        return changed;
      },
    });
    closeHooks.push(live.stop);
    const paintMood = () => (calm ? room?.setMood(null, CALM_MOOD) : room?.setMood(moodNow.colour.getHex(), moodNow, paletteNow));
    // How far the throws are at Edit's strength; eased across a face switch as the mood is.
    let editing = handlers.carries() ? 1 : 0;
    let stopThrowEase = () => {};
    let stopThrough = () => {};
    const easeThrows = () => {
      stopThrowEase();
      const from = editing;
      const to = handlers.carries() ? 1 : 0;
      const set = (value: number) => {
        editing = value;
        room?.setThrows(value);
        request();
      };
      if (from === to || !ready || prefersReducedMotion()) {
        set(to);
        return;
      }
      stopThrowEase = play(MOOD_MS, (t) => set(from + (to - from) * easeInOut(t)));
    };
    orbit.addEventListener("change", () => {
      request();
      if (shownRoom && !above && !turning) {
        sessionCamera = { position: camera.position.clone(), target: orbit.target.clone(), zoom: camera.zoom, room: shownRoom };
      }
    });
    // A lost context (the GPU reset, the machine slept) leaves the canvas empty until the browser
    // hands it back, if it does. three uploads the scene again on the next draw, but a view that draws
    // only on a change has to be asked for one.
    let lostTimer: ReturnType<typeof setTimeout> | undefined;
    closeHooks.push(() => clearTimeout(lostTimer));
    on(
      "webglcontextlost",
      () => {
        lost = true;
        shown = false;
        host.removeAttribute("data-ready");
        handlers.lost();
        lostTimer = setTimeout(() => handlers.fail(new Error("WebGL context lost")), LOST_WAIT_MS);
      },
    );
    on(
      "webglcontextrestored",
      () => {
        clearTimeout(lostTimer);
        lost = false;
        redraw();
      },
    );

    // One move at a time, from wherever the camera is now: a second press during a move carries on
    // from there instead of jumping to the end of the first.
    let stopMove = () => {};
    /** Where the camera is on its way to, and there at once. */
    let goal: (Pose & { reach: () => void }) | null = null;
    let steering = false;
    const moveCamera = (to: { zoom: number; target?: Vector3; position?: Vector3 }, ms = CAMERA_MOVE_MS, ease = easeOut, there = () => {}) => {
      stopMove();
      const zoom0 = camera.zoom;
      const target0 = orbit.target.clone();
      // Round the target, not straight across: a move cut short part-way left the camera nearer the room, and
      // a held arrow, each repeat cutting the last short, brought it in until the near plane cut the room open.
      const turn0 = new Spherical().setFromVector3(camera.position.clone().sub(target0));
      const turn1 = to.position && new Spherical().setFromVector3(to.position.clone().sub(to.target ?? target0));
      const round = turn1 ? Math.atan2(Math.sin(turn1.theta - turn0.theta), Math.cos(turn1.theta - turn0.theta)) : 0;
      const turn = new Spherical();
      const apply = (k: number) => {
        camera.zoom = zoom0 + (to.zoom - zoom0) * k;
        if (to.target) orbit.target.lerpVectors(target0, to.target, k);
        if (turn1) {
          turn.set(turn0.radius + (turn1.radius - turn0.radius) * k, turn0.phi + (turn1.phi - turn0.phi) * k, turn0.theta + round * k);
          camera.position.setFromSpherical(turn).add(orbit.target);
        }
        camera.updateProjectionMatrix();
        steering = true;
        orbit.update();
        steering = false;
        request();
      };
      if (prefersReducedMotion()) {
        apply(1);
        there();
        return;
      }
      const stop = play(ms, (t) => {
        apply(ease(t));
        if (t < 1) return;
        goal = null;
        there();
      });
      stopMove = () => {
        goal = null;
        stop();
      };
      const reach = () => {
        stopMove();
        apply(1);
        there();
      };
      goal = { zoom: to.zoom, target: (to.target ?? target0).clone(), position: (to.position ?? camera.position).clone(), reach };
    };

    // Only a real turn or zoom forgets the way back: `start` also comes with a plain click.
    let home: { zoom: number; target: Vector3; position: Vector3 } | null = null;
    /** Where the camera looks from, or is on its way back to. */
    const seen = (): Pose => home ?? goal ?? { position: camera.position.clone(), target: orbit.target.clone(), zoom: camera.zoom };
    /** From above a zoom is kept as a share of the one that shows the whole room, which the insets change. */
    const remember = (of: RoomMapConfig) => {
      const at = seen();
      const pose = above ? { ...at, zoom: at.zoom / wholeRoom } : at;
      ownView = { of, above, pose };
      views.set((above ? "above:" : "") + shownRoom, pose);
    };
    /** Where the room is looked at from as a template comes or goes with `config`; null where that is not its doing. */
    const previewPose = (current: RoomScene, config: RoomMapConfig, same: boolean): Pose | null => {
      if (previewing) return whole(current);
      const was = ownView;
      ownView = null;
      // The template picked is the room now: it is seen as it was tried.
      if (!was || was.above !== above || (config !== was.of && (same || !sameRoom(config, was.of)))) return null;
      return above ? { ...was.pose, zoom: was.pose.zoom * wholeRoom } : was.pose;
    };
    let handling = false;
    orbit.addEventListener("start", () => {
      handling = true;
      // A hand on the view takes it from a travel under way, which would undo the turn every frame.
      stopMove();
    });
    orbit.addEventListener("change", () => {
      if (handling && !steering) home = null;
    });
    orbit.addEventListener("end", () => {
      handling = false;
      // Letting go of a turn already at rest draws nothing, so no frame would ask again.
      if (slow) requestAnimationFrame(lighten);
    });
    /** Slides the view up by as much as `objectId` stands under the dock, and no further than its head. */
    const clearOfDock = (objectId: string) => {
      const item = room?.pickables.find((p) => p.id === objectId);
      if (!item || !builtConfig || bottomInset === 0) return;
      const height = host.clientHeight;
      const { top, bottom } = standingSpot(item, camera, { width: host.clientWidth, height }, builtConfig.dimensions.heightMeters);
      const foot = height - bottomInset;
      const lift = Math.min(bottom - foot + CLEAR_PX, top - topInset);
      if (bottom <= foot || lift <= 0 || pixelsPerMetre === 0) return;
      if (!home) home = { zoom: camera.zoom, target: orbit.target.clone(), position: camera.position.clone() };
      const by = new Vector3(0, 1, 0).applyQuaternion(camera.quaternion).multiplyScalar(-lift / pixelsPerMetre);
      moveCamera({ zoom: camera.zoom, target: orbit.target.clone().add(by), position: camera.position.clone().add(by) });
    };
    const focusOn = (objectId: string | null, previous: string | null) => {
      if (!room || objectId === previous || turning || carry) return;
      // Added to a group, a light is one of several: the camera stays on them all.
      if (group && objectId !== null) return;
      // A strip to be shaped is a piece to be carried: come close to, the door its run goes round was off the picture.
      // From above everything is in the picture already: picked, nothing moves but what the dock hides.
      const item = objectId && !above ? room.pickables.find((p) => p.id === objectId && STICKS.has(p.kind) && !(p.line && handlers.carries())) : undefined;
      if (!item) {
        // A piece picked to be carried leaves the camera where it is, unless the dock hides it; only a
        // cleared pick goes back.
        if (objectId !== null) {
          clearOfDock(objectId);
          return;
        }
        if (home) moveCamera(home, DOLLY_MS, easeOutExpo);
        home = null;
        return;
      }
      if (!home) home = { zoom: camera.zoom, target: orbit.target.clone(), position: camera.position.clone() };
      // On the light itself: stopping short of it, toward the room's middle, centred the view on neither.
      const target = new Vector3(item.centre.x, item.centre.y, item.centre.z);
      const position = camera.position.clone().add(target.clone().sub(orbit.target));
      let zoom = Math.min(Math.max(home.zoom * DOLLY_ZOOM, camera.zoom), orbit.maxZoom);
      const faces = handlers.faces(item.id);
      if (faces !== null) {
        // Round to before it, a little to the side it was seen from, and no closer than all of it fits.
        const seen = new Spherical().setFromVector3(position.clone().sub(target));
        const aside = Math.atan2(Math.sin(seen.theta - faces), Math.cos(seen.theta - faces));
        seen.theta = faces + clamp(aside, -FACED_ASIDE, FACED_ASIDE);
        seen.phi = Math.max(seen.phi, FACED_POLAR);
        position.setFromSpherical(seen).add(target);
        const [wide, high] = [host.clientWidth - leftInset, host.clientHeight - bottomInset - topInset];
        const fits = Math.min(wide / (2 * Math.hypot(item.half[0], item.half[2]) + FACED_ROOM_M), high / (2 * item.half[1] + FACED_ROOM_M));
        if (host.clientHeight > 0) zoom = clamp((fits * (camera.top - camera.bottom)) / host.clientHeight, orbit.minZoom, zoom);
      }
      moveCamera({ zoom, target, position }, DOLLY_MS, easeOutExpo);
    };

    const raycaster = new Raycaster();
    const pointer = new Vector2();
    let press: { x: number; y: number; id: number } | null = null;
    let asidePress: { x: number; y: number } | null = null;
    const floor = new Plane(new Vector3(0, 1, 0), 0);
    const onFloor = new Vector3();
    const upright = new Plane(new Vector3(0, 0, 1), 0);
    const onUpright = new Vector3();
    const rayAt = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      // Only a draw brings it up to date otherwise, and a view takes the pointer before its first.
      camera.updateMatrixWorld();
      raycaster.setFromCamera(pointer, camera);
      return raycaster.ray;
    };
    // Only the selected object is carried, at its own height; a press on anything else turns the room.
    let carry: {
      id: string;
      kind: string;
      dx: number;
      dz: number;
      /** From the box's middle to where the piece is stored. */
      storedDx: number;
      storedDz: number;
      /** Where the ghost would have stood at the press, to tell how far it was taken. */
      origin: { x: number; z: number };
      ghost: LineSegments;
      /** A high light's line to the floor, riding in the ghost. */
      plumb: Plumb | null;
      lifted: LiftedPiece | null;
      /** Set for a strip on a pole. */
      wound: WoundCarry | null;
      /** Those of its group, itself among them, which are not lifted with the rest. */
      poles: WoundGroup | null;
      /** Lifted on the first move or turn, whether or not it could be. */
      tried: boolean;
      moved: boolean;
      turn: number;
      /** How far the hand turned the screen, which a wall it hangs on may have otherwise. */
      asked: number;
      angle: number;
      rises: boolean;
      /** A device among the lights, which is turned in the hand as a piece is. */
      turns: boolean;
      fromY: number;
      halfY: number;
      rise: number;
      /** The pointer's height over the piece's centre when ⇧ went down; null while it slides. */
      grip: number | null;
      /** What is on a wall: where along it and how far off it the hand has it, and how far over its middle;
       *  how far its box's middle is to the right of its own, for curtains cut short on one side; and the pictures it
       *  goes over, with where they would hang. */
      onWall: { by: WallGrip; at: WallAnchor; over: number; aside: number; pictures: AsidePictures; shown: Aside } | null;
      foot: { w: number; d: number };
      guides: SnapGuides3D | null;
      hold: SnapHold;
      /** A Hue light's stored height, and how far the piece under it will lift or lower it on landing. */
      storedY: number | null;
      seat: number;
      snapped: { guides: SnapGuide[]; mirror: boolean };
      /** Carried with its group, from where: it takes the rest along, keeps its height and is not turned. */
      from: { x: number; z: number } | null;
    } | null = null;
    /** From above: a mark there, or the piece under it. The lights are their marks, since one over a table had
     *  every press on the table. */
    const aimAbove = (ray: Ray): Aimed | null => {
      const at = groundAt(ray);
      const aimed = at && handlers.aim()?.(at, pixelsPerMetre);
      if (!room || (aimed && !aimed.under)) return aimed ?? null;
      const piece = pickObject(ray, room.pickables.filter((p) => p.kind === "furniture" || p.kind === "tv"));
      return piece === null ? (aimed ?? null) : { id: piece };
    };
    const draggedAt = (ray: Ray) => draggedFrom(aimAbove(ray), selected);
    const pickAt = (ray: Ray): string | null => (above ? (aimAbove(ray)?.id ?? null) : room ? pickObject(ray, room.pickables, lightPickHalf(pixelsPerMetre)) : null);
    /** What a press there would carry: the picked one, even behind something nearer; or any of its group that shows.
     *  From above, where no press turns the room, whatever may move. */
    const carriedAt = (ray: Ray): Pickable | undefined => {
      if (!room || !handlers.carries()) return undefined;
      if (above) {
        const hit = draggedAt(ray);
        const item = room.pickables.find((p) => p.id === hit && CARRIED_KINDS.has(p.kind));
        if (item && group?.has(item.id)) return group.get(item.id) && item.kind !== "picture" ? item : undefined;
        return item && handlers.movable(item.id) ? item : undefined;
      }
      const half = lightPickHalf(pixelsPerMetre);
      const mine = room.pickables.find((p) => p.id === selected);
      if (mine && (group ? group.get(mine.id) && mine.kind !== "picture" : !handlers.locked()) && pickObject(ray, [mine], half) === mine.id && pressStartsCarry(mine, selected)) return mine;
      const hit = group && pickObject(ray, room.pickables, half);
      return hit && group?.get(hit) ? room.pickables.find((p) => p.id === hit && p.kind !== "picture") : undefined;
    };
    /** What of the group is taken along: a picture leaves its wall for none of them, and goes along it as they land. */
    const taken = () => [...(group ?? [])].flatMap(([id, moves]) => (moves && room?.pickables.find((p) => p.id === id)?.kind !== "picture" ? [id] : []));
    /** All of it that goes, with what rides on any of it. */
    const goers = () => new Set([...(group ?? [])].flatMap(([id, moves]) => (moves ? [id] : [])).concat(carry?.lifted?.riders ?? []));
    const shiftGroup = (dx: number, dz: number, poles: WoundGroup | null) => {
      for (const id of taken()) if (!poles?.ids.has(id)) room?.shiftMark(dx, dz, id);
    };
    let zoneDrag: {
      id: string;
      handle: ZoneHandle | null;
      /** Where it was picked up; `start` and `from` move on when ⇧ lets the floor slide take over again. */
      origin: { rect: ZoneRect; centerZ: number };
      start: ZoneRect;
      from: PlanPoint;
      rect: ZoneRect;
      centerZ: number;
      /** The pointer's height over the cube's centre when ⇧ went down; null while it slides. */
      grip: number | null;
      moved: boolean;
    } | null = null;
    // From above: a wall, the box, a new zone or the floor plan, which the room map answers for itself.
    let grab: { held: AboveGrab; moved: boolean } | null = null;
    /** True once one was held and moved. */
    const dropGrab = (commit: boolean) => {
      const g = grab;
      if (!g) return false;
      grab = null;
      orbit.enabled = true;
      canvas.style.cursor = "";
      if (g.moved || !commit) g.held.drop(commit);
      return g.moved;
    };
    // Puts back what a landing left where it was let go; null once a changed room is shown instead.
    let undoLanding: (() => void) | null = null;
    const ground = new Plane(new Vector3(0, 1, 0), 0);
    const onGround = new Vector3();
    const gripPoint = new Vector3();
    const groundAt = (ray: Ray) =>
      builtConfig && ray.intersectPlane(ground, onGround) ? sceneToPlan(onGround.x, onGround.z, builtConfig.dimensions) : null;
    // What a press here would do to the held zone: pull a grip, carry it, or nothing — a piece over its floor keeps the press.
    const zoneUnder = (clientX: number, clientY: number) => {
      const id = zoneMarks?.held;
      const zone = id && builtConfig ? builtConfig.zones.find((z) => z.id === id) : undefined;
      if (!room || !zone || !builtConfig) return null;
      const { widthMeters, depthMeters } = builtConfig.dimensions;
      const rect = zoneRect(zone, widthMeters, depthMeters);
      const ray = rayAt(clientX, clientY);
      const from = groundAt(ray);
      if (!from) return null;
      const box = canvas.getBoundingClientRect();
      const onScreen = zoneGrips(rect).map(({ handle, at }) => {
        gripPoint.set(at.x - widthMeters / 2, 0, at.y - depthMeters / 2).project(camera);
        return { handle, x: box.left + ((gripPoint.x + 1) / 2) * box.width, y: box.top + ((1 - gripPoint.y) / 2) * box.height };
      });
      const handle = gripAt(onScreen, { x: clientX, y: clientY }, GRIP_HIT_PX);
      if (handle) return { id: zone.id, handle, rect, from, centerZ: zone.centerZ };
      if (!insideRect(rect, from) || pickAt(ray) !== null) return null;
      return { id: zone.id, handle: null, rect, from, centerZ: zone.centerZ };
    };
    const dropZone = (commit: boolean) => {
      const z = zoneDrag;
      if (!z) return false;
      zoneDrag = null;
      orbit.enabled = true;
      canvas.style.cursor = "";
      const changed = commit && z.moved && (!sameRect(z.rect, z.origin.rect) || Math.abs(z.centerZ - z.origin.centerZ) > 1e-6);
      // Landed, its whole box stays where it was let go until the room is rebuilt with it there.
      const landed = changed && handlers.changeZone(z.id, z.rect, z.handle !== null, z.centerZ);
      const putBack = () => {
        if (room?.holdZone(z.id, null)) request();
      };
      if (landed) undoLanding = putBack;
      else putBack();
      return z.moved;
    };
    // Off a column a wound strip is on its own pole, over one it is as thick as that: what it is framed by, meets
    // the walls with and is raised in goes with it.
    const frameWound = (c: NonNullable<typeof carry>) => {
      const box = c.wound?.box(c.ghost.position.x, c.ghost.position.z);
      if (!box) return;
      const [hx, hy, hz] = box.half;
      if (c.fromY === box.y && c.halfY === hy && c.foot.w === hx * 2 && c.foot.d === hz * 2) return;
      [c.fromY, c.halfY, c.foot] = [box.y, hy, { w: hx * 2, d: hz * 2 }];
      c.ghost.geometry.dispose();
      c.ghost.geometry = carryFrame(hx, hy, hz);
      c.ghost.rotation.y = 0;
      c.rise = heldUp(c, box.y + c.rise) - box.y;
      standAt(c);
    };
    const follow = (c: NonNullable<typeof carry>) => {
      if (c.wound) {
        frameWound(c);
        if (!c.from) c.lifted = c.wound.follow(c.lifted, c.ghost.position.x, c.ghost.position.z, c.rise);
        c.ghost.visible = !c.wound.onColumn(c.ghost.position.x, c.ghost.position.z);
      }
      if (c.from) {
        const [dx, dz] = [c.ghost.position.x - c.from.x, c.ghost.position.z - c.from.z];
        shiftGroup(dx, dz, c.poles);
        if (c.poles && builtConfig) c.poles.follow(carryGroup(builtConfig, goers(), null, dx, dz).usbStrips);
        c.lifted?.moveTo(c.lifted.pivot.x + dx, c.lifted.pivot.z + dz);
        renderer.shadowMap.needsUpdate = shadows;
        return;
      }
      if (!c.lifted) return;
      c.lifted.moveTo(c.ghost.position.x, c.ghost.position.z);
      c.lifted.turnTo((c.turn * Math.PI) / 180);
      if (c.rises || c.kind === "furniture") c.lifted.reshape(1, 1, 0, c.rise + c.seat);
      renderer.shadowMap.needsUpdate = shadows;
    };
    // While a piece of furniture or the screen is carried, the wheel or R turns it in 15° steps (⇧R in 90°);
    // the lights keep the axes they have.
    const turnCarry = (by: number, free: boolean) => {
      if (!carry || (carry.kind !== "furniture" && carry.kind !== "tv" && !carry.turns) || carry.from) return;
      if (!carry.tried) lift(carry);
      carry.asked = (((carry.asked + by) % 360) + 360) % 360;
      carry.turn = carry.asked;
      carry.moved = true;
      carry.ghost.visible = true;
      carry.ghost.rotation.y = -(carry.angle + (carry.turn * Math.PI) / 180);
      // A turned piece covers another box: what it was caught on no longer lines up.
      placeCarry(carry, free);
      follow(carry);
      request();
    };
    /** Moves the view from above by so many pixels, `ms` for a step of a key. */
    const slideView = (right: number, down: number, ms = 0) => {
      if (pixelsPerMetre === 0) return;
      const by = new Vector3(right / pixelsPerMetre, 0, down / pixelsPerMetre);
      const to = { zoom: camera.zoom, target: orbit.target.clone().add(by), position: camera.position.clone().add(by) };
      home = null;
      if (ms > 0) {
        moveCamera(to, ms);
        return;
      }
      stopMove();
      take(to);
      orbit.update();
      request();
    };
    on(
      "wheel",
      (event) => {
        if (!carry) {
          // Two fingers move the view from above, where in 3D they bring the room closer.
          if (!above || wheelGesture(event) !== "pan") return;
          event.preventDefault();
          event.stopImmediatePropagation();
          slideView(event.deltaX, event.deltaY);
          return;
        }
        event.preventDefault();
        turnCarry(event.deltaY > 0 ? 15 : -15, event.altKey);
      },
      { passive: false, capture: true },
    );
    // Ahead of the editor's own keys, whose R turned the stored piece too and so rebuilt the room under the carry.
    window.addEventListener(
      "keydown",
      (event) => {
        const turns = carry && pressedLetter(event) === "r";
        if (!turns && (event.key !== "Escape" || (!carry && !zoneDrag && !grab && !shapingHeld()))) return;
        event.preventDefault();
        event.stopPropagation();
        if (turns) {
          turnCarry(event.shiftKey ? 90 : 15, event.altKey);
          return;
        }
        // Put down where it was picked up: nothing is written.
        if (press && canvas.hasPointerCapture(press.id)) canvas.releasePointerCapture(press.id);
        press = null;
        drop(false);
        dropZone(false);
        dropGrab(false);
        dropPoint(false);
      },
      { signal: listening.signal, capture: true },
    );
    on(
      "pointerdown",
      (event) => {
        // A second finger, while the first one holds a square.
        if (shapingHeld()) return;
        // A Mac's Ctrl+click is its right-click, and comes as the left button; its drag moves the view too.
        const aside = event.button === 2 || (IS_MAC && event.button === 0 && event.ctrlKey);
        // Space held, the left button takes hold of the view from above as the right one does.
        const hand = above && event.button === 0 && !aside && handlers.panning();
        orbit.mouseButtons.LEFT = hand ? MOUSE.PAN : MOUSE.ROTATE;
        press = event.button === 0 && !aside && !hand && !turning ? { x: event.clientX, y: event.clientY, id: event.pointerId } : null;
        asidePress = aside ? { x: event.clientX, y: event.clientY } : null;
        handlers.hover(null, 0, 0);
        if (!press || !room) return;
        endMorph();
        settleNow();
        if (!room) return;
        if (handlers.carries() && shaping()?.press({ x: event.clientX, y: event.clientY }, rayAt(event.clientX, event.clientY), event.pointerType === "touch")) {
          orbit.enabled = false;
          stopMove();
          canvas.setPointerCapture(event.pointerId);
          request();
          return;
        }
        const ray = rayAt(event.clientX, event.clientY);
        const ground = above ? groundAt(ray) : null;
        const take = (on?: string | null) => {
          const got = ground && handlers.ground()?.grab(ground, pixelsPerMetre, event.shiftKey, on);
          if (!got) return false;
          grab = { held: got, moved: false };
          orbit.enabled = false;
          stopMove();
          canvas.setPointerCapture(event.pointerId);
          return true;
        };
        if (take()) return;
        const held = zoneUnder(event.clientX, event.clientY);
        if (held) {
          zoneDrag = {
            id: held.id,
            handle: held.handle,
            origin: { rect: held.rect, centerZ: held.centerZ },
            start: held.rect,
            from: held.from,
            rect: held.rect,
            centerZ: held.centerZ,
            grip: null,
            moved: false,
          };
          orbit.enabled = false;
          stopMove();
          canvas.setPointerCapture(event.pointerId);
          return;
        }
        // The selected one is carried when the press lands on it, even behind something nearer:
        // the TV's backlight strip covers the TV and took every press on it.
        const item = carriedAt(ray);
        if (!item) {
          if (above) take(draggedAt(ray));
          return;
        }
        const mark = above ? aimAbove(ray)?.from : undefined;
        const id = item.id;
        // Dragged across the level it stands at, so a pendant follows the pointer, not the floor below it.
        const hung = builtConfig && ON_A_WALL.has(item.kind) ? wallItemOf(builtConfig, id) : null;
        const at = hung && builtConfig && anchorWallItem(hung, builtConfig);
        // What is on a wall, across the level it is gripped at: across its middle's, one gripped lower went along a step
        // in front of its wall.
        const met = at && !above ? rayBoxDistance(ray, item) : null;
        const over = met === null ? 0 : ray.origin.y + ray.direction.y * met - item.centre.y;
        floor.constant = -(item.centre.y + over);
        if (!ray.intersectPlane(floor, onFloor)) return;
        const [hx, hy, hz] = item.half;
        const ghost = new LineSegments(carryFrame(hx, hy, hz), new LineBasicMaterial({ color: CARRY_COLOUR }));
        ghost.position.set(item.centre.x, Math.max(item.centre.y, 0.025), item.centre.z);
        ghost.rotation.y = -item.angle;
        // Over the guides, which draw through the room: the line ran straight into a light's small box.
        ghost.renderOrder = 14;
        ghost.visible = false;
        // From above a press may be on one outside the group: that one goes alone, and the group is let go.
        const together = group?.has(id) === true;
        const rises = item.rises === true && !together;
        const plumb =
          item.kind === "light" && (rises || item.centre.y - hy >= PLUMB_FROM) ? plumbGuide(item.centre.y - hy, CARRY_COLOUR) : null;
        if (plumb) {
          plumb.group.visible = item.centre.y - hy >= PLUMB_FROM;
          plumb.group.position.y = -ghost.position.y;
          ghost.add(plumb.group);
        }
        room.scene.add(ghost);
        const tools = edit();
        const guides = (builtConfig && tools?.buildSnapGuides(builtConfig.dimensions)) ?? null;
        if (guides) room.scene.add(guides.group);
        const [storedDx, storedDz] = [(item.stored?.x ?? item.centre.x) - item.centre.x, (item.stored?.z ?? item.centre.z) - item.centre.z];
        // One of several lights on a spot is taken from where its mark was fanned out to.
        const origin = mark && builtConfig ? { x: mark.x - builtConfig.dimensions.widthMeters / 2 - storedDx, z: mark.y - builtConfig.dimensions.depthMeters / 2 - storedDz } : { x: item.centre.x, z: item.centre.z };
        const strip = item.line && item.outline ? builtConfig?.usbStrips.find((s) => usbStripObjectId(s.stripId) === id) : undefined;
        const piece = builtConfig?.furniture.find((f) => furnitureObjectId(f.id) === id);
        const panel = piece && wallHeld(piece);
        carry = {
          id,
          kind: item.kind,
          dx: origin.x - onFloor.x,
          dz: origin.z - onFloor.z,
          storedDx,
          storedDz,
          origin,
          ghost,
          plumb,
          lifted: null,
          wound: (builtConfig && strip && tools?.carryWound(room, builtConfig, id, strip)) ?? null,
          poles: null,
          tried: false,
          moved: false,
          turn: 0,
          asked: 0,
          angle: item.angle,
          rises,
          turns: item.turns === true,
          fromY: item.centre.y,
          halfY: hy,
          rise: 0,
          grip: null,
          onWall: at && builtConfig && tools ? { pictures: tools.createAsidePictures(room, builtConfig), shown: NOTHING_ASIDE, by: gripOn(at, sceneToPlan(onFloor.x, onFloor.z, builtConfig.dimensions)), at, over, aside: -(storedDx * Math.cos(item.angle) + storedDz * Math.sin(item.angle)) } : null,
          foot: { w: hx * 2, d: panel === piece ? hz * 2 : panel!.height },
          guides,
          hold: {},
          storedY: item.kind === "light" && item.stored ? item.stored.y : null,
          seat: 0,
          snapped: { guides: [], mirror: false },
          from: together ? { x: item.centre.x, z: item.centre.z } : null,
        };
        orbit.enabled = false;
        stopMove();
        canvas.setPointerCapture(event.pointerId);
      },
      // Before OrbitControls' own: a carry it had begun turning for jumped the room once Esc let it go.
      { capture: true },
    );
    on(
      "pointermove",
      (event) => {
        if (shapingHeld()) {
          if (!press || event.pointerId !== press.id) return;
          if (!shapingMoved && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP_PX) return;
          shapingMoved = true;
          // Up and down is a line seen end on from above: there ⇧ changes nothing.
          const up = event.shiftKey && !above;
          shapes?.move(rayAt(event.clientX, event.clientY), up, event.altKey);
          canvas.style.cursor = up ? "ns-resize" : "grabbing";
          request();
          return;
        }
        if (!carry && !press && room) {
          const square = hoverSquare({ x: event.clientX, y: event.clientY });
          if (square) {
            handlers.hover(null, 0, 0);
            // The one in the middle of a leg makes a corner, where the tape beside it carries the strip.
            canvas.style.cursor = square === "leg" ? "copy" : "grab";
            return;
          }
          const ray = rayAt(event.clientX, event.clientY);
          const there = above ? pickAt(ray) : null;
          const lit = above ? [] : room.pickables.filter((p) => p.kind === "light" || p.kind === "tv");
          // A bookcase is a plain board from above, so there everything says what it is.
          handlers.hover(above ? there : pickObject(ray, lit, lightPickHalf(pixelsPerMetre)), event.clientX, event.clientY);
          if (!handlers.carries()) return;
          // The selected piece says it can be picked up; nothing else changes the cursor.
          const ground = above ? groundAt(ray) : null;
          const over = (on?: string | null) => (ground && handlers.ground()?.hover(ground, pixelsPerMetre, on)) || null;
          const first = over();
          const last = first ?? over(above ? draggedAt(ray) : null);
          const zone = !first && zoneMarks?.held ? zoneUnder(event.clientX, event.clientY) : null;
          canvas.style.cursor = first ?? (zone ? (zone.handle ? GRIP_CURSOR[zone.handle] : "grab") : carriedAt(ray) ? "grab" : (last ?? ""));
          return;
        }
        if (grab && press) {
          if (!grab.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP_PX) return;
          const at = groundAt(rayAt(event.clientX, event.clientY));
          if (!at) return;
          grab.moved = true;
          canvas.style.cursor = grab.held.cursor;
          grab.held.move(at, event.altKey);
          return;
        }
        if (zoneDrag && press) {
          if (!zoneDrag.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP_PX) return;
          const ray = rayAt(event.clientX, event.clientY);
          const rising = zoneDrag.handle === null && event.shiftKey && !above;
          if (rising) {
            if (!raiseZone(zoneDrag, ray)) return;
          } else {
            const at = groundAt(ray);
            if (!at || !builtConfig) return;
            if (zoneDrag.grip !== null) {
              zoneDrag.grip = null;
              zoneDrag.start = zoneDrag.rect;
              zoneDrag.from = at;
            }
            const dims = builtConfig.dimensions;
            const [dx, dy] = [at.x - zoneDrag.from.x, at.y - zoneDrag.from.y];
            if (zoneDrag.handle) {
              zoneDrag.rect = resizeZoneRect(zoneDrag.start, zoneDrag.handle, dx, dy, dims.widthMeters, dims.depthMeters, dims.heightMeters);
              const edge = (r: ZoneRect) => rectToZone(r, dims.widthMeters, dims.depthMeters, dims.heightMeters).edge;
              const origin = { centerZ: zoneDrag.origin.centerZ, scaleZ: edge(zoneDrag.origin.rect) / dims.heightMeters };
              zoneDrag.centerZ = bottomKeptCenterZ(origin, edge(zoneDrag.rect), dims);
            } else {
              zoneDrag.rect = moveZoneRect(zoneDrag.start, dx, dy, dims);
            }
          }
          zoneDrag.moved = true;
          canvas.style.cursor = zoneDrag.handle ? GRIP_CURSOR[zoneDrag.handle] : rising ? "ns-resize" : "grabbing";
          if (room?.holdZone(zoneDrag.id, zoneDrag.rect, zoneDrag.centerZ)) request();
          return;
        }
        if (!carry || !press) return;
        if (!carry.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP_PX) return;
        const ray = rayAt(event.clientX, event.clientY);
        if (!carry.moved && above && !carry.from && carry.id !== selected) handlers.pick(carry.id);
        if (carry.rises && event.shiftKey && !above) {
          if (!raise(carry, ray)) return;
          showCarry(carry);
        } else {
          if (!ray.intersectPlane(floor, onFloor)) return;
          if (carry.grip !== null) {
            carry.grip = null;
            carry.dx = carry.ghost.position.x - onFloor.x;
            carry.dz = carry.ghost.position.z - onFloor.z;
            if (carry.onWall && builtConfig) carry.onWall.by = gripOn(carry.onWall.at, sceneToPlan(onFloor.x, onFloor.z, builtConfig.dimensions));
          }
          carry.ghost.position.x = onFloor.x + carry.dx;
          carry.ghost.position.z = onFloor.z + carry.dz;
          // Before it is placed: a group stops by what rides on it too, and meets no guide of theirs.
          if (!carry.tried) lift(carry);
          placeCarry(carry, event.altKey);
        }
        if (!carry.tried) lift(carry);
        carry.moved = true;
        canvas.style.cursor = "grabbing";
        carry.ghost.visible = true;
        follow(carry);
        request();
      },
    );
    /** Where the ray meets the upright plane through `at` that faces the camera, into `onUpright`. */
    const hitUpright = (ray: Ray, at: Vector3) => {
      upright.normal.set(camera.position.x - at.x, 0, camera.position.z - at.z);
      if (upright.normal.lengthSq() < 1e-6) return false;
      upright.normal.normalize();
      upright.constant = -upright.normal.dot(at);
      return ray.intersectPlane(upright, onUpright) !== null;
    };
    const raiseZone = (z: NonNullable<typeof zoneDrag>, ray: Ray) => {
      if (!builtConfig) return false;
      const { widthMeters, depthMeters, heightMeters } = builtConfig.dimensions;
      gripPoint.set((z.rect.x0 + z.rect.x1) / 2 - widthMeters / 2, 0, (z.rect.y0 + z.rect.y1) / 2 - depthMeters / 2);
      if (!hitUpright(ray, gripPoint)) return false;
      if (z.grip === null) z.grip = onUpright.y - hueToMetres(z.centerZ, heightMeters);
      const s = Math.min(1, (z.rect.x1 - z.rect.x0) / heightMeters);
      z.centerZ = clamp(metresToHue(onUpright.y - z.grip, heightMeters), s - 1, 1 - s);
      return true;
    };
    const floorScale = new Vector3();
    /** Screen pixels to metres on the floor where the piece is: the mean of its two foreshortened axes. */
    const metresPerPxAt = (at: Vector3) => {
      const { clientWidth: w, clientHeight: h } = host;
      const across = (dx: number, dz: number) => {
        floorScale.copy(at).project(camera);
        const [x0, y0] = [floorScale.x * w, floorScale.y * h];
        floorScale.set(at.x + dx, at.y, at.z + dz).project(camera);
        return Math.hypot((floorScale.x * w - x0) / 2, (floorScale.y * h - y0) / 2);
      };
      const ppm = (across(1, 0) + across(0, 1)) / 2;
      return ppm > 0 ? 1 / ppm : 0.01;
    };
    const snapCarry = (c: NonNullable<typeof carry>, free: boolean): { guides: SnapGuide[]; mirror: boolean } => {
      const cfg = builtConfig;
      if (!cfg || free || !handlers.snapping().on || c.wound?.onColumn(c.ghost.position.x, c.ghost.position.z)) {
        c.hold = {};
        return { guides: [], mirror: false };
      }
      const { widthMeters: w, depthMeters: d } = cfg.dimensions;
      const px = c.ghost.position.x + c.storedDx + w / 2;
      const py = c.ghost.position.z + c.storedDz + d / 2;
      const turned = c.kind === "furniture" || c.kind === "tv" ? (c.angle * 180) / Math.PI + c.turn : 0;
      const dragged: ObjectRect =
        c.kind === "light" && !c.wound
          ? { id: c.id, x: px, y: py, w: 0, h: 0 }
          : { id: c.id, x: px - c.foot.w / 2, y: py - c.foot.d / 2, w: c.foot.w, h: c.foot.d, ...(turned ? { r: turned } : {}) };
      const mpp = metresPerPxAt(c.ghost.position);
      const own = c.from ? goers() : null;
      const result = computeSnap(dragged, getObjectRects(cfg, c.id).filter(({ id }) => !own?.has(id.split("~")[0]!)), snapReach(SNAP_ENGAGE_PX, mpp), {
        release: snapReach(SNAP_RELEASE_PX, mpp),
        hold: c.hold,
      });
      // The screen's box is its glass, not the footprint the map stores: only its side-to-side holds.
      const sideways = Math.abs(Math.sin((turned * Math.PI) / 180)) > Math.SQRT1_2;
      const holds = { x: c.kind !== "tv" || !sideways, y: c.kind !== "tv" || sideways };
      const guides = result.guides.filter((g) => holds[g.axis]);
      c.hold = c.kind === "tv" ? (sideways ? { y: result.hold.y } : { x: result.hold.x }) : result.hold;
      if (holds.x && result.snapX !== null) c.ghost.position.x += result.snapX - dragged.x;
      if (holds.y && result.snapY !== null) c.ghost.position.z += result.snapY - dragged.y;
      const { grid } = handlers.snapping();
      const reach = snapReach(SNAP_ENGAGE_PX, mpp);
      if (holds.x && result.snapX === null) c.ghost.position.x += sideToGrid(dragged.x - w / 2, dragged.w, grid, reach);
      if (holds.y && result.snapY === null) c.ghost.position.z += sideToGrid(dragged.y - d / 2, dragged.h, grid, reach);
      return { guides, mirror: guides.some((g) => g.kind === "mirror") };
    };
    // What is on a wall stays on one, the nearest to the pointer, where the map would put it.
    const hang = (c: NonNullable<typeof carry>) => {
      const cfg = builtConfig;
      const item = cfg && wallItemOf(cfg, c.id);
      if (!cfg || !item || !c.onWall) return;
      const hand = sceneToPlan(onFloor.x, onFloor.z, cfg.dimensions);
      const on = wallSpot(cfg, item, hand.x, hand.y, c.onWall.by, c.onWall.shown);
      if (!on) return;
      c.onWall.at = on;
      c.onWall.shown = on.aside;
      c.onWall.pictures.show(on.aside);
      // Its box's middle beside its own, turned with it.
      const angle = wallFacing(on);
      const off = on.at + (on.inward * c.foot.d) / 2;
      const { aside } = c.onWall;
      c.storedDx = -aside * Math.cos(angle);
      c.storedDz = -aside * Math.sin(angle);
      c.ghost.position.x = (on.alongX ? on.centre : off) - cfg.dimensions.widthMeters / 2 - c.storedDx;
      c.ghost.position.z = (on.alongX ? off : on.centre) - cfg.dimensions.depthMeters / 2 - c.storedDz;
      c.ghost.rotation.y = -angle;
      c.turn = ((angle - c.angle) * 180) / Math.PI;
    };
    const placeCarry = (c: NonNullable<typeof carry>, free: boolean) => {
      if (ON_A_WALL.has(c.kind)) {
        hang(c);
        return;
      }
      frameWound(c);
      c.snapped = snapCarry(c, free);
      if (c.from && builtConfig) {
        // As far as they can all go, which is where they land: let go past a wall, the whole group jumped back.
        const { x, z } = c.ghost.position;
        const by = groupStep(builtConfig, goers(), null, x - c.from.x, z - c.from.z);
        c.ghost.position.x = c.from.x + by.dx;
        c.ghost.position.z = c.from.z + by.dy;
      } else if (builtConfig) {
        const { widthMeters: w, depthMeters: d } = builtConfig.dimensions;
        const at = { x: c.ghost.position.x + c.storedDx + w / 2, y: c.ghost.position.z + c.storedDz + d / 2 };
        if (c.kind === "tv" && builtConfig.tvAnchor) {
          c.turn = facesCarriedTo(builtConfig, at, c.asked) - resolveScreenRotation(builtConfig.tvAnchor);
          c.ghost.rotation.y = -(c.angle + (c.turn * Math.PI) / 180);
        }
        const to = carriedTo(builtConfig, c.id, at, c.kind === "tv" ? c.asked : c.turn);
        c.ghost.position.x += to.x - at.x;
        c.ghost.position.z += to.y - at.y;
      }
      showCarry(c);
    };
    const showCarry = (c: NonNullable<typeof carry>) => {
      const landing = c.from ? null : seatCarry(c);
      const tag = [c.snapped.mirror ? handlers.snapping().symmetric : null, landing !== null ? handlers.snapping().seat(landing) : null].filter(Boolean).join(" · ");
      c.guides?.show(c.snapped.guides, c.kind === "light" ? c.ghost.position.y : 0.01, tag ? { text: tag, x: c.ghost.position.x, z: c.ghost.position.z } : null);
    };
    // A Hue light lands on what is under it (`seatMovedLight`): the ghost stands at that height before
    // the drop, so letting go never jumps. The height it lands at when it stands on a piece, or null.
    const seatCarry = (c: NonNullable<typeof carry>): number | null => {
      const cfg = builtConfig;
      const ref = parseObjectId(c.id);
      if (cfg && ref?.kind === "furniture") standCarried(cfg, c, ref.furnitureId);
      const channel = cfg && ref?.kind === "hue" ? cfg.hueChannels.find((ch) => ch.channelIndex === ref.channelIndex) : undefined;
      if (!cfg || !channel || c.storedY === null) return null;
      const { widthMeters: w, depthMeters: d } = cfg.dimensions;
      const px = c.ghost.position.x + c.storedDx + w / 2;
      const py = c.ghost.position.z + c.storedDz + d / 2;
      const p = planMetresToHue(px, py, w, d);
      const moved = moveHueChannelToWorld(channel, cfg.zones, clamp(p.x, -1, 1), clamp(p.y, -1, 1));
      const landed = seatMovedLight(channel, moved, cfg);
      const height = landed === moved ? c.storedY : lightHeightMetres(landed, cfg);
      c.seat = height - c.storedY;
      standAt(c);
      const under = pieceUnder(cfg, px, py);
      const landing = height + c.rise;
      return under && landing - under.top <= SITTING_METRES && landing >= under.top - 0.01 ? landing : null;
    };
    // A speaker or a computer is held at the height it would be put down at.
    const standCarried = (cfg: RoomMapConfig, c: NonNullable<typeof carry>, id: string) => {
      const item = cfg.furniture.find((f) => f.id === id);
      const { widthMeters: w, depthMeters: d } = cfg.dimensions;
      const over = item && { ...item, x: c.ghost.position.x + (w - item.width) / 2, y: c.ghost.position.z + (d - item.height) / 2 };
      const model = over && classifyFurniture({ ...cfg, furniture: cfg.furniture.map((f) => (f === item ? over : f)) }).get(id);
      if (!model || !isStood(model)) return;
      c.seat = baseOf(model) + c.halfY - c.fromY;
      standAt(c);
    };
    const standAt = (c: NonNullable<typeof carry>) => {
      const y = c.fromY + c.rise + c.seat;
      c.ghost.position.y = Math.max(y, 0.025);
      if (!c.plumb) return;
      c.plumb.group.position.y = -c.ghost.position.y;
      c.plumb.setTop(y - c.halfY);
      c.plumb.group.visible = c.rise !== 0 || y - c.halfY >= PLUMB_FROM;
    };
    /** `y` for the piece's middle, held between the floor and the ceiling. */
    const heldUp = (c: NonNullable<typeof carry>, y: number) => {
      const base = c.fromY + c.seat;
      const tall = shownConfig?.dimensions.heightMeters ?? Number.POSITIVE_INFINITY;
      const ceiling = c.kind === "picture" ? picturesUpTo(tall) : tall;
      // A ceiling light's lit part is built at the ceiling, whatever its height says.
      return Math.min(Math.max(y, Math.min(c.halfY, base)), Math.max(ceiling - c.halfY, base));
    };
    // Up and down only, along the upright plane through the piece that faces the camera.
    const raise = (c: NonNullable<typeof carry>, ray: Ray) => {
      if (!hitUpright(ray, c.ghost.position)) return false;
      // Measured from where the ghost stands, seat included, so a light lifted off a desk still stops at the ceiling.
      const base = c.fromY + c.seat;
      if (c.grip === null) c.grip = onUpright.y - (base + c.rise);
      c.rise = heldUp(c, onUpright.y - c.grip) - base;
      floor.constant = -(c.fromY + c.rise + (c.onWall?.over ?? 0));
      standAt(c);
      return true;
    };
    // Lifted on the first move, not the press: a click on the selected piece leaves the scene as built.
    const lift = (c: NonNullable<typeof carry>) => {
      c.tried = true;
      if (!room) return;
      if (c.from) {
        c.poles = (builtConfig && edit()?.carryWoundGroup(room, builtConfig, taken())) ?? null;
        const rest = taken().filter((id) => !c.poles?.ids.has(id));
        const first = rest.includes(c.id) ? c.id : rest[0];
        c.lifted = first === undefined ? null : room.lift(first, true, rest);
        return;
      }
      c.lifted = room.lift(c.id);
      // The mark stays where the piece was built; the frame marks it while it is carried.
      if (c.lifted) {
        room.select(null);
        shapes?.hide();
      }
    };
    const drop = (commit: boolean) => {
      const c = carry;
      if (!c) return false;
      carry = null;
      orbit.enabled = true;
      canvas.style.cursor = "";
      c.ghost.removeFromParent();
      c.guides?.group.removeFromParent();
      c.guides?.dispose();
      c.plumb?.dispose();
      c.ghost.geometry.dispose();
      (c.ghost.material as LineBasicMaterial).dispose();
      // Landed, it stays where it was let go until the scene is rebuilt from the landed room; a
      // landing refused, or Esc, puts it back.
      const raised = c.rise !== 0 ? { rise: c.rise, centreY: c.fromY + c.rise } : undefined;
      const riders = c.lifted?.riders ?? [];
      const landed =
        commit &&
        c.moved &&
        (c.from
          ? handlers.moveGroup(c.ghost.position.x - c.from.x, c.ghost.position.z - c.from.z, riders)
          : handlers.move(c.id, c.ghost.position.x + c.storedDx, c.ghost.position.z + c.storedDz, c.turn, riders, raised, c.onWall?.shown));
      const putBack = () => {
        c.onWall?.pictures.putBack();
        if (c.from) shiftGroup(0, 0, c.poles);
        if (!c.lifted && !c.poles && !c.wound?.drawnAnew()) return;
        c.lifted?.restore();
        c.wound?.putBack();
        c.poles?.putBack();
        room?.select(marked());
        shapes?.sync();
        renderer.shadowMap.needsUpdate = shadows;
      };
      if (landed && (c.lifted || c.poles)) {
        // Still lifted where it was let go: the landed room must be built, not read as a slide of it.
        const built = builtConfig;
        builtConfig = null;
        undoLanding = () => {
          builtConfig = built;
          putBack();
        };
      } else if (landed && c.wound?.drawnAnew()) {
        // Drawn where it landed already, and so is its mark.
        redrawn = c.wound.stripId;
        undoLanding = () => {
          redrawn = null;
          putBack();
        };
        room?.select(marked());
      } else putBack();
      request();
      return c.moved;
    };
    on(
      "pointerup",
      (event) => {
        if (shapingHeld() && event.pointerId !== press?.id) return;
        const start = press;
        const aside = asidePress;
        press = null;
        asidePress = null;
        if (aside) {
          // Released where it was pressed: a right-drag moves the view.
          if (!room || Math.hypot(event.clientX - aside.x, event.clientY - aside.y) > CLICK_SLOP_PX) return;
          const hit = pickAt(rayAt(event.clientX, event.clientY));
          if (hit) handlers.menu(hit, event.clientX, event.clientY);
          return;
        }
        const pressed = grab?.held;
        if (dropPoint(true) || dropZone(true) || dropGrab(true) || drop(true)) return;
        if (pressed?.click) {
          pressed.click();
          return;
        }
        if (!start || start.id !== event.pointerId || !room) return;
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP_PX) return;
        const ray = rayAt(event.clientX, event.clientY);
        const hit = pickAt(ray);
        // Under everything: a zone is picked where the press found only its floor.
        const floorAt = hit === null ? groundAt(ray) : null;
        const zoneId = floorAt && builtConfig ? zoneAtFloor(floorAt, builtConfig.zones, zoneMarks, builtConfig.dimensions) : null;
        if (zoneId) handlers.pickZone(zoneId);
        else if (above && floorAt && handlers.ground()?.click(floorAt)) return;
        else if (hit && event.shiftKey) handlers.pick(hit, true);
        else handlers.pick(hit);
      },
    );
    on("pointerleave", () => {
      handlers.hover(null, 0, 0);
      handlers.ground()?.hover(null, 0);
      hoverSquare(null);
    });
    on(
      "pointercancel",
      (event) => {
        if (shapingHeld() && event.pointerId !== press?.id) return;
        press = null;
        asidePress = null;
        drop(false);
        dropZone(false);
        dropGrab(false);
        dropPoint(false);
      },
    );
    // A double-click looks at what it lands on: the room turns about that point and comes closer.
    on(
      "dblclick",
      (event) => {
        if (!room) return;
        const ray = rayAt(event.clientX, event.clientY);
        const ground = above && handlers.carries() ? groundAt(ray) : null;
        if (ground && handlers.ground()?.twice(ground, pixelsPerMetre, pickAt(ray))) return;
        const hit = firstSurfaceHit(raycaster.intersectObject(room.scene, true));
        if (!hit) return;
        const shift = hit.point.clone().sub(orbit.target);
        moveCamera({
          zoom: clamp(camera.zoom * 1.6, orbit.minZoom, orbit.maxZoom),
          target: hit.point.clone(),
          position: camera.position.clone().add(shift),
        });
      },
    );

    let shapingMoved = false;
    let shapedId: string | undefined;
    let shapes: StripShaping | null = null;
    const shaping = () => (shapes ??= edit()?.createStripShaping({
      camera,
      canvas,
      room: () => room,
      config: () => shownConfig,
      onLevel(ray, y) {
        floor.constant = -y;
        return ray.intersectPlane(floor, onFloor);
      },
      onUpright: (ray, at) => (hitUpright(ray, at) ? onUpright.y : null),
      metresPerPx: metresPerPxAt,
      snaps: () => handlers.snapping().on,
      tag: (height, missing) => handlers.snapping().strip(height, missing),
      land: (strip) => handlers.changeStrip(strip),
      pick: (stripId, point, of) => handlers.pickPoint(stripId, point, of),
    }) ?? null);
    const shapingHeld = () => shapes?.held() === true;
    closeHooks.push(() => shapes?.dispose());
    const hoverSquare = (at: { x: number; y: number } | null) => {
      if (!handlers.carries()) return null;
      const found = shaping()?.hover(at);
      if (found?.changed) request();
      return found?.over ?? null;
    };
    /** True once a square was held, moved or not. */
    const dropPoint = (commit: boolean) => {
      const end = shapes?.drop(commit);
      if (!end) return false;
      shapingMoved = false;
      orbit.enabled = true;
      canvas.style.cursor = "";
      if (end.landed) undoLanding = () => shapes?.putBack();
      request();
      return true;
    };

    const fit = () => {
      const { width, height } = host.getBoundingClientRect();
      if (width === 0 || height === 0 || !room) return;
      renderer.setSize(width, height);
      bloom?.setSize(width, height);
      frameRoom(width, height);
    };
    const frameRoom = (width: number, height: number) => {
      if (!room || width === 0 || height === 0) return;
      const aspect = width / height;
      // The room fits the part the dock and the face switch leave free and is centred in it: the
      // frustum grows by both insets and the view slides by half their difference.
      const bottom = Math.min(bottomInset, height * (previewing ? 0.7 : 0.4));
      const top = Math.min(topInset, height * 0.2);
      const inset = bottom + top;
      const left = Math.min(leftNow, width * (previewing ? 1 : 0.6));
      const wide = width - left - rightInset;
      // Framed on the room as seen from the opening corner, not on its whole bounding sphere: the
      // sphere left more than half the width empty; turning far from that corner may crop a corner.
      // Beside a panel or a drawer it is the width that is short, and from its corner a room is wider than it is tall.
      const extent = room.radius * height * Math.max(0.92 / (height - inset), wide < width ? 1.05 / wide : 0);
      camera.left = -extent * aspect;
      camera.right = extent * aspect;
      camera.top = extent;
      camera.bottom = -extent;
      if (builtConfig) {
        const share = camera.zoom / wholeRoom;
        wholeRoom = wholeRoomScale({ width: wide, height }, { top, bottom }, builtConfig.dimensions) / (height / (2 * extent));
        // Seen whole, it stays whole as the window grows; a turn under way ends on its own zoom.
        if (above && !turning) camera.zoom = share * wholeRoom;
        holdOrbit();
      }
      if (inset > 0 || wide < width) camera.setViewOffset(width, height, (rightInset - left) / 2, (bottom - top) / 2, width, height);
      else camera.clearViewOffset();
      camera.updateProjectionMatrix();
      request();
    };
    observer = new ResizeObserver(fit);
    observer.observe(host);

    let shownConfig: RoomMapConfig | null = null;
    /** What is on the canvas, which `shownConfig` may still wait to be. */
    let drawnConfig: RoomMapConfig | null = null;
    let shownBy: DrawnBy | null = null;
    let builtConfig: RoomMapConfig | null = null;
    let builtBy: DrawnBy | null = null;
    let builtAt = 0;
    const slid = createSlidPieces();
    /** What the scene marks: from straight above not the one alone with a frame and handles drawn over it. */
    const marked = () => {
      const kind = above && calm && (group?.size ?? 0) < 2 && selected ? parseObjectId(selected)?.kind : undefined;
      return kind === "furniture" || kind === "tv" ? null : selected;
    };
    const markGroup = () => {
      const others = [...(group?.keys() ?? []), ...(hinted && !group?.has(hinted) ? [hinted] : [])].filter((id) => id !== selected);
      const changed = room?.selectGroup(others) ?? false;
      for (const id of others) room?.shiftMark(slid.of(id)?.dx ?? 0, slid.of(id)?.dz ?? 0, id, slid.of(id));
      return changed;
    };
    let settle: ReturnType<typeof setTimeout> | null = null;
    let morphNext = false;
    let stopPaint = () => {};
    let staying: PlanPoint | null = null;
    /** The strip drawn anew in the room that stands, which waits to be built again with it. */
    let redrawn: string | null = null;
    /** So do the windows, doors and pictures drawn anew in it. */
    let rehung = false;
    /** The room being built a slice at a time, while the one before stands. Let go of, it leaves nothing behind. */
    let making: { config: RoomMapConfig; by: DrawnBy; steps: ReturnType<typeof roomSteps> } | null = null;
    /** The first room's wait for its programs. */
    let opening: Promise<void> | null = null;
    const optionsOf = (by: DrawnBy) => ({ shadows: shadows && !calm, lambert, calm, ...by, accents: accents ?? undefined, looks: looks ?? undefined, devices: devices ?? undefined });
    /** Builds on what is being made for as long as `more` lets it, and shows it once it is done. */
    const makeOn = (more: () => boolean) => {
      const mine = making;
      if (!mine) return;
      let step = mine.steps.next();
      while (!step.done && more()) step = mine.steps.next();
      if (!step.done) return;
      making = null;
      put(mine.config, mine.by, step.value);
    };
    const make = async (config: RoomMapConfig, by: DrawnBy) => {
      const mine = { config, by, steps: roomSteps(config, optionsOf(by)) };
      making = mine;
      try {
        // What came in as the page opened, the bridge's lights above all: the room is seen first, and then with them.
        if (room && !ready) await opening;
        while (making === mine && !closed) {
          const until = performance.now() + SLICE_MS;
          makeOn(() => performance.now() < until);
          if (making === mine) await nextTurn();
        }
      } catch (error) {
        if (making === mine) making = null;
        handlers.fail(error);
      }
    };
    const holding = new Scene();
    let morph: Morph | null = null;
    let morphFrame = 0;
    const endMorph = () => {
      cancelAnimationFrame(morphFrame);
      morphFrame = 0;
      morph?.finish();
      morph = null;
    };
    closeHooks.push(endMorph);
    let floorPlans: FloorPlans | null = null;
    let floorLaying: FloorLaying | null = null;
    /** Just taken out of the park: what changed meanwhile was seen to change in the other look. */
    let missed = false;
    closeHooks.push(() => floorPlans?.dispose());
    let plansNow: { plans: readonly FloorPlan[]; faded: boolean } = { plans: [], faded: false };
    /** They lie there from above alone, where the calm room is drawn. */
    const layPlans = () => {
      const isOut = above && calm;
      if (isOut && !floorPlans && plansNow.plans.length > 0) {
        floorPlans = edit()?.createFloorPlans() ?? null;
        if (room && builtConfig) floorPlans?.lay(room.scene, builtConfig.dimensions);
      }
      return (isOut ? floorPlans?.show(plansNow.plans, plansNow.faded) : floorPlans?.show([], false)) ?? false;
    };
    // Out of the scene before it is disposed: a held card's buffers outlive the room it floats in.
    let detachDrop = () => {};
    const unsettle = () => {
      if (settle !== null) clearTimeout(settle);
      settle = null;
    };
    // A drag across a field rests on the way, and a room built then held up its next step.
    let handIsDown = false;
    closeHooks.push(watchHand({ down: () => (handIsDown = true), up: () => (handIsDown = false) }));
    const settleLater = (ms = SETTLE_MS) => {
      unsettle();
      settle = setTimeout(() => {
        settle = null;
        // What could not be stepped in place is still to be seen, and a hand at rest is looking at it.
        if (handIsDown && drawnConfig === shownConfig) settleLater();
        else buildShown(true);
      }, ms);
    };
    closeHooks.push(unsettle);
    // Before a carry lifts from the scene: lifting a slid piece again would copy its emptied spans.
    const settleNow = () => {
      if (room) makeOn(() => true);
      if (settle === null) return;
      unsettle();
      buildShown();
    };
    // Off `show`'s own guard, so a failed deferred build is reported as an immediate one is.
    const buildShown = (inSlices = room === null) => {
      try {
        if (!shownConfig || !shownBy) return;
        if (inSlices) void make(shownConfig, shownBy);
        else build(shownConfig, shownBy);
      } catch (error) {
        handlers.fail(error);
      }
    };
    const show = (config: RoomMapConfig, by: DrawnBy, morphing = false, preview = false) => {
      if (closed) return;
      const wasPreviewing = previewing;
      previewing = preview;
      if (preview && !ownView && room && shownConfig) remember(shownConfig);
      /** For a room that stands already, which is not built and framed anew. */
      const reframe = () => {
        if (preview === wasPreviewing || !room || turning) return;
        fit();
        const pose = previewPose(room, config, true);
        home = null;
        if (pose) moveCamera(pose);
      };
      // Adopted across a face switch, or an applied preview's copy: rebuilding would cut its morph short.
      const sameBy = shownBy !== null && sameDrawn(by, shownBy);
      if (shownConfig && sameRoom(config, shownConfig) && sameBy) {
        if (drawnConfig === shownConfig) drawnConfig = config;
        if (builtConfig === shownConfig) builtConfig = config;
        if (making) making.config = config;
        shownConfig = config;
        if (builtConfig === config) missed = false;
        if (drawnConfig === config) reframe();
        request();
        return;
      }
      undoLanding = null;
      making = null;
      shownConfig = config;
      shownBy = by;
      // Back before the other room was there: the one that stands is it.
      if (room && builtConfig && builtBy && sameDrawn(by, builtBy) && sameRoom(config, builtConfig) && !slid.any() && redrawn === null && !rehung) {
        morphNext = false;
        missed = false;
        builtConfig = config;
        drawnConfig = config;
        reframe();
        request();
        return;
      }
      if (morphing) morphNext = true;
      const missing = [...(accents === undefined && needsAccents(config) ? [accentChunk] : []), ...(looks === undefined && needsLooks(config, by.lampFamilies) ? [lookChunk] : []), ...(devices === undefined && needsDevices(config, by.lampFamilies) ? [deviceChunk] : [])];
      if (missing.length > 0) {
        // The room before stays up meanwhile, and a first one waits, so nothing pops into it. A build that waited
        // would put the room up without them, and what comes then would find nothing to change.
        unsettle();
        void Promise.all(missing.map((chunk) => chunk.fetch())).then(() => {
          if (!closed && (shownConfig !== builtConfig || !builtBy || !shownBy || !sameDrawn(shownBy, builtBy))) buildShown();
        });
        return;
      }
      // Its colour alone goes over from the old one, which takes the whole room built anew.
      const painted = builtConfig !== null && unpainted(builtConfig) === unpainted(config);
      if (room && builtConfig && sameBy && !carry && !shapingHeld() && !morphNext) {
        const nudges = redrawn === null && !rehung ? edit()?.pieceNudges(builtConfig, config) : null;
        // A gliding piece is already lifted out; lifting it again would copy its emptied spans.
        if (nudges) endMorph();
        if (nudges && slid.slide(room, nudges)) {
          drawnConfig = config;
          shapes?.sync();
          redraw();
          settleLater();
          return;
        }
        const hung = nudges || painted || slid.any() || redrawn !== null ? null : edit()?.hungAnew(builtConfig, config);
        if (hung && room.rehang(config, hung)) {
          endMorph();
          rehung = true;
          drawnConfig = config;
          redraw();
          settleLater();
          return;
        }
        const strip = nudges || slid.any() || rehung ? null : edit()?.redrawnStrip(builtConfig, config);
        if (strip && (redrawn === null || redrawn === strip.stripId)) {
          endMorph();
          redrawn = strip.stripId;
          drawnConfig = config;
          room.holdStrip(usbStripObjectId(strip.stripId), strip);
          shapes?.sync();
          request();
          settleLater();
          return;
        }
        const since = performance.now() - builtAt;
        if (since < REBUILD_GAP_MS) {
          // Waiting for a run of colours to rest, the piece kept the one the run began with.
          if (!painted) settleLater();
          else if (settle === null) settleLater(REBUILD_GAP_MS - since);
          return;
        }
      }
      // Another room, or the same with its lamps known now, is no answer to a hand on this one: it may take its slices.
      if (!room || !ready || morphNext || !sameBy || painted) void make(config, by);
      else build(config, by);
    };
    const build = (config: RoomMapConfig, by: DrawnBy) => {
      making = null;
      put(config, by, buildRoomScene(config, optionsOf(by)));
    };
    const put = (config: RoomMapConfig, by: DrawnBy, next: RoomScene) => {
      unsettle();
      const waiting = slid.take();
      endMorph();
      const was = builtConfig;
      drawnConfig = config;
      const plan = morphNext && room && was && !prefersReducedMotion() ? planMorph(was, config) : null;
      const another = morphNext;
      morphNext = false;
      builtConfig = config;
      builtBy = by;
      // Rebuilt by another writer mid-carry: put the piece down first, while its buffers still exist.
      putDownPiece();
      if (carry || zoneDrag || grab || shapingHeld()) {
        press = null;
        drop(false);
        dropZone(false);
        dropGrab(false);
        dropPoint(false);
      }
      redrawn = null;
      rehung = false;
      const first = room === null;
      const before = room;
      const stood = room?.standing;
      const sameSize = roomKey(config) === shownRoom;
      const leaving: LiftedPiece[] = [];
      if (room) {
        detachDrop();
        floorPlans?.takeUp();
        if (plan) {
          for (const piece of plan.leaving) {
            const lifted = waiting.get(piece.objectId)?.lifted ?? room.lift(piece.objectId, false);
            if (!lifted) continue;
            // Lifted copies are the old scene's children; disposing it would empty them.
            lifted.rehome(holding);
            leaving.push(lifted);
          }
        }
        replaced.push(room.scene);
      }
      lent = false;
      const looked = orbit.target.clone();
      const seenAt = pixelsPerMetre;
      const stays = above && was ? staying : null;
      staying = null;
      room = next;
      room.setThrows(editing);
      floorPlans?.lay(room.scene, config.dimensions);
      layPlans();
      renderer.toneMappingExposure = calm ? CALM.exposure : exposure;
      // Only on opening, or when the room is resized: an edit (a piece carried, a light moved)
      // rebuilds the scene, and taking the target back to the middle threw the view across the room.
      if (first || roomKey(config) !== shownRoom) orbit.target.copy(room.target);
      room.select(marked());
      markGroup();
      room.markZones(zoneMarks);
      shapes?.sync();
      room.setUnlit(unlitNow);
      paintMood();
      live.again();
      // The zoom from above is a share of one the fit has still to find.
      if (!first && (previewing || ownView)) fit();
      const tried = first ? null : previewPose(room, config, false);
      if (first) {
        const kept = sessionCamera;
        if (above) {
          // The zoom is a share of one the fit has still to find.
          fit();
          take(overAsLeft(room, roomKey(config)));
        } else if (kept && kept.room === roomKey(config)) take(kept);
        else placeCamera(room, Math.PI / 4);
        shownRoom = roomKey(config);
      } else if (tried) {
        stopMove();
        endTurn();
        home = null;
        take(tried);
        shownRoom = roomKey(config);
      } else if (roomKey(config) !== shownRoom) {
        // Kept from before any dolly to a light, or each return from a template would zoom in further.
        const bound = home ?? goal;
        stopMove();
        endTurn();
        const seenBy = above ? "above:" : "";
        const pose = bound ?? { position: camera.position.clone(), target: looked, zoom: camera.zoom };
        views.set(seenBy + shownRoom, above ? { ...pose, zoom: pose.zoom / wholeRoom } : pose);
        home = null;
        const back = views.get(seenBy + roomKey(config));
        if (stays && was) {
          // The scene is laid round the room's middle, which moved.
          const [from, to] = [was.dimensions, config.dimensions];
          const by = new Vector3(stays.x + (from.widthMeters - to.widthMeters) / 2, 0, stays.y + (from.depthMeters - to.depthMeters) / 2);
          fit();
          take({ ...over(looked.clone().add(by), 1), zoom: (seenAt * (camera.top - camera.bottom)) / host.clientHeight });
        } else if (back) take(above ? { ...back, zoom: back.zoom * wholeRoom } : back);
        else if (above || another) take(whole(room));
        else placeCamera(room, Math.PI / 4);
        shownRoom = roomKey(config);
      }
      // A new scene's walls stand where the camera already cuts them, rather than easing down on its first frame.
      cut(room);
      // Over a strip's point or a window put higher they grow from where they stood: at once, the view seemed to jump.
      if (stood && sameSize && !plan) room.standFrom(stood);
      if (plan) {
        const current = room;
        for (const lifted of leaving) lifted.rehome(current.scene);
        morph = startMorph(plan, (objectId) => current.lift(objectId, false), leaving);
      }
      stopPaint();
      const eases = before && was && !plan && ready && !missed && !prefersReducedMotion();
      missed = false;
      const drawOld = () => {
        // The floor plans went over into the new room, and are in the old one's picture too.
        floorPlans?.lay(before!.scene, was!.dimensions);
        render(before!);
        floorPlans?.lay(next.scene, config.dimensions);
      };
      if (eases && sameSize) morph = edit()?.settleNewModel({ was, config, before, after: room, camera, canvas, drawOld }) ?? null;
      if (eases && sameSize) (floorLaying ??= edit()?.createFloorLaying() ?? null)?.take(before.scene, room.scene, was, config, camera);
      else floorLaying?.end();
      const paint = eases ? room.repaintFrom(before) : null;
      if (paint) {
        stopPaint = play(PAINT_MS, (t) => {
          paint(easeOut(t));
          request();
        });
      }
      renderer.shadowMap.needsUpdate = shadows;
      builtAt = performance.now();
      // Before it can draw: opened over a slower view it already takes the pointer, at the size and camera shown.
      fit();
      const drawable = readyToDraw(room);
      if (first) opening = drawable;
    };
    const readyToDraw = async (current: RoomScene) => {
      compiling++;
      try {
        await (bloom && !calm ? bloom.compile(current.scene, camera) : compileScene(renderer, current.scene, camera));
      } catch (error) {
        if (!ready) {
          handlers.fail(error);
          return;
        }
        console.warn("[LumaSync] room 3D: its programs are made as it is drawn:", error);
      } finally {
        compiling--;
      }
      if (closed) return;
      const opens = !ready;
      ready = true;
      if (opens) fit();
      else request();
      if (morph && room === current) morphFrame = requestAnimationFrame(playMorph);
    };
    const playMorph = () => {
      if (!morph || closed) return;
      const running = morph.step(performance.now());
      redraw();
      morphFrame = running ? requestAnimationFrame(playMorph) : 0;
      if (!running) morph = null;
    };

    // Held by its handles: stretched as it was built, and built anew as it is let go.
    let handled: { id: string; lifted: LiftedPiece; to: HeldShape } | null = null;
    const putDownPiece = () => {
      if (!handled) return;
      handled.lifted.restore();
      handled = null;
      room?.select(marked());
      redraw();
    };

    // Where 3D looked from before the view went up over the room.
    let seenFrom: Pose | null = null;
    let endTurn = () => {};
    const turn = (up: boolean, alone: boolean, there: () => void) => {
      if (up === above) {
        if (up && room && !turning) take(overAsLeft(room, shownRoom));
        if (up && alone && !calm) {
          calm = true;
          buildShown();
        }
        there();
        return;
      }
      if (press && canvas.hasPointerCapture(press.id)) canvas.releasePointerCapture(press.id);
      press = null;
      drop(false);
      dropZone(false);
      dropGrab(false);
      dropPoint(false);
      endMorph();
      const { position, target, zoom } = seen();
      home = null;
      if (up) seenFrom = { position, target, zoom };
      above = up;
      // Taken down again before it goes: the lamps and what hangs are in the picture as it turns.
      if (!up && calm) {
        calm = false;
        if (room || making) buildShown();
      }
      if (!room) {
        there();
        return;
      }
      turning = true;
      orbit.enabled = false;
      holdOrbit();
      endTurn = () => {
        endTurn = () => {};
        turning = false;
        orbit.enabled = true;
        holdOrbit();
        if (up && alone) {
          calm = true;
          buildShown();
        }
        fit();
        there();
      };
      const corner = { position: cornerAt(room, Math.PI / 4), target: room.target.clone(), zoom: 1 };
      const kept = sessionCamera?.room === shownRoom ? sessionCamera : null;
      moveCamera(up ? overAsLeft(room, shownRoom) : (seenFrom ?? kept ?? corner), TURN_UP_MS, easeInOut, () => endTurn());
    };

    // A held library card: built once per card, then only moved.
    let dropGhost: { key: string; group: Group; mesh: Mesh | null; floors: Mesh[] } | null = null;
    let stopSettle: (() => void) | null = null;
    const dropMaterial = finishMaterial("matte", { lambert }) as MeshStandardMaterial;
    dropMaterial.emissiveIntensity = DROP_TINT_INTENSITY;
    // WebGL draws every line 1 px wide, so the footprint is the selection's band, filled faintly.
    const bandMaterial = new MeshBasicMaterial({
      color: CARRY_COLOUR,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      toneMapped: false,
      side: DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
    });
    const fillMaterial = bandMaterial.clone();
    fillMaterial.opacity = 0.2;
    detachDrop = () => dropGhost?.group.removeFromParent();
    const clearDrop = () => {
      stopSettle?.();
      stopSettle = null;
      if (!dropGhost) return;
      dropGhost.group.removeFromParent();
      dropGhost.group.traverse((node) => {
        if (node instanceof Mesh) node.geometry.dispose();
      });
      dropGhost = null;
    };
    closeHooks.push(() => {
      clearDrop();
      dropMaterial.dispose();
      bandMaterial.dispose();
      fillMaterial.dispose();
    });
    const previewDrop = (ghost: DropGhost | null) => {
      if (!room || !shownConfig || !ghost) {
        if (dropGhost) {
          clearDrop();
          redraw();
        }
        return;
      }
      if (stopSettle) clearDrop();
      const { piece, model } = ghost;
      const dims = shownConfig.dimensions;
      if (model && "base" in model && accents === undefined) void accentChunk.fetch();
      const key = `${model?.kind ?? "screen"}:${accents ? 1 : 0}:${piece.width}:${piece.height}`;
      if (dropGhost?.key !== key || dropGhost.group.parent !== room.scene) {
        clearDrop();
        const tall = piece.width * 0.5625;
        const parts = model
          ? furnitureParts({ ...piece, x: 0, y: 0 }, model, accents ?? undefined)
          : [block(piece.width, tall, 0.04, 0, dims.heightMeters * 0.4 - tall / 2, 0, PALETTE.bezel, 0.005)];
        const group = new Group();
        const mesh = mergeParts(parts, dropMaterial);
        if (mesh) {
          mesh.castShadow = true;
          mesh.position.y = DROP_FLOAT_M;
          group.add(mesh);
        }
        const floors = [new Mesh(floorBand(piece.width, piece.height), bandMaterial), new Mesh(new PlaneGeometry(piece.width, piece.height), fillMaterial)];
        for (const floor of floors) {
          floor.rotation.x = -Math.PI / 2;
          group.add(floor);
        }
        room.scene.add(group);
        dropGhost = { key, group, mesh, floors };
      }
      const centre = roomToScene(piece.x + piece.width / 2, piece.y + piece.height / 2, 0, dims);
      dropGhost.group.position.set(centre.x, 0, centre.z);
      // A screen's block is built straight; the pieces have their angle in them.
      if (!model) dropGhost.group.rotation.y = -((piece.rotation ?? 0) * Math.PI) / 180;
      const lift = floorLift(room.pickables, null, centre.x, centre.z, Math.hypot(piece.width, piece.height) / 2);
      for (const floor of dropGhost.floors) floor.position.y = lift;
      const colour = ghost.valid ? CARRY_COLOUR : REFUSED_COLOUR;
      bandMaterial.color.setHex(colour);
      fillMaterial.color.setHex(colour);
      dropMaterial.emissive.setHex(ghost.valid ? DROP_TINT : REFUSED_TINT);
      dropMaterial.emissiveIntensity = DROP_TINT_INTENSITY;
      redraw();
    };
    const settleDrop = () => {
      const held = dropGhost;
      if (!held || stopSettle || !held.mesh || prefersReducedMotion()) {
        previewDrop(null);
        return;
      }
      const mesh = held.mesh;
      stopSettle = play(LAND_MS, (t) => {
        if (t === 1 || dropGhost !== held || !room) {
          if (dropGhost === held) previewDrop(null);
          return;
        }
        // A rebuild for the new piece swaps the scene: the ghost follows it.
        if (held.group.parent !== room.scene) room.scene.add(held.group);
        const k = easeOut(t);
        mesh.position.y = DROP_FLOAT_M * (1 - k);
        dropMaterial.emissiveIntensity = DROP_TINT_INTENSITY * (1 - k);
        redraw();
      });
    };

    return {
      floorAt(clientX, clientY) {
        if (!room) return null;
        const hit = rayAt(clientX, clientY).intersectPlane(ground, new Vector3());
        return hit ? { x: hit.x, z: hit.z } : null;
      },
      pieceAt: (clientX, clientY) => pickAt(rayAt(clientX, clientY)),
      preview: previewDrop,
      settle: settleDrop,
      giveUp() {
        if (!making || !room || !builtConfig || !builtBy) return false;
        making = null;
        morphNext = false;
        shownConfig = builtConfig;
        shownBy = builtBy;
        return true;
      },
      holdZone(zoneId, zone) {
        if (!room || !builtConfig) return;
        const { widthMeters, depthMeters } = builtConfig.dimensions;
        lend(zone !== null, room.holdZone(zoneId, zone && zoneRect(zone, widthMeters, depthMeters), zone?.centerZ));
      },
      holdLight(channelIndex, channel) {
        if (!room || !builtConfig) return;
        const { zones, dimensions, tvAnchor } = builtConfig;
        const at = channel && hueChannelScenePoint(channel, zones, dimensions, tvMountHeight(tvAnchor, dimensions));
        lend(channel !== null, room.holdLight(hueChannelObjectId(channelIndex), at, channel ? resolveHueFacing(channel) : undefined));
      },
      raiseLight(objectId, rise) {
        const item = room?.pickables.find((p) => p.id === objectId && p.kind === "light");
        if (!room || !item) return;
        const from = item.stored ?? item.centre;
        lend(rise !== null, room.holdLight(objectId, rise === null ? null : { x: from.x, y: from.y + rise, z: from.z }));
      },
      setUnlit(ids) {
        if (ids === unlitNow) return;
        unlitNow = ids;
        room?.setUnlit(ids);
        request();
      },
      setMood(mood) {
        const same = (m: RoomMood | null) =>
          m !== null &&
          LEVELS.every((key) => m[key] === mood[key]) &&
          m.lamp === mood.lamp &&
          (m.palette ?? []).join() === (mood.palette ?? []).join();
        if (same(moodTarget)) return;
        moodTarget = mood;
        live.lit(mood.strip > 0);
        stopMood();
        const colour0 = moodNow.colour.clone();
        const from = { ...moodNow };
        const colour1 = new Color(mood.lamp);
        const palette0 = paletteNow;
        const palette1 = mood.palette;
        // Each lamp eases from its own colour to its next one: the palette swapped at once while the rest eased.
        const stops = Math.max(palette0?.length ?? 0, palette1?.length ?? 0);
        const paletteAt = (k: number) => {
          if (stops === 0) return undefined;
          const a = new Color();
          const b = new Color();
          return Array.from({ length: stops }, (_, i) =>
            a
              .setHex(palette0?.[i % palette0.length] ?? colour0.getHex())
              .lerp(b.setHex(palette1?.[i % palette1.length] ?? colour1.getHex()), k)
              .getHex(),
          );
        };
        const there = colour0.equals(colour1) && LEVELS.every((key) => from[key] === mood[key]) && (palette0 ?? []).join() === (palette1 ?? []).join();
        const end = () => {
          moodNow.colour.copy(colour1);
          for (const key of LEVELS) moodNow[key] = mood[key];
          paletteNow = palette1;
          if (mood.strip === 0) live.wentOut(1);
          paintMood();
          request();
        };
        if (there || !ready || prefersReducedMotion()) {
          end();
          return;
        }
        stopMood = play(MOOD_MS, (t) => {
          if (t === 1) {
            end();
            return;
          }
          const k = easeInOut(t);
          moodNow.colour.lerpColors(colour0, colour1, k);
          for (const key of LEVELS) moodNow[key] = from[key] + (mood[key] - from[key]) * k;
          paletteNow = paletteAt(k);
          if (mood.strip === 0) live.wentOut(k);
          paintMood();
          request();
        });
      },
      setLive: (colours) => live.colours(colours),
      turn: (up, alone, there = () => {}) => turn(up, alone, there),
      holdPiece(objectId, to) {
        if (handled && (to === null || handled.id !== objectId)) putDownPiece();
        if (!to || !room) return;
        if (!handled) {
          endMorph();
          settleNow();
          const lifted = room?.lift(objectId, to.rides === true);
          if (!lifted) return;
          handled = { id: objectId, lifted, to };
          room?.select(null);
        }
        handled.to = to;
        handled.lifted.moveTo(to.x, to.z);
        handled.lifted.turnTo(to.turn);
        handled.lifted.reshape(to.scaleX, 1, 0, 0, to.scaleZ);
        redraw();
      },
      camera({ kind, far }) {
        if (!room || turning) return;
        if (kind === "reset") {
          if (above) home = null;
          moveCamera(whole(room));
          return;
        }
        const factor = kind === "in" ? ZOOM_STEP : kind === "out" ? 1 / ZOOM_STEP : 0;
        if (factor > 0) {
          moveCamera({ zoom: clamp(camera.zoom * factor, orbit.minZoom, orbit.maxZoom) });
          return;
        }
        if (above) {
          const step = far ? PAN_FAR_PX : PAN_PX;
          slideView(kind === "right" ? step : kind === "left" ? -step : 0, kind === "down" ? step : kind === "up" ? -step : 0, CAMERA_MOVE_MS / 2);
          return;
        }
        const from = new Spherical().setFromVector3(camera.position.clone().sub(orbit.target));
        from.theta += kind === "right" ? TURN : kind === "left" ? -TURN : 0;
        from.phi = clamp(from.phi + (kind === "down" ? TURN : kind === "up" ? -TURN : 0), orbit.minPolarAngle, orbit.maxPolarAngle);
        moveCamera({ zoom: camera.zoom, position: new Vector3().setFromSpherical(from).add(orbit.target) });
      },
      setInsets(bottom, top, left = 0, right = 0, fitsNext = false) {
        if (bottom === bottomInset && top === topInset && left === leftInset && right === rightInset) return;
        const from = leftNow;
        // A list opens beside the room, which moves over; for a template's cards it is framed anew at once.
        const slides = left !== leftInset && ready && !fitsNext && !previewing && !prefersReducedMotion();
        [bottomInset, topInset, leftInset, rightInset] = [bottom, top, left, right];
        stopLeft();
        if (!slides) leftNow = left;
        if (!fitsNext) fit();
        if (!slides) return;
        stopLeft = play(CAMERA_MOVE_MS, (t) => {
          leftNow = from + (left - from) * easeOut(t);
          frameRoom(host.clientWidth, host.clientHeight);
        });
      },
      hint(objectId) {
        if (objectId === hinted) return;
        hinted = objectId;
        if (markGroup()) request();
      },
      select(objectId) {
        const previous = selected;
        selected = objectId;
        const mine = slid.of(objectId);
        room?.shiftMark(mine?.dx ?? 0, mine?.dz ?? 0, undefined, mine);
        // In the hand it is marked by its frame, and where it stood there is nothing to mark.
        const inHand = carry?.lifted || handled?.id === objectId;
        if (room?.select(inHand ? null : marked()) || slid.any()) request();
        if (markGroup()) request();
        // Told the same again, as an adopted view is, it goes on coming in.
        if (objectId !== previous) stopThrough();
        // Ringed already as it is pointed at, it does not come in again.
        if (objectId !== previous && objectId !== hinted && ready && !prefersReducedMotion() && room?.showThrough(0)) {
          stopThrough = play(THROUGH_MS, (t) => {
            room?.showThrough(t);
            request();
          });
        }
        if (ready) focusOn(objectId, previous);
      },
      group(members) {
        const letGo = group !== null && members === null;
        group = members;
        const changed = room?.select(carry?.lifted || handled ? null : marked());
        if (markGroup() || changed) request();
        // One of them picked alone is still what was selected, so its pick moves nothing by itself.
        if (letGo && selected && ready && !handlers.carries()) focusOn(selected, null);
      },
      shape(strip) {
        // Another strip picked under the pointer: the square held goes back, and the view turns again.
        if (shapingHeld() && strip?.stripId !== shapedId) {
          press = null;
          dropPoint(false);
        }
        shapedId = strip?.stripId;
        shaping()?.shape(strip);
        if (carry) shapes?.hide();
        request();
      },
      zones(marks) {
        zoneMarks = marks;
        if (room?.markZones(marks)) request();
      },
      plans(plans, faded) {
        plansNow = { plans, faded };
        if (layPlans()) request();
      },
      holdPlan(planId, at) {
        floorPlans?.hold(planId, at);
        request();
      },
      landed() {
        const undo = undoLanding;
        undoLanding = null;
        undo?.();
        if (undo) request();
      },
      show(config, by, morphing, preview) {
        try {
          show(config, by, morphing, preview);
        } catch (error) {
          handlers.fail(error);
        }
      },
      stay(by) {
        staying = by;
      },
      azimuth: () => (above ? 0 : Math.atan2(camera.position.x - orbit.target.x, camera.position.z - orbit.target.z)),
      ready: () => ready && !lost,
      park() {
        away = true;
        stopThrowEase();
        stopLeft();
        leftNow = leftInset;
        hinted = null;
        // The next face finds it where it was going, not half way.
        goal?.reach();
        endTurn();
        putDownPiece();
        press = null;
        drop(false);
        dropZone(false);
        dropGrab(false);
        dropPoint(false);
        shapes?.shape(null);
        handlers.hover(null, 0, 0);
        observer?.disconnect();
        if (frame !== 0) cancelAnimationFrame(frame);
        frame = 0;
        // The next face may never set one, and would keep this one's.
        canvas.style.cursor = "";
        renderer.domElement.remove();
      },
      adopt(next) {
        away = false;
        missed = true;
        host = next;
        host.appendChild(renderer.domElement);
        easeThrows();
        live.colours(null);
        if (ready) {
          host.setAttribute("data-ready", "");
          handlers.drawn();
        }
        observer?.disconnect();
        observer = new ResizeObserver(fit);
        observer.observe(host);
        fit();
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

const NO_FAMILIES: ReadonlyMap<number, LampFamily> = new Map();
const NO_STRIPS: readonly SavedStrip[] = [];
const NO_PLANS: readonly FloorPlan[] = [];
const NONE_UNLIT: ReadonlySet<string> = new Set();

/** `raised`: ⇧ took the piece up or down by `rise` metres, its centre then `centreY` high. */
export type MovePiece = (
  objectId: string,
  sceneX: number,
  sceneZ: number,
  turnDeg: number,
  riders: readonly string[],
  raised?: { rise: number; centreY: number },
  /** Where the pictures a window or a door goes over were shown. */
  pictures?: Aside,
) => boolean;

/** The group let go `dx`, `dz` metres from where it stood, with what rode on one of it. */
export type MoveGroup = (dx: number, dz: number, riders: readonly string[]) => boolean;

/** A Hue zone picked in the room, or let go carried, raised or resized: its floor on the plan in
 *  metres, and its centre's height in Hue units. */
export interface ZoneEdit {
  pick(zoneId: string): void;
  change(zoneId: string, rect: ZoneRect, resized: boolean, centerZ: number): boolean;
}

/** What the face on screen answers with. A parked view is handed the next face's, so each is read off
 *  this object when called, never kept. */
interface Handlers {
  fail: (error: unknown) => void;
  pick: (objectId: string | null, additive?: boolean) => void;
  move: MovePiece;
  moveGroup: MoveGroup;
  pickZone: ZoneEdit["pick"];
  changeZone: ZoneEdit["change"];
  changeStrip: (strip: UsbStripPlacement) => boolean;
  pickPoint: (stripId: string, point: number, of: number) => void;
  hover: (objectId: string | null, clientX: number, clientY: number) => void;
  menu: (objectId: string, clientX: number, clientY: number) => void;
  drawn: () => void;
  /** Its picture is gone, for now or for good; `drawn` or `fail` follows. */
  lost: () => void;
  /** The room at rest, found too slow to draw in full. */
  slow: () => void;
  snapping: () => Snapping;
  /** Whether this face moves pieces. */
  carries: () => boolean;
  /** What it moves them with. */
  tools: () => typeof editTools | undefined;
  /** The selection is locked: a press on it turns the room, as one on anything else does. */
  locked: () => boolean;
  /** Told where the selection stands after each frame; undefined where nothing stands beside it. */
  spot: () => ((spot: StandingSpot | null) => void) | undefined;
  /** Told where the plan lies after each frame from above, and null while the view is on its way there or back. */
  frame: () => ((frame: AboveFrame | null) => void) | undefined;
  /** After each frame: where a point of the room is on screen, in the view's own px. */
  project: () => ((project: Project) => void) | undefined;
  /** Which side to look at it from as it is picked, in radians round the room; null leaves the camera's own. */
  faces: (objectId: string) => number | null;
  /** What the marks drawn over the view from above answer a press with. */
  aim: () => ((at: PlanPoint, pxPerMetre: number) => Aimed | null) | undefined;
  /** What is dragged from above beside the pieces. */
  ground: () => AboveGround | undefined;
  /** From above a piece is carried at once, picked or not, so each is asked for. */
  movable: (objectId: string) => boolean;
  /** Space is held: a drag moves the view from above. */
  panning: () => boolean;
}
const IDLE: Handlers = {
  fail: () => {},
  pick: () => {},
  move: () => false,
  moveGroup: () => false,
  pickZone: () => {},
  changeZone: () => false,
  changeStrip: () => false,
  pickPoint: () => {},
  hover: () => {},
  menu: () => {},
  drawn: () => {},
  lost: () => {},
  slow: () => {},
  snapping: () => NO_SNAPPING,
  carries: () => false,
  tools: () => undefined,
  locked: () => false,
  spot: () => undefined,
  frame: () => undefined,
  project: () => undefined,
  faces: () => null,
  aim: () => undefined,
  ground: () => undefined,
  movable: () => false,
  panning: () => false,
};
/** A new context, its shaders and the scene paused every face or stage switch; one is kept this long. */
const PARK_MS = 20_000;
/** The full room and the calm one over it are two views, and a lean one is both. */
type Look = "full" | "calm";
const lookFor = (above: boolean): Look => (above && !lean ? "calm" : "full");
interface Kept {
  look: Look;
  view: RoomView;
  handlers: Handlers;
}
const parked = new Map<Look, Kept & { timer: ReturnType<typeof setTimeout> }>();

function closeParked(look: Look) {
  const kept = parked.get(look);
  if (!kept) return;
  clearTimeout(kept.timer);
  parked.delete(look);
  kept.view.close();
}

function park({ look, view, handlers }: Kept) {
  view.park();
  Object.assign(handlers, IDLE);
  closeParked(look);
  if (!isWindowVisible() || !view.ready()) {
    view.close();
    return;
  }
  parked.set(look, { look, view, handlers, timer: setTimeout(() => closeParked(look), PARK_MS) });
}

export function parkedViewReady(above = false): boolean {
  return parked.get(lookFor(above))?.view.ready() ?? false;
}

export function __closeParkedRoomViewForTests(): void {
  lean = false;
  accents = looks = devices = undefined;
  accentChunk.forget();
  deviceChunk.forget();
  lookChunk.forget();
  sessionAbove = null;
  closeParked("full");
  closeParked("calm");
}

function unpark(look: Look, host: HTMLElement, handlers: Handlers): Kept | null {
  const kept = parked.get(look);
  if (!kept) return null;
  parked.delete(look);
  clearTimeout(kept.timer);
  if (!kept.view.ready()) {
    kept.view.close();
    return null;
  }
  Object.assign(kept.handlers, handlers);
  kept.view.adopt(host);
  return kept;
}

/** Hands each picture of the strips to `draw`, by object id, and null once none follow. The last one is
 *  handed on at once. Returns how to let go. */
export interface LiveLights {
  listen(draw: (colours: LiveLightColours | null) => void): () => void;
}

export interface RoomView3DProps {
  config: RoomMapConfig;
  /** Each Hue channel's fixture, by channel index; absent ones draw as bulbs. */
  lampFamilies?: ReadonlyMap<number, LampFamily>;
  /** The saved strips: LED Setup's layout gives the one behind the screen its shape. */
  strips?: readonly SavedStrip[];
  label: string;
  /** The room map's selection, marked in the room. */
  selectedId?: string | null;
  /** Everything selected, when more than one object is: all of them marked, and carried as one. */
  group?: GroupMembers | null;
  zones?: ZoneMarks | null;
  /** Seen from straight above, locked and in a calm light, to place things by. */
  above?: boolean;
  /** Where the plan lies after each frame from above; null while the view is on its way there or back. */
  onFrame?: (frame: AboveFrame | null) => void;
  /** What the marks drawn over the view from above answer a press with. */
  onAim?: (at: PlanPoint, pxPerMetre: number) => Aimed | null;
  /** What is dragged from above beside the pieces: the walls, a box, a new zone. */
  ground?: AboveGround;
  /** The floor plans under the room, drawn from above. */
  floorPlans?: readonly FloorPlan[];
  /** One of them is picked: what stands on it is faded, to see it by. */
  fadedForPlan?: boolean;
  /** From above a piece is carried at once, picked or not: whether this one may be. */
  canCarry?: (objectId: string) => boolean;
  /** Metres between the lines of the grid drawn over it from above; 0 or none while it is not. */
  gridStep?: number;
  /** Space is held: a drag moves the view from above. */
  panning?: boolean;
  /** Pixels at the view's foot that something floats over; the room is fitted above them. */
  bottomInset?: number;
  /** Pixels at the view's head that something floats over (the View/Edit switch). */
  topInset?: number;
  /** Pixels at the view's sides that a panel stands over, or the drawer a template is tried from; the room moves beside it. */
  leftInset?: number;
  rightInset?: number;
  /** Ringed as one of a group is, with nothing picked by it. */
  hintedId?: string | null;
  cameraCommand?: CameraCommand;
  mood?: RoomMood;
  /** The strips that cannot be lit, by object id. */
  unlit?: ReadonlySet<string>;
  /** What the room is edited with, from the face that does. */
  tools?: typeof editTools;
  /** The strips' and the lamps' own colours as they are now, for a face that shows them. */
  live?: LiveLights;
  /** A piece carried to a new place on the floor: its centre there, in the scene frame. False puts it
   *  back, and so does a `config` left as it was. */
  onMovePiece?: MovePiece;
  /** The group carried to a new place, as `onMovePiece` for one. */
  onMoveGroup?: MoveGroup;
  /** The selection is locked, so a drag on it is not a carry. */
  selectedLocked?: boolean;
  /** A right-click on something in the room. */
  onMenu?: (objectId: string, clientX: number, clientY: number) => void;
  /** A click in the room: the object it landed on, or null for empty ground. `additive`: with ⇧, on an object. */
  onPick?: (objectId: string | null, additive?: boolean) => void;
  /** A drawn zone clicked where nothing else was. */
  onPickZone?: ZoneEdit["pick"];
  /** The zone that is the selection let go carried or resized; false or an unchanged `config` puts it back. */
  onChangeZone?: ZoneEdit["change"];
  /** The strip that is the selection, with its squares out to shape it by. */
  shaped?: ShapedStrip | null;
  /** It let go in another shape; false or an unchanged `config` puts it back. */
  onChangeStrip?: (strip: UsbStripPlacement) => boolean;
  /** A square clicked, or dragged and let go: the point it is on, and the strip's last one then. */
  onPickPoint?: (stripId: string, point: number, of: number) => void;
  onHover?: (objectId: string | null, clientX: number, clientY: number) => void;
  /** No view could be drawn — no WebGL context, or the scene failed to build. */
  onFail: (error: unknown) => void;
  /** The room's first frame is on the canvas, or its first after a lost context. */
  onDrawn?: () => void;
  /** The picture went with a lost WebGL context, which may yet come back. */
  onLost?: () => void;
  /** Filled while the view is open, for a library card dragged in from the dock and the zone fields. */
  dropRef?: MutableRefObject<RoomDropTarget | null>;
  /** After each frame drawn: where the selected light or screen stands, null for any other selection. */
  onSpot?: (spot: StandingSpot | null) => void;
  /** After each frame drawn: where any point of the room is on screen, in the view's own px, for what is drawn over it. */
  onProject?: (project: Project) => void;
  /** Which side the camera goes round to as this is picked, in radians from the plan's foot; null where it only comes closer. */
  facesOf?: (objectId: string) => number | null;
  /** Changed with a room it should become piece by piece, as a template does. */
  morphKey?: number;
  /** `config` is a template tried in the room's place: seen whole, and the room as before once it is back. */
  previewing?: boolean;
}

export default function RoomView3D(props: RoomView3DProps) {
  const { config, lampFamilies = NO_FAMILIES, strips = NO_STRIPS, label, selectedId = null, group = null, zones = null, shaped = null, bottomInset = 0, topInset = 0, leftInset = 0, rightInset = 0, hintedId = null, cameraCommand, mood, dropRef, morphKey, above = false, gridStep = 0, floorPlans = NO_PLANS, fadedForPlan = false, unlit = NONE_UNLIT, live, previewing = false } = props;
  const shownMorph = useRef(morphKey);
  // Set in the same batch as the edit a landing makes, so the render that carries its room carries this.
  const [landings, setLandings] = useState(0);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<RoomView | null>(null);
  const lookRef = useRef<((above: boolean) => void) | null>(null);
  // What the open view reads when it asks, so a new callback or value opens nothing again.
  const latest = useRef(props);
  latest.current = props;
  /** For a view opened over this one: a still picture sends no other. */
  const liveNow = useRef<LiveLightColours | null>(null);
  const { t } = useTranslation();
  const snapOn = usePreference("roomMapSnapToObjects");
  const snappingRef = useRef<Snapping>(NO_SNAPPING);
  snappingRef.current = {
    on: snapOn,
    grid: above ? gridStep : 0,
    symmetric: t("roomMap:alignGuide.symmetric"),
    seat: (height) => t("roomMap:alignGuide.seat", { metres: formatNumber(height, 2) }),
    strip: (height, missing) =>
      [
        height === null ? null : t("roomMap:alignGuide.height", { metres: formatNumber(height, 2) }),
        missing === null ? null : t(missing > 0 ? "roomMap:inspector.usbTapeShort" : "roomMap:inspector.usbTapeOver", { metres: formatNumber(Math.abs(missing), 2) }),
      ]
        .filter(Boolean)
        .join(" · "),
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const landing = (taken: boolean) => {
      if (taken) setLandings((n) => n + 1);
      return taken;
    };
    const mine: Handlers = {
      fail: (error) => latest.current.onFail(error),
      pick: (...at) => latest.current.onPick?.(...at),
      move: (...at) => landing(latest.current.onMovePiece?.(...at) ?? false),
      moveGroup: (...by) => landing(latest.current.onMoveGroup?.(...by) ?? false),
      pickZone: (zoneId) => latest.current.onPickZone?.(zoneId),
      changeZone: (...edit) => landing(latest.current.onChangeZone?.(...edit) ?? false),
      changeStrip: (strip) => landing(latest.current.onChangeStrip?.(strip) ?? false),
      pickPoint: (...at) => latest.current.onPickPoint?.(...at),
      hover: (...at) => latest.current.onHover?.(...at),
      menu: (...at) => latest.current.onMenu?.(...at),
      drawn: () => latest.current.onDrawn?.(),
      lost: () => latest.current.onLost?.(),
      slow: () => relieve(),
      snapping: () => snappingRef.current,
      carries: () => latest.current.onMovePiece !== undefined,
      tools: () => latest.current.tools,
      locked: () => latest.current.selectedLocked === true,
      spot: () => latest.current.onSpot,
      frame: () => latest.current.onFrame,
      project: () => latest.current.onProject,
      faces: (objectId) => latest.current.facesOf?.(objectId) ?? null,
      aim: () => latest.current.onAim,
      ground: () => latest.current.ground,
      movable: (objectId) => latest.current.canCarry?.(objectId) ?? false,
      panning: () => latest.current.panning === true,
    };
    const dress = (view: RoomView) => {
      viewRef.current = view;
      view.group(latest.current.group ?? null);
      view.select(latest.current.selectedId ?? null);
      view.zones(latest.current.zones ?? null);
      view.shape(latest.current.shaped ?? null);
      view.plans(latest.current.floorPlans ?? NO_PLANS, latest.current.fadedForPlan === true);
      view.setUnlit(latest.current.unlit ?? NONE_UNLIT);
      if (liveNow.current) view.setLive(liveNow.current);
      if (latest.current.mood) view.setMood(latest.current.mood);
    };
    /** The same for one put in the place of the view on show. */
    const show = (view: RoomView) => {
      dress(view);
      const next = latest.current;
      view.setInsets(next.bottomInset ?? 0, next.topInset ?? 0, next.leftInset, next.rightInset);
      view.show(next.config, { lampFamilies: next.lampFamilies ?? NO_FAMILIES, strips: next.strips ?? NO_STRIPS }, false, next.previewing);
      if (next.dropRef) next.dropRef.current = view;
    };
    // The look on show, and the one asked for.
    let isAbove = latest.current.above === true;
    let wanted = isAbove;
    let current: Kept;
    const kept = unpark(lookFor(isAbove), host, mine);
    if (kept) current = kept;
    else {
      const handlers = { ...mine };
      try {
        current = { look: lookFor(isAbove), view: openRoomView(host, handlers, { above: isAbove, calm: isAbove }), handlers };
      } catch (error) {
        // No second context to be had, and the other look's view, parked, has the one there is: it draws both.
        const only = unpark(isAbove ? "full" : "calm", host, mine);
        if (!only) {
          mine.fail(error);
          return;
        }
        only.look = "full";
        current = only;
      }
    }
    let leaving: Kept | null = null;
    let fading: ReturnType<typeof setTimeout> | undefined;
    dress(current.view);
    // Parked as it was turned up for the calm one, or by the other face.
    current.view.turn(isAbove, current.look === "full");
    // Smoothed edges are fixed when a context is made, so the lean room is a new view: it opens over
    // the one on show, which stays until the new one has drawn.
    const relieve = () => {
      if (lean || leaving) return;
      lean = true;
      stepLivePaceDown();
      console.info("[LumaSync] room 3D: too slow while moving, drawn without glow and shadows from here on");
      const old = current;
      const handlers = {
        ...mine,
        drawn: () => {
          leaving?.view.close();
          leaving = null;
          mine.drawn();
          turn();
        },
      };
      let view: RoomView;
      try {
        view = openRoomView(host, handlers);
      } catch {
        // No second context to be had: the full room goes on, and the next one opened is lean.
        return;
      }
      Object.assign(old.handlers, IDLE);
      leaving = old;
      current = { look: "full", view, handlers };
      show(view);
    };
    /** Fades the other look in over the one on show, which is parked under it. */
    const cross = (up: boolean, done: () => void) => {
      const old = current;
      const settle = () => {
        fading = undefined;
        if (leaving) park(leaving);
        leaving = null;
        done();
      };
      let canvas: Element | null = null;
      const comeIn = () => {
        if (closed) return;
        canvas?.removeAttribute("data-coming");
        fading = setTimeout(settle, prefersReducedMotion() ? 0 : FADE_MS);
      };
      // Set before its first picture: put on the page seen through, it would be there at once.
      const hold = (next: Kept) => {
        canvas = host.lastElementChild;
        canvas?.setAttribute("data-coming", "");
        leaving = old;
        Object.assign(old.handlers, IDLE);
        current = next;
        show(next.view);
        // Under the same point at the same size as the one it comes in over.
        next.view.turn(true, false);
      };
      const next = unpark(lookFor(up), host, mine);
      if (next) {
        hold(next);
        // Its last picture is an old one: the frame asked for now, and then in.
        requestAnimationFrame(() => requestAnimationFrame(comeIn));
        return;
      }
      const handlers: Handlers = {
        ...mine,
        drawn: () => {
          handlers.drawn = mine.drawn;
          mine.drawn();
          comeIn();
        },
      };
      try {
        hold({ look: lookFor(up), view: openRoomView(host, handlers, { above: true, calm: up }), handlers });
      } catch {
        // No second context to be had: the one on show draws both, a calm one without its glow and shadows.
        old.look = "full";
        old.view.turn(up, up, done);
      }
    };
    const turn = () => {
      if (leaving || isAbove === wanted) return;
      const up = wanted;
      isAbove = up;
      const again = () => {
        if (!closed) turn();
      };
      const down = () => {
        if (!closed) current.view.turn(false, false, again);
      };
      if (up && lean) current.view.turn(true, true, again);
      else if (up) current.view.turn(true, false, () => !closed && cross(true, again));
      else if (current.look === "full") down();
      else cross(false, down);
    };
    let closed = false;
    lookRef.current = (up) => {
      wanted = up;
      turn();
    };
    return () => {
      closed = true;
      viewRef.current = null;
      lookRef.current = null;
      clearTimeout(fading);
      latest.current.onSpot?.(null);
      latest.current.onFrame?.(null);
      leaving?.view.close();
      current.view.preview(null);
      park(current);
    };
  }, []);

  useEffect(() => {
    lookRef.current?.(above);
  }, [above]);

  // After the opening effect, so the view it hands out is the one just opened.
  useEffect(() => {
    const view = viewRef.current;
    if (!dropRef || !view) return;
    dropRef.current = view;
    return () => {
      dropRef.current = null;
    };
  }, [dropRef]);

  // Before `show`, which frames a template, and the room after it, by them.
  const shownPreviewing = useRef(previewing);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a template that comes or goes with the same insets is `show`'s alone.
  useEffect(() => {
    viewRef.current?.setInsets(bottomInset, topInset, leftInset, rightInset, previewing !== shownPreviewing.current);
  }, [bottomInset, topInset, leftInset, rightInset]);

  useEffect(() => {
    shownPreviewing.current = previewing;
    const morphing = morphKey !== shownMorph.current;
    shownMorph.current = morphKey;
    viewRef.current?.show(config, { lampFamilies, strips }, morphing, previewing);
  }, [config, lampFamilies, strips, morphKey, previewing]);

  // After `show`: the map may clamp a landing back to where the piece stood, or refuse it, and then no
  // new room comes to draw it there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a landing is the trigger, not a value read.
  useEffect(() => {
    viewRef.current?.landed();
  }, [landings]);

  useEffect(() => {
    viewRef.current?.hint(hintedId);
  }, [hintedId]);

  // A command is a press, not a state: the one standing when the view mounts was for the view before.
  const cameraSeq = useRef(cameraCommand?.seq);
  useEffect(() => {
    if (!cameraCommand || cameraCommand.seq === cameraSeq.current) return;
    cameraSeq.current = cameraCommand.seq;
    viewRef.current?.camera(cameraCommand);
  }, [cameraCommand]);

  useEffect(() => {
    viewRef.current?.setUnlit(unlit);
  }, [unlit]);

  useEffect(
    () =>
      live?.listen((colours) => {
        liveNow.current = colours;
        viewRef.current?.setLive(colours);
      }),
    [live],
  );

  useEffect(() => {
    if (mood) viewRef.current?.setMood(mood);
  }, [mood]);

  // Before the selection, which asks whether it is one of several.
  useEffect(() => {
    viewRef.current?.group(group);
  }, [group]);

  // Its own effect, so a new selection marks the room without building it again.
  useEffect(() => {
    viewRef.current?.select(selectedId);
  }, [selectedId]);

  useEffect(() => {
    viewRef.current?.zones(zones);
  }, [zones]);

  useEffect(() => {
    viewRef.current?.plans(floorPlans, fadedForPlan);
  }, [floorPlans, fadedForPlan]);

  // After `show`: a point is numbered in the strip as that room has it.
  useEffect(() => {
    viewRef.current?.shape(shaped);
  }, [shaped]);

  return <div ref={hostRef} role="img" aria-label={label} className={`absolute inset-0 ${styles.host}`} />;
}
