// The 3D room. Draws only on a change, and hands back everything — context included — on unmount. The rules it follows are
// in docs/architecture/ui-and-shell.md, "Per-window bundles".
import { carryGroup, groupStep } from "@/features/room-map/model/groupMove";
import { hueToMetres, metresToHue, moveHueChannelToWorld, planMetresToHue } from "@/features/room-map/model/hueChannelPosition";
import { lightHeightMetres, pieceUnder, seatMovedLight, SITTING_METRES } from "@/features/room-map/model/lightSeat";
import type { ZoneMarks } from "@/features/room-map/model/zoneMarks";
import { hueChannelObjectId, parseObjectId, usbStripObjectId } from "@/features/room-map/model/objectId";
import { anchorWallItem, wallFacing } from "@/features/room-map/model/roomStructures";
import { picturesUpTo } from "@/features/room-map/model/wallItems";
import { bottomKeptCenterZ } from "@/features/room-map/model/zoneCube";
import { IS_MAC } from "@/features/room-map/ui/keyCaps";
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

import { type FurniturePlacement, type HueChannelPlacement, type HueZone, type RoomMapConfig, resolveHueFacing, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { SavedStrip } from "@/features/strips/model/placementStrip";

import { LAMP_COLOURS } from "../model/lampColours";
import type { LampFamily } from "../model/lampFamily";
import { DUSK_AT, MOOD_LEVELS as LEVELS, type RoomMood } from "../model/roomMood";
import { needsAccents } from "../model/accentNeed";
import { pressStartsCarry } from "../model/carryIntent";
import { lightPickHalf, type Pickable, type PickKind, pickObject } from "../model/picking";
import { classifyFurniture, type FurnitureModel } from "../model/furnitureModel";
import { pieceNudges } from "../model/pieceNudge";
import { hueChannelScenePoint, roomToScene, tvMountHeight } from "../model/roomSpace";
import { redrawnStrip } from "../model/stripDrag";
import { planMorph } from "../model/templateMorph";
import { GRIP_CURSOR, gripAt, insideRect, moveZoneRect, type PlanPoint, sameRect, sceneToPlan, zoneAtFloor, zoneGrips } from "../model/zoneGesture";
import { usePreference } from "@/features/persistence/preferences";
import { isWindowVisible } from "@/features/shell/windowVisibility";
import { formatNumber } from "@/shared/lib/formatNumber";
import { clamp } from "@/shared/lib/math";
import { prefersReducedMotion } from "@/shared/lib/motion";
import { pressedLetter } from "@/shared/lib/pressedLetter";

import { buildRoomScene, disposeScene, type RoomScene } from "./roomScene";
import type * as Accents from "./scene/accents";
import { type Bloom, createBloom, setRoomCurve } from "./scene/bloom";
import { finishMaterial } from "./scene/finishes";
import { furnitureParts } from "./scene/furniture";
import { firstSurfaceHit } from "./scene/surfaceHit";
import type { LiftedPiece } from "./scene/lift";
import { buildSnapGuides, type SnapGuides3D } from "./scene/snapGuides";
import { PALETTE } from "./scene/palette";
import { block, mergeParts } from "./scene/parts";
import { type Morph, startMorph } from "./scene/morph";
import { type Plumb, PLUMB_FROM, plumbGuide } from "./scene/plumb";
import { floorBand, floorLift } from "./scene/selection";
import { createFrameWatch } from "./frameWatch";
import styles from "./RoomView3D.module.css";
import { createSlidPieces } from "./slidPieces";
import { type StandingSpot, standingSpot } from "./standingSpot";
import { createStripShaping, type ShapedStrip } from "./stripShaping";
import { carryWound, carryWoundGroup, type WoundCarry, type WoundGroup } from "./woundCarry";

/** How the room is drawn. Lean is for a computer that cannot turn the full one: no glow, no fallen
 *  shadows, plain shading, no smoothed edges, fewer pixels on a dense screen, and a little more light
 *  for the haze the glow lent the room. Measured in docs/architecture/room-map.md. */
const FULL = { bloom: true, shadows: true, lambert: false, sharpest: 2, exposure: 1 };
const LEAN: typeof FULL = { bloom: false, shadows: false, lambert: true, sharpest: 1.5, exposure: 1.15 };
// Decided once, by how long frames took while something moved, and kept while the app runs: judged
// again on the lighter drawing, the two would swap back and forth.
let lean = false;

/** What a height stick stands beside. */
const STICKS: ReadonlySet<PickKind> = new Set<PickKind>(["light", "tv", "picture"]);

/** The models few rooms have, once a room has asked for them; null where they could not be fetched. */
let accents: typeof Accents | null | undefined;
let fetching: Promise<void> | null = null;
const fetchAccents = () => {
  fetching ??= import("./scene/accents").then(
    (module) => {
      accents = module;
    },
    (error: unknown) => {
      accents = null;
      console.warn("[LumaSync] room 3D: some models could not be read, the room is drawn without them", error);
    },
  );
  return fetching;
};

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

export interface RoomDropTarget {
  /** The floor under a client point, in the scene frame. */
  floorAt(clientX: number, clientY: number): { x: number; z: number } | null;
  preview(ghost: DropGhost | null): void;
  /** Lets the held card down where it was dropped, then takes it away. */
  settle(): void;
  /** A zone's whole cube held at `zone` without building the room, for the dock's dragged fields; null puts it back. */
  holdZone(zoneId: string, zone: HueZone | null): void;
  /** The same for a light, shown where `channel` would stand; null hides it. */
  holdLight(channelIndex: number, channel: HueChannelPlacement | null): void;
  /** The same for any light, `rise` metres from where it stands. */
  raiseLight(objectId: string, rise: number | null): void;
  /** How far round the room the camera stands (radians from the plan's foot), for keys meant as seen. */
  azimuth(): number;
}

/** What the room is drawn by beside its map. */
interface DrawnBy {
  lampFamilies: ReadonlyMap<number, LampFamily>;
  strips: readonly SavedStrip[];
}

/** Everything selected when it is more than one, each with whether it moves with the rest. */
export type GroupMembers = ReadonlyMap<string, boolean>;

interface RoomView extends RoomDropTarget {
  /** `morph`: the room becomes this one piece by piece, as a template does, instead of at once. */
  show(config: RoomMapConfig, by: DrawnBy, morph?: boolean): void;
  select(objectId: string | null): void;
  group(members: GroupMembers | null): void;
  zones(marks: ZoneMarks | null): void;
  /** Brings out the squares a strip is shaped by; null puts them away. */
  shape(strip: ShapedStrip | null): void;
  /** Called once the room that answers a landing has been handed over: one that changed nothing puts
   *  the piece or zone back. */
  landed(): void;
  /** Pixels at the foot and the head something floats over; the room is fitted between them. */
  setInsets(bottom: number, top: number): void;
  /** The camera's own controls, beside the drag and the wheel. */
  camera(command: CameraCommand["kind"]): void;
  setMood(mood: RoomMood): void;
  /** Whether it can draw: its programs are compiled and it has its context. One that cannot is closed rather than parked. */
  ready(): boolean;
  /** Takes the canvas off the page and stops drawing, keeping the context and the scene. */
  park(): void;
  adopt(host: HTMLElement): void;
  close(): void;
}

/** A press on the view's corner controls, or an arrow key that turns the room; `seq` makes the same press twice two commands. */
export interface CameraCommand {
  kind: "in" | "out" | "reset" | "left" | "right" | "up" | "down";
  seq: number;
}

const ZOOM_STEP = 1.25;
/**
 * Where the camera was, kept for the session: switching to the plan and back reopens the room as
 * it was left instead of from the default corner. For the same room size only.
 */
let sessionCamera: { position: Vector3; target: Vector3; zoom: number; room: string } | null = null;
const roomKey = (config: RoomMapConfig) => `${config.dimensions.widthMeters}x${config.dimensions.depthMeters}`;
const sameRoom = (a: RoomMapConfig, b: RoomMapConfig) => {
  const keys = Object.keys(a) as (keyof RoomMapConfig)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};
export interface Snapping {
  on: boolean;
  symmetric: string;
  seat: (metres: number) => string;
  /** How high a strip's point is while it is raised, and by how much the tape misses its run, or less than 0 is over. */
  strip: (height: number | null, missing: number | null) => string;
}
const NO_SNAPPING: Snapping = { on: false, symmetric: "", seat: () => "", strip: () => "" };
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
/** A selected strip coming through the screen. */
const THROUGH_MS = 120;
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const DOLLY_MS = 760;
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
/** A zone's grip is a 10 px mark taken anywhere within a 32 px target, as the plan's. */
const GRIP_HIT_PX = 16;

/** The renderer, camera and controls live as long as the view; a room-map change swaps only the
 *  scene. Throws when no WebGL context can be had. */
function openRoomView(firstHost: HTMLElement, handlers: Handlers): RoomView {
  let host = firstHost;
  const { bloom: glows, shadows, lambert, sharpest, exposure } = lean ? LEAN : FULL;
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
  let bottomInset = 0;
  let topInset = 0;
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
    renderer.toneMappingExposure = exposure;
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
    orbit.minPolarAngle = 0.6;
    orbit.maxPolarAngle = 1.2;
    // A right drag (two fingers on a trackpad with the button) moves what the room turns about, and
    // the wheel zooms toward the pointer: the view is no longer pinned to the room's middle.
    orbit.enablePan = true;
    orbit.screenSpacePanning = true;
    orbit.zoomToCursor = true;
    orbit.minZoom = 0.6;
    orbit.maxZoom = 8;
    orbit.enableDamping = !prefersReducedMotion();

    const cornerAt = (current: RoomScene, azimuth: number) => {
      const distance = current.radius * 4;
      return new Vector3(
        current.target.x + distance * Math.sin(POLAR) * Math.sin(azimuth),
        current.target.y + distance * Math.cos(POLAR),
        current.target.z + distance * Math.sin(POLAR) * Math.cos(azimuth),
      );
    };
    const placeCamera = (current: RoomScene, azimuth: number) => {
      camera.position.copy(cornerAt(current, azimuth));
      camera.lookAt(current.target);
    };
    const direction = new Vector3();
    let lastCut = 0;
    // Without `now` (a room just built) the walls take their heights at once.
    const cut = (current: RoomScene, now?: number) => {
      direction.subVectors(camera.position, current.target).setY(0).normalize();
      // Idle frames between two moves count as one frame, so a wall starting to move eases from where it stood.
      const dt = now === undefined || prefersReducedMotion() ? Number.POSITIVE_INFINITY : lastCut === 0 ? 1000 / 60 : Math.min(now - lastCut, 1000 / 30);
      if (current.cutWalls(direction, dt) && shadows) renderer.shadowMap.needsUpdate = true;
      lastCut = current.settling() && now !== undefined ? now : 0;
    };

    let ready = false;
    let shown = false;
    let lost = false;
    const watch = lean ? null : createFrameWatch();
    let slow = false;
    /** The dock's fields hold a light or a zone in this scene, which another view would know nothing of. */
    let lent = false;
    let drewAt = 0;
    // At rest, with nothing in the hand and the camera not lent to a light it has to come back from.
    const lighten = () => {
      if (slow && !closed && !away && frame === 0 && !press && !handling && !carry && !zoneDrag && !shaping.held() && !lent && !home) handlers.slow();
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
    const draw = (now: number) => {
      frame = 0;
      if (!room || lost) return;
      // By the time gone, since three damps by the frame: at ten a second a turn let go drifted on for ten seconds.
      orbit.dampingFactor = 1 - (1 - DAMPING) ** Math.max(1, Math.min(now - drewAt, MAX_DAMPED_MS) / (1000 / 60));
      drewAt = now;
      // Damping moves the camera a little on every update; keep drawing only while it does.
      const moving = orbit.update();
      cut(room, performance.now());
      pixelsPerMetre = host.clientHeight / ((camera.top - camera.bottom) / camera.zoom);
      room.setPixelsPerMetre(pixelsPerMetre);
      room.faceCamera(camera.quaternion, camera);
      shaping.frame(pixelsPerMetre);
      if (carry?.guides) {
        carry.guides.setPixelsPerMetre(pixelsPerMetre);
        carry.guides.orient(camera.quaternion);
      }
      if (bloom) bloom.render(room.scene, camera);
      else renderer.render(room.scene, camera);
      shaping.drawOver(renderer);
      disposeReplaced();
      handlers.spot()?.(spotOf(selected));
      if (!shown) {
        shown = true;
        host.setAttribute("data-ready", "");
        handlers.drawn();
      }
      if (moving || room.settling()) request();
      if (watch) timeFrame(now);
    };
    /** Where a light or the screen stands on screen; null for anything else, and for one in the hand. */
    const spotOf = (objectId: string | null) => {
      if (objectId === null || carry || !room || !builtConfig) return null;
      const item = room.pickables.find((p) => p.id === objectId && STICKS.has(p.kind));
      const stage = { width: host.clientWidth, height: host.clientHeight };
      return item ? standingSpot(item, camera, stage, builtConfig.dimensions.heightMeters, slid.of(objectId)) : null;
    };
    let away = false;
    const lend = (holds: boolean, changed: boolean) => {
      lent = holds;
      if (changed) request();
      lighten();
    };
    const request = () => {
      if (ready && frame === 0 && !closed && !away) frame = requestAnimationFrame(draw);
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
    const views = new Map<string, { position: Vector3; target: Vector3; zoom: number }>();
    const moodNow = { colour: new Color(LAMP_COLOURS[0]), level: 1, ambient: 1, strip: 1, daylight: DUSK_AT };
    let stopMood = () => {};
    let moodTarget: RoomMood | null = null;
    let paletteNow: readonly number[] | undefined;
    const paintMood = () => room?.setMood(moodNow.colour.getHex(), moodNow, paletteNow);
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
      if (shownRoom) {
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
    let steering = false;
    const moveCamera = (to: { zoom: number; target?: Vector3; position?: Vector3 }, ms = CAMERA_MOVE_MS, ease = easeOut) => {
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
        return;
      }
      stopMove = play(ms, (t) => apply(ease(t)));
    };

    // Only a real turn or zoom forgets the way back: `start` also comes with a plain click.
    let home: { zoom: number; target: Vector3; position: Vector3 } | null = null;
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
      if (!room || objectId === previous) return;
      // Added to a group, a light is one of several: the camera stays on them all.
      if (group && objectId !== null) return;
      // A strip to be shaped is a piece to be carried: come close to, the door its run goes round was off the picture.
      const item = objectId ? room.pickables.find((p) => p.id === objectId && STICKS.has(p.kind) && !(p.line && handlers.carries())) : undefined;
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
      const zoom = Math.min(Math.max(home.zoom * DOLLY_ZOOM, camera.zoom), orbit.maxZoom);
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
      angle: number;
      rises: boolean;
      fromY: number;
      halfY: number;
      rise: number;
      /** The pointer's height over the piece's centre when ⇧ went down; null while it slides. */
      grip: number | null;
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
    /** What a press there would carry: the picked one, even behind something nearer; or any of its group that shows. */
    const carriedAt = (ray: Ray): Pickable | undefined => {
      if (!room || !handlers.carries()) return undefined;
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
      if (!insideRect(rect, from) || pickObject(ray, room.pickables, lightPickHalf(pixelsPerMetre)) !== null) return null;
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
    // While a piece of furniture is carried, the wheel or R turns it in 15° steps (⇧R in 90°);
    // the TV and the lights keep the axes they have.
    const turnCarry = (by: number, free: boolean) => {
      if (!carry || carry.kind !== "furniture" || carry.from) return;
      if (!carry.tried) lift(carry);
      carry.turn = (((carry.turn + by) % 360) + 360) % 360;
      carry.moved = true;
      carry.ghost.visible = true;
      carry.ghost.rotation.y = -(carry.angle + (carry.turn * Math.PI) / 180);
      // A turned piece covers another box: what it was caught on no longer lines up.
      placeCarry(carry, free);
      follow(carry);
      request();
    };
    on(
      "wheel",
      (event) => {
        if (!carry) return;
        event.preventDefault();
        turnCarry(event.deltaY > 0 ? 15 : -15, event.altKey);
      },
      { passive: false },
    );
    // Ahead of the editor's own keys, whose R turned the stored piece too and so rebuilt the room under the carry.
    window.addEventListener(
      "keydown",
      (event) => {
        const turns = carry && pressedLetter(event) === "r";
        if (!turns && (event.key !== "Escape" || (!carry && !zoneDrag && !shaping.held()))) return;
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
        dropPoint(false);
      },
      { signal: listening.signal, capture: true },
    );
    on(
      "pointerdown",
      (event) => {
        // A second finger, while the first one holds a square.
        if (shaping.held()) return;
        // A Mac's Ctrl+click is its right-click, and comes as the left button; its drag moves the view too.
        const aside = event.button === 2 || (IS_MAC && event.button === 0 && event.ctrlKey);
        press = event.button === 0 && !aside ? { x: event.clientX, y: event.clientY, id: event.pointerId } : null;
        asidePress = aside ? { x: event.clientX, y: event.clientY } : null;
        handlers.hover(null, 0, 0);
        if (!press || !room) return;
        endMorph();
        settleNow();
        if (!room) return;
        if (handlers.carries() && shaping.press({ x: event.clientX, y: event.clientY }, rayAt(event.clientX, event.clientY), event.pointerType === "touch")) {
          orbit.enabled = false;
          stopMove();
          canvas.setPointerCapture(event.pointerId);
          request();
          return;
        }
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
        const ray = rayAt(event.clientX, event.clientY);
        // The selected one is carried when the press lands on it, even behind something nearer:
        // the TV's backlight strip covers the TV and took every press on it.
        const item = carriedAt(ray);
        if (!item) return;
        const id = item.id;
        // Dragged across the level it stands at, so a pendant follows the pointer, not the floor below it.
        floor.constant = -item.centre.y;
        if (!ray.intersectPlane(floor, onFloor)) return;
        const [hx, hy, hz] = item.half;
        const ghost = new LineSegments(carryFrame(hx, hy, hz), new LineBasicMaterial({ color: CARRY_COLOUR }));
        ghost.position.set(item.centre.x, Math.max(item.centre.y, 0.025), item.centre.z);
        ghost.rotation.y = -item.angle;
        // Over the guides, which draw through the room: the line ran straight into a light's small box.
        ghost.renderOrder = 14;
        ghost.visible = false;
        const rises = item.rises === true && !group;
        const plumb =
          item.kind === "light" && (rises || item.centre.y - hy >= PLUMB_FROM) ? plumbGuide(item.centre.y - hy, CARRY_COLOUR) : null;
        if (plumb) {
          plumb.group.visible = item.centre.y - hy >= PLUMB_FROM;
          plumb.group.position.y = -ghost.position.y;
          ghost.add(plumb.group);
        }
        room.scene.add(ghost);
        const guides = builtConfig ? buildSnapGuides(builtConfig.dimensions) : null;
        if (guides) room.scene.add(guides.group);
        const strip = item.line && item.outline ? builtConfig?.usbStrips.find((s) => usbStripObjectId(s.stripId) === id) : undefined;
        carry = {
          id,
          kind: item.kind,
          dx: item.centre.x - onFloor.x,
          dz: item.centre.z - onFloor.z,
          storedDx: (item.stored?.x ?? item.centre.x) - item.centre.x,
          storedDz: (item.stored?.z ?? item.centre.z) - item.centre.z,
          ghost,
          plumb,
          lifted: null,
          wound: builtConfig && strip ? carryWound(room, builtConfig, id, strip) : null,
          poles: null,
          tried: false,
          moved: false,
          turn: 0,
          angle: item.angle,
          rises,
          fromY: item.centre.y,
          halfY: hy,
          rise: 0,
          grip: null,
          foot: { w: hx * 2, d: hz * 2 },
          guides,
          hold: {},
          storedY: item.kind === "light" && item.stored ? item.stored.y : null,
          seat: 0,
          snapped: { guides: [], mirror: false },
          from: group && { x: item.centre.x, z: item.centre.z },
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
        if (shaping.held()) {
          if (!press || event.pointerId !== press.id) return;
          if (!shapingMoved && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP_PX) return;
          shapingMoved = true;
          shaping.move(rayAt(event.clientX, event.clientY), event.shiftKey, event.altKey);
          canvas.style.cursor = event.shiftKey ? "ns-resize" : "grabbing";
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
          const lit = room.pickables.filter((p) => p.kind === "light" || p.kind === "tv");
          handlers.hover(pickObject(ray, lit, lightPickHalf(pixelsPerMetre)), event.clientX, event.clientY);
          if (!handlers.carries()) return;
          // The selected piece says it can be picked up; nothing else changes the cursor.
          const zone = zoneMarks?.held ? zoneUnder(event.clientX, event.clientY) : null;
          canvas.style.cursor = zone ? (zone.handle ? GRIP_CURSOR[zone.handle] : "grab") : carriedAt(ray) ? "grab" : "";
          return;
        }
        if (zoneDrag && press) {
          if (!zoneDrag.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= CLICK_SLOP_PX) return;
          const ray = rayAt(event.clientX, event.clientY);
          const rising = zoneDrag.handle === null && event.shiftKey;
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
        if (carry.rises && event.shiftKey) {
          if (!raise(carry, ray)) return;
          showCarry(carry);
        } else {
          if (!ray.intersectPlane(floor, onFloor)) return;
          if (carry.grip !== null) {
            carry.grip = null;
            carry.dx = carry.ghost.position.x - onFloor.x;
            carry.dz = carry.ghost.position.z - onFloor.z;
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
      const turned = c.kind === "furniture" ? (c.angle * 180) / Math.PI + c.turn : 0;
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
      // The screen's box is its glass, not the footprint the plan stores: only its side-to-side holds.
      const guides = c.kind === "tv" ? result.guides.filter((g) => g.axis === "x") : result.guides;
      c.hold = c.kind === "tv" ? { ...(result.hold.x ? { x: result.hold.x } : {}) } : result.hold;
      if (result.snapX !== null) c.ghost.position.x += result.snapX - dragged.x;
      if (result.snapY !== null && c.kind !== "tv") c.ghost.position.z += result.snapY - dragged.y;
      return { guides, mirror: guides.some((g) => g.kind === "mirror") };
    };
    // A picture stays on a wall, the nearest to where the pointer has it.
    const hang = (c: NonNullable<typeof carry>) => {
      const cfg = builtConfig;
      const { x, z } = c.ghost.position;
      const on = cfg && anchorWallItem({ x: x + cfg.dimensions.widthMeters / 2, y: z + cfg.dimensions.depthMeters / 2, width: c.foot.w }, cfg);
      if (!cfg || !on) return;
      const angle = wallFacing(on);
      const off = on.at + (on.inward * c.foot.d) / 2;
      c.ghost.position.x = (on.alongX ? on.centre : off) - cfg.dimensions.widthMeters / 2;
      c.ghost.position.z = (on.alongX ? off : on.centre) - cfg.dimensions.depthMeters / 2;
      c.ghost.rotation.y = -angle;
      c.turn = ((angle - c.angle) * 180) / Math.PI;
    };
    const placeCarry = (c: NonNullable<typeof carry>, free: boolean) => {
      if (c.kind === "picture") {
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
      if (!model || !("base" in model)) return;
      c.seat = model.base + c.halfY - c.fromY;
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
      floor.constant = -(c.fromY + c.rise);
      standAt(c);
      return true;
    };
    // Lifted on the first move, not the press: a click on the selected piece leaves the scene as built.
    const lift = (c: NonNullable<typeof carry>) => {
      c.tried = true;
      if (!room) return;
      if (c.from) {
        c.poles = builtConfig && carryWoundGroup(room, builtConfig, taken());
        const rest = taken().filter((id) => !c.poles?.ids.has(id));
        const first = rest.includes(c.id) ? c.id : rest[0];
        c.lifted = first === undefined ? null : room.lift(first, true, rest);
        return;
      }
      c.lifted = room.lift(c.id);
      // The mark stays where the piece was built; the frame marks it while it is carried.
      if (c.lifted) {
        room.select(null);
        shaping.hide();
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
          : handlers.move(c.id, c.ghost.position.x + c.storedDx, c.ghost.position.z + c.storedDz, c.turn, riders, raised));
      const putBack = () => {
        if (c.from) shiftGroup(0, 0, c.poles);
        if (!c.lifted && !c.poles && !c.wound?.drawnAnew()) return;
        c.lifted?.restore();
        c.wound?.putBack();
        c.poles?.putBack();
        room?.select(selected);
        shaping.sync();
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
        room?.select(selected);
      } else putBack();
      request();
      return c.moved;
    };
    on(
      "pointerup",
      (event) => {
        if (shaping.held() && event.pointerId !== press?.id) return;
        const start = press;
        const aside = asidePress;
        press = null;
        asidePress = null;
        if (aside) {
          // Released where it was pressed: a right-drag moves the view.
          if (!room || Math.hypot(event.clientX - aside.x, event.clientY - aside.y) > CLICK_SLOP_PX) return;
          const hit = pickObject(rayAt(event.clientX, event.clientY), room.pickables, lightPickHalf(pixelsPerMetre));
          if (hit) handlers.menu(hit, event.clientX, event.clientY);
          return;
        }
        if (dropPoint(true) || dropZone(true) || drop(true)) return;
        if (!start || start.id !== event.pointerId || !room) return;
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP_PX) return;
        const ray = rayAt(event.clientX, event.clientY);
        const hit = pickObject(ray, room.pickables, lightPickHalf(pixelsPerMetre));
        // Under everything: a zone is picked where the press found only its floor.
        const floorAt = hit === null ? groundAt(ray) : null;
        const zoneId = floorAt && builtConfig ? zoneAtFloor(floorAt, builtConfig.zones, zoneMarks, builtConfig.dimensions) : null;
        if (zoneId) handlers.pickZone(zoneId);
        else if (hit && event.shiftKey) handlers.pick(hit, true);
        else handlers.pick(hit);
      },
    );
    on("pointerleave", () => {
      handlers.hover(null, 0, 0);
      hoverSquare(null);
    });
    on(
      "pointercancel",
      (event) => {
        if (shaping.held() && event.pointerId !== press?.id) return;
        press = null;
        asidePress = null;
        drop(false);
        dropZone(false);
        dropPoint(false);
      },
    );
    // A double-click looks at what it lands on: the room turns about that point and comes closer.
    on(
      "dblclick",
      (event) => {
        if (!room) return;
        rayAt(event.clientX, event.clientY);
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
    const shaping = createStripShaping({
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
    });
    closeHooks.push(shaping.dispose);
    const hoverSquare = (at: { x: number; y: number } | null) => {
      if (!handlers.carries()) return null;
      const { over, changed } = shaping.hover(at);
      if (changed) request();
      return over;
    };
    /** True once a square was held, moved or not. */
    const dropPoint = (commit: boolean) => {
      const end = shaping.drop(commit);
      if (!end) return false;
      shapingMoved = false;
      orbit.enabled = true;
      canvas.style.cursor = "";
      if (end.landed) undoLanding = shaping.putBack;
      request();
      return true;
    };

    const fit = () => {
      const { width, height } = host.getBoundingClientRect();
      if (width === 0 || height === 0 || !room) return;
      renderer.setSize(width, height);
      bloom?.setSize(width, height);
      const aspect = width / height;
      // The room fits the part the dock and the face switch leave free and is centred in it: the
      // frustum grows by both insets and the view slides by half their difference.
      const bottom = Math.min(bottomInset, height * 0.4);
      const top = Math.min(topInset, height * 0.2);
      const inset = bottom + top;
      // Framed on the room as seen from the opening corner, not on its whole bounding sphere: the
      // sphere left more than half the width empty; turning far from that corner may crop a corner.
      const extent = (room.radius * 0.92 * height) / (height - inset);
      camera.left = -extent * aspect;
      camera.right = extent * aspect;
      camera.top = extent;
      camera.bottom = -extent;
      if (inset > 0) camera.setViewOffset(width, height, 0, (bottom - top) / 2, width, height);
      else camera.clearViewOffset();
      camera.updateProjectionMatrix();
      request();
    };
    observer = new ResizeObserver(fit);
    observer.observe(host);

    let shownConfig: RoomMapConfig | null = null;
    let shownBy: DrawnBy | null = null;
    let builtConfig: RoomMapConfig | null = null;
    let builtAt = 0;
    const slid = createSlidPieces();
    const markGroup = () => {
      const others = [...(group?.keys() ?? [])].filter((id) => id !== selected);
      const changed = room?.selectGroup(others) ?? false;
      for (const id of others) room?.shiftMark(slid.of(id)?.dx ?? 0, slid.of(id)?.dz ?? 0, id);
      return changed;
    };
    let settle: ReturnType<typeof setTimeout> | null = null;
    let morphNext = false;
    /** The strip drawn anew in the room that stands, which waits to be built again with it. */
    let redrawn: string | null = null;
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
    // Out of the scene before it is disposed: a held card's buffers outlive the room it floats in.
    let detachDrop = () => {};
    const settleLater = () => {
      if (settle !== null) clearTimeout(settle);
      settle = setTimeout(() => {
        settle = null;
        buildShown();
      }, SETTLE_MS);
    };
    closeHooks.push(() => {
      if (settle !== null) clearTimeout(settle);
    });
    // Before a carry lifts from the scene: lifting a slid piece again would copy its emptied spans.
    const settleNow = () => {
      if (settle === null) return;
      clearTimeout(settle);
      settle = null;
      buildShown();
    };
    // Off `show`'s own guard, so a failed deferred build is reported as an immediate one is.
    const buildShown = () => {
      try {
        if (shownConfig && shownBy) build(shownConfig, shownBy);
      } catch (error) {
        handlers.fail(error);
      }
    };
    const show = (config: RoomMapConfig, by: DrawnBy, morphing = false) => {
      if (closed) return;
      // Adopted across a face switch, or an applied preview's copy: rebuilding would cut its morph short.
      const sameBy = by.lampFamilies === shownBy?.lampFamilies && by.strips === shownBy.strips;
      if (shownConfig && sameRoom(config, shownConfig) && sameBy) return;
      undoLanding = null;
      shownConfig = config;
      shownBy = by;
      if (morphing) morphNext = true;
      if (accents === undefined && needsAccents(config)) {
        // The room before stays up meanwhile, and a first one waits, so nothing pops into it.
        void fetchAccents().then(() => {
          if (!closed && shownConfig !== builtConfig) buildShown();
        });
        return;
      }
      if (room && builtConfig && sameBy && !carry && !shaping.held() && !morphNext) {
        const nudges = redrawn === null ? pieceNudges(builtConfig, config) : null;
        // A gliding piece is already lifted out; lifting it again would copy its emptied spans.
        if (nudges) endMorph();
        if (nudges && slid.slide(room, nudges)) {
          shaping.sync();
          redraw();
          settleLater();
          return;
        }
        const strip = nudges || slid.any() ? null : redrawnStrip(builtConfig, config);
        if (strip && (redrawn === null || redrawn === strip.stripId)) {
          endMorph();
          redrawn = strip.stripId;
          room.holdStrip(usbStripObjectId(strip.stripId), strip);
          shaping.sync();
          request();
          settleLater();
          return;
        }
        if (performance.now() - builtAt < REBUILD_GAP_MS) {
          settleLater();
          return;
        }
      }
      build(config, by);
    };
    const build = (config: RoomMapConfig, by: DrawnBy) => {
      if (settle !== null) clearTimeout(settle);
      settle = null;
      const waiting = slid.take();
      endMorph();
      const was = builtConfig;
      const plan = morphNext && room && was && !prefersReducedMotion() ? planMorph(was, config) : null;
      morphNext = false;
      builtConfig = config;
      // Rebuilt by another writer mid-carry: put the piece down first, while its buffers still exist.
      if (carry || zoneDrag || shaping.held()) {
        press = null;
        drop(false);
        dropZone(false);
        dropPoint(false);
      }
      redrawn = null;
      const first = room === null;
      const stood = room?.standing;
      const sameSize = roomKey(config) === shownRoom;
      const leaving: LiftedPiece[] = [];
      if (room) {
        detachDrop();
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
      room = buildRoomScene(config, { shadows, lambert, ...by, accents: accents ?? undefined });
      room.setThrows(editing);
      // Only on opening, or when the room is resized: an edit (a piece carried, a light moved)
      // rebuilds the scene, and taking the target back to the middle threw the view across the room.
      if (first || roomKey(config) !== shownRoom) orbit.target.copy(room.target);
      room.select(selected);
      markGroup();
      room.markZones(zoneMarks);
      shaping.sync();
      paintMood();
      if (first) {
        const kept = sessionCamera;
        if (kept && kept.room === roomKey(config)) {
          camera.position.copy(kept.position);
          orbit.target.copy(kept.target);
          camera.zoom = kept.zoom;
          camera.lookAt(orbit.target);
          camera.updateProjectionMatrix();
        } else {
          placeCamera(room, Math.PI / 4);
        }
        shownRoom = roomKey(config);
      } else if (roomKey(config) !== shownRoom) {
        // Kept from before any dolly to a light, or each return from a template would zoom in further.
        stopMove();
        views.set(shownRoom, home ?? { position: camera.position.clone(), target: orbit.target.clone(), zoom: camera.zoom });
        home = null;
        const back = views.get(roomKey(config));
        if (back) {
          camera.position.copy(back.position);
          orbit.target.copy(back.target);
          camera.zoom = back.zoom;
          camera.updateProjectionMatrix();
        } else {
          placeCamera(room, Math.PI / 4);
        }
        shownRoom = roomKey(config);
      }
      // A new scene's walls stand where the camera already cuts them, rather than easing down on its first frame.
      cut(room);
      // Over a strip's point or a window put higher they grow from where they stood: at once, the view seemed to jump.
      if (stood && sameSize && !plan) room.standFrom(stood);
      if (plan) {
        const current = room;
        for (const lifted of leaving) lifted.rehome(current.scene);
        morph = startMorph(plan, (objectId) => current.lift(objectId, false), leaving, performance.now());
        const step = () => {
          if (!morph || closed) return;
          const running = morph.step(performance.now());
          redraw();
          morphFrame = running ? requestAnimationFrame(step) : 0;
          if (!running) morph = null;
        };
        morphFrame = requestAnimationFrame(step);
      }
      renderer.shadowMap.needsUpdate = shadows;
      builtAt = performance.now();
      if (!first) {
        fit();
        return;
      }
      const begin = async (current: RoomScene) => {
        // Before it can draw: opened over a slower view it already takes the pointer, at the size and camera shown.
        fit();
        await (bloom ? bloom.compile(current.scene, camera) : renderer.compileAsync(current.scene, camera));
        if (closed) return;
        ready = true;
        fit();
      };
      begin(room).catch((error: unknown) => handlers.fail(error));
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
      if (model && "base" in model && accents === undefined) void fetchAccents();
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
      preview: previewDrop,
      settle: settleDrop,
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
      setMood(mood) {
        const same = (m: RoomMood | null) =>
          m !== null &&
          LEVELS.every((key) => m[key] === mood[key]) &&
          m.lamp === mood.lamp &&
          (m.palette ?? []).join() === (mood.palette ?? []).join();
        if (same(moodTarget)) return;
        moodTarget = mood;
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
          paintMood();
          request();
        });
      },
      camera(kind) {
        if (!room) return;
        if (kind === "reset") {
          moveCamera({ zoom: 1, target: room.target.clone(), position: cornerAt(room, Math.PI / 4) });
          return;
        }
        const factor = kind === "in" ? ZOOM_STEP : kind === "out" ? 1 / ZOOM_STEP : 0;
        if (factor > 0) {
          moveCamera({ zoom: clamp(camera.zoom * factor, orbit.minZoom, orbit.maxZoom) });
          return;
        }
        const from = new Spherical().setFromVector3(camera.position.clone().sub(orbit.target));
        from.theta += kind === "right" ? TURN : kind === "left" ? -TURN : 0;
        from.phi = clamp(from.phi + (kind === "down" ? TURN : kind === "up" ? -TURN : 0), orbit.minPolarAngle, orbit.maxPolarAngle);
        moveCamera({ zoom: camera.zoom, position: new Vector3().setFromSpherical(from).add(orbit.target) });
      },
      setInsets(bottom, top) {
        if (bottom === bottomInset && top === topInset) return;
        bottomInset = bottom;
        topInset = top;
        fit();
      },
      select(objectId) {
        const previous = selected;
        selected = objectId;
        const mine = slid.of(objectId);
        room?.shiftMark(mine?.dx ?? 0, mine?.dz ?? 0);
        if (room?.select(objectId) || slid.any()) request();
        if (markGroup()) request();
        // Told the same again, as an adopted view is, it goes on coming in.
        if (objectId !== previous) stopThrough();
        if (objectId !== previous && ready && !prefersReducedMotion() && room?.showThrough(0)) {
          stopThrough = play(THROUGH_MS, (t) => {
            room?.showThrough(t);
            request();
          });
        }
        if (ready) focusOn(objectId, previous);
      },
      group(members) {
        group = members;
        if (markGroup()) request();
      },
      shape(strip) {
        // Another strip picked under the pointer: the square held goes back, and the view turns again.
        if (shaping.held() && strip?.stripId !== shapedId) {
          press = null;
          dropPoint(false);
        }
        shapedId = strip?.stripId;
        shaping.shape(strip);
        request();
      },
      zones(marks) {
        zoneMarks = marks;
        if (room?.markZones(marks)) request();
      },
      landed() {
        const undo = undoLanding;
        undoLanding = null;
        undo?.();
        if (undo) request();
      },
      show(config, by, morphing) {
        try {
          show(config, by, morphing);
        } catch (error) {
          handlers.fail(error);
        }
      },
      azimuth: () => Math.atan2(camera.position.x - orbit.target.x, camera.position.z - orbit.target.z),
      ready: () => ready && !lost,
      park() {
        away = true;
        stopThrowEase();
        press = null;
        drop(false);
        dropZone(false);
        dropPoint(false);
        shaping.shape(null);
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
        host = next;
        host.appendChild(renderer.domElement);
        easeThrows();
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

/** `raised`: ⇧ took the piece up or down by `rise` metres, its centre then `centreY` high. */
export type MovePiece = (
  objectId: string,
  sceneX: number,
  sceneZ: number,
  turnDeg: number,
  riders: readonly string[],
  raised?: { rise: number; centreY: number },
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
  /** The selection is locked: a press on it turns the room, as one on anything else does. */
  locked: () => boolean;
  /** Told where the selection stands after each frame; undefined where nothing stands beside it. */
  spot: () => ((spot: StandingSpot | null) => void) | undefined;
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
  locked: () => false,
  spot: () => undefined,
};
/** A new context, its shaders and the scene paused every face or stage switch; one is kept this long. */
const PARK_MS = 20_000;
let parked: { view: RoomView; handlers: Handlers; timer: ReturnType<typeof setTimeout> } | null = null;

function park(view: RoomView, handlers: Handlers) {
  view.park();
  Object.assign(handlers, IDLE);
  if (parked) {
    clearTimeout(parked.timer);
    parked.view.close();
  }
  if (!isWindowVisible() || !view.ready()) {
    parked = null;
    view.close();
    return;
  }
  const timer = setTimeout(() => {
    if (parked?.view === view) parked = null;
    view.close();
  }, PARK_MS);
  parked = { view, handlers, timer };
}

export function parkedViewReady(): boolean {
  return parked?.view.ready() ?? false;
}

export function __closeParkedRoomViewForTests(): void {
  lean = false;
  accents = undefined;
  fetching = null;
  if (!parked) return;
  clearTimeout(parked.timer);
  parked.view.close();
  parked = null;
}

function unpark(host: HTMLElement, handlers: Handlers): { view: RoomView; handlers: Handlers } | null {
  const kept = parked;
  if (!kept) return null;
  parked = null;
  clearTimeout(kept.timer);
  if (!kept.view.ready()) {
    kept.view.close();
    return null;
  }
  Object.assign(kept.handlers, handlers);
  kept.view.adopt(host);
  return kept;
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
  /** Pixels at the view's foot that something floats over; the room is fitted above them. */
  bottomInset?: number;
  /** Pixels at the view's head that something floats over (the View/Edit switch). */
  topInset?: number;
  cameraCommand?: CameraCommand;
  mood?: RoomMood;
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
  /** Changed with a room it should become piece by piece, as a template does. */
  morphKey?: number;
}

export default function RoomView3D(props: RoomView3DProps) {
  const { config, lampFamilies = NO_FAMILIES, strips = NO_STRIPS, label, selectedId = null, group = null, zones = null, shaped = null, bottomInset = 0, topInset = 0, cameraCommand, mood, dropRef, morphKey } = props;
  const shownMorph = useRef(morphKey);
  // Set in the same batch as the edit a landing makes, so the render that carries its room carries this.
  const [landings, setLandings] = useState(0);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<RoomView | null>(null);
  // What the open view reads when it asks, so a new callback or value opens nothing again.
  const latest = useRef(props);
  latest.current = props;
  const { t } = useTranslation();
  const snapOn = usePreference("roomMapSnapToObjects");
  const snappingRef = useRef<Snapping>(NO_SNAPPING);
  snappingRef.current = {
    on: snapOn,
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
      locked: () => latest.current.selectedLocked === true,
      spot: () => latest.current.onSpot,
    };
    const dress = (view: RoomView) => {
      viewRef.current = view;
      view.group(latest.current.group ?? null);
      view.select(latest.current.selectedId ?? null);
      view.zones(latest.current.zones ?? null);
      view.shape(latest.current.shaped ?? null);
      if (latest.current.mood) view.setMood(latest.current.mood);
    };
    let kept = unpark(host, mine);
    if (!kept) {
      const handlers = { ...mine };
      try {
        kept = { view: openRoomView(host, handlers), handlers };
      } catch (error) {
        mine.fail(error);
        return;
      }
    }
    let current = kept;
    let leaving: RoomView | null = null;
    dress(current.view);
    // Smoothed edges are fixed when a context is made, so the lean room is a new view: it opens over
    // the one on show, which stays until the new one has drawn.
    const relieve = () => {
      if (lean) return;
      lean = true;
      console.info("[LumaSync] room 3D: too slow while moving, drawn without glow and shadows from here on");
      const old = current;
      const handlers = {
        ...mine,
        drawn: () => {
          leaving?.close();
          leaving = null;
          mine.drawn();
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
      leaving = old.view;
      current = { view, handlers };
      dress(view);
      const next = latest.current;
      view.setInsets(next.bottomInset ?? 0, next.topInset ?? 0);
      view.show(next.config, { lampFamilies: next.lampFamilies ?? NO_FAMILIES, strips: next.strips ?? NO_STRIPS });
      if (next.dropRef) next.dropRef.current = view;
    };
    return () => {
      viewRef.current = null;
      latest.current.onSpot?.(null);
      leaving?.close();
      current.view.preview(null);
      park(current.view, current.handlers);
    };
  }, []);

  // After the opening effect, so the view it hands out is the one just opened.
  useEffect(() => {
    const view = viewRef.current;
    if (!dropRef || !view) return;
    dropRef.current = view;
    return () => {
      dropRef.current = null;
    };
  }, [dropRef]);

  useEffect(() => {
    const morphing = morphKey !== shownMorph.current;
    shownMorph.current = morphKey;
    viewRef.current?.show(config, { lampFamilies, strips }, morphing);
  }, [config, lampFamilies, strips, morphKey]);

  // After `show`: the map may clamp a landing back to where the piece stood, or refuse it, and then no
  // new room comes to draw it there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a landing is the trigger, not a value read.
  useEffect(() => {
    viewRef.current?.landed();
  }, [landings]);

  useEffect(() => {
    viewRef.current?.setInsets(bottomInset, topInset);
  }, [bottomInset, topInset]);

  // A command is a press, not a state: the one standing when the view mounts was for the view before.
  const cameraSeq = useRef(cameraCommand?.seq);
  useEffect(() => {
    if (!cameraCommand || cameraCommand.seq === cameraSeq.current) return;
    cameraSeq.current = cameraCommand.seq;
    viewRef.current?.camera(cameraCommand.kind);
  }, [cameraCommand]);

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

  // After `show`: a point is numbered in the strip as that room has it.
  useEffect(() => {
    viewRef.current?.shape(shaped);
  }, [shaped]);

  return <div ref={hostRef} role="img" aria-label={label} className={`absolute inset-0 ${styles.host}`} />;
}
