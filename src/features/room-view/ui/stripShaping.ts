// The picked strip shaped by its squares: a square dragged across the level it stands at, or up and down
// with ⇧, its tape drawn as it goes. The view owns the pointer and the camera; this owns what is held.
import type { OrthographicCamera, Ray, Vector3 as Point, WebGLRenderer } from "three";

import { usbStripObjectId } from "@/features/room-map/model/objectId";
import { SNAP_ENGAGE_PX, snapReach } from "@/features/room-map/model/snapGeometry";
import { lastPoint, stripTapeGap } from "@/features/room-map/model/stripPath";
import { type RoomMapConfig, stripCentre, type StripPoint, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { roomToScene } from "../model/roomSpace";
import { type GripOnScreen, gripped, gripUnder, type PointMove, raisePoint, sameRun, slidePoint, type StripGrip, stripGrips } from "../model/stripDrag";
import { sceneToPlan } from "../model/zoneGesture";
import type { RoomScene } from "./roomScene";
import type { EditKit } from "./scene/editKit";
import { buildSnapGuides, type SnapGuides3D } from "./scene/snapGuides";
import { buildStripHandles, type HandleMark } from "./scene/stripHandles";

/** The strip whose squares are out, and the point of it that is picked. */
export interface ShapedStrip {
  stripId: string;
  point: number | null;
}

/** A square is taken anywhere within a 32 px target, a finger's within 44. */
const HIT_PX = 16;
const TOUCH_HIT_PX = 22;
/** Under this on screen a leg has no square in its middle: with one, no tape was left to carry the strip by. */
const LEG_MIN_PX = 96;

export interface ShapingDeps {
  camera: OrthographicCamera;
  canvas: HTMLCanvasElement;
  room: () => RoomScene | null;
  /** The room as it is shown: a strip redrawn in place is ahead of the one that was built. */
  config: () => RoomMapConfig | null;
  /** Where the ray meets the level `y`, or the upright plane through `at` that faces the camera. */
  onLevel: (ray: Ray, y: number) => { x: number; z: number } | null;
  onUpright: (ray: Ray, at: Point) => number | null;
  metresPerPx: (at: Point) => number;
  snaps: () => boolean;
  /** What the tag beside the square says: how high it is where it is being raised, and what the tape is short of or over. */
  tag: (height: number | null, missing: number | null) => string;
  land: (strip: UsbStripPlacement) => boolean;
  pick: (stripId: string, point: number, of: number) => void;
}

interface Held {
  id: string;
  /** As it was, and as the drag found it: with the corner drawn out of a leg. */
  before: UsbStripPlacement;
  from: UsbStripPlacement;
  point: number;
  /** The point a click goes on to; null for the middle of a leg, where a click does nothing. */
  click: number | null;
  now: PointMove | null;
  /** Where the point stood when ⇧ last went down or up, and how far off it the pointer then was: each way
   *  goes on from where the other left it. */
  anchor: StripPoint;
  grip: { rising: boolean; x: number; y: number };
  /** The pointer as it last was: what it moves by in the one step in which ⇧ changes counts too. */
  last: Ray;
  /** Its height is its own from the first ⇧ on. */
  raised: boolean;
  guides: SnapGuides3D;
}

export interface StripShaping {
  /** Brings out the squares of a strip, or puts them away. The one held is let go first when it is another's. */
  shape(of: ShapedStrip | null): void;
  /** Reads the strip again from the room now shown. */
  sync(): void;
  /** Puts the squares out of sight while the whole strip is carried. */
  hide(): void;
  press(at: { x: number; y: number }, ray: Ray, touch: boolean): boolean;
  /** What the square under the pointer is on, if any, and whether that has to be drawn. */
  hover(at: { x: number; y: number } | null): { over: StripGrip["kind"] | null; changed: boolean };
  move(ray: Ray, rising: boolean, free: boolean): void;
  /** Ends the drag; `landed` where its strip was taken, and stays drawn until the room has it. Null with nothing held. */
  drop(commit: boolean): { moved: boolean; landed: boolean } | null;
  /** Draws the strip as the room has it again. */
  putBack(): void;
  held(): boolean;
  /** The strip as the square in the hand has it. */
  now(): UsbStripPlacement | null;
  /** What faces the camera in the room, before it is drawn. */
  frame(pixelsPerMetre: number): void;
  /** The squares, over the drawn room; not themselves where the view hands them on instead. */
  drawOver(renderer: WebGLRenderer, squares: boolean): void;
  /** Them as they are out now, the one on top last. */
  squares(): readonly HandleMark[];
  dispose(): void;
}

export function createStripShaping(kit: EditKit, deps: ShapingDeps): StripShaping {
  const { Quaternion, Vector3 } = kit.three;
  const { camera, canvas } = deps;
  const handles = buildStripHandles(kit);
  let shaped: ShapedStrip | null = null;
  let held: Held | null = null;
  let near: string | null = null;
  let ppm = 0;
  const seenFrom = new Quaternion();
  const spot = new Vector3();
  let out: readonly HandleMark[] = [];
  const bringOut = (marks: readonly HandleMark[]) => {
    out = marks;
    handles.show(marks);
  };
  const keyOf = (grip: StripGrip) => `${grip.kind}${grip.index}`;

  const stripNow = (): UsbStripPlacement | undefined => (shaped ? deps.config()?.usbStrips.find((s) => s.stripId === shaped?.stripId) : undefined);

  const onScreen = (config: RoomMapConfig, strip: UsbStripPlacement): GripOnScreen[] => {
    const box = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    const seen = stripGrips(config, strip).map((grip) => {
      const { x, y, z } = roomToScene(grip.at.x, grip.at.y, grip.at.z, config.dimensions);
      spot.set(x, y, z).project(camera);
      return { grip, x: box.left + ((spot.x + 1) / 2) * box.width, y: box.top + ((1 - spot.y) / 2) * box.height };
    });
    const point = (index: number) => seen.find((g) => g.grip.kind === "point" && g.grip.index === index)!;
    return seen.filter(({ grip }) => {
      if (grip.kind === "point") return true;
      const [a, b] = [point(grip.index), point(grip.index + 1)];
      return Math.hypot(a.x - b.x, a.y - b.y) >= LEG_MIN_PX;
    });
  };

  const draw = () => {
    const config = deps.config();
    const strip = held?.now?.strip ?? stripNow();
    if (!config || !strip) {
      bringOut([]);
      return;
    }
    // A square pressed is picked at once; the middle of a leg only once a corner has come out of it.
    const picked = held ? (held.now || held.click !== null ? held.point : null) : (shaped?.point ?? null);
    // Once one moves, a corner out of another leg is not to be had.
    const grips = onScreen(config, strip).filter(({ grip }) => !held?.now || grip.kind === "point");
    const marks = grips.map(({ grip }): HandleMark & { order: number } => {
      const isPicked = grip.kind === "point" && grip.index === picked;
      return {
        at: roomToScene(grip.at.x, grip.at.y, grip.at.z, config.dimensions),
        hollow: grip.kind === "leg",
        picked: isPicked,
        near: !held?.now && near === keyOf(grip),
        order: grip.kind === "leg" ? 0 : isPicked ? 2 : 1,
      };
    });
    bringOut(marks.sort((a, b) => a.order - b.order));
  };

  const scenePoint = ({ x, y, z }: StripPoint, config: RoomMapConfig) => {
    const at = roomToScene(x, y, z, config.dimensions);
    return spot.set(at.x, at.y, at.z);
  };

  const offLevel = (ray: Ray, at: StripPoint, config: RoomMapConfig) => {
    const hit = deps.onLevel(ray, at.z);
    const p = hit && sceneToPlan(hit.x, hit.z, config.dimensions);
    return p ? { x: p.x - at.x, y: p.y - at.y } : { x: 0, y: 0 };
  };

  const under = (at: { x: number; y: number }, reach: number) => {
    const config = deps.config();
    const strip = stripNow();
    return config && strip && handles.shown() ? gripUnder(onScreen(config, strip), at, reach, strip, shaped?.point ?? null) : null;
  };

  const putBack = () => {
    if (shaped) deps.room()?.holdStrip(usbStripObjectId(shaped.stripId), null);
    draw();
  };

  return {
    shape(of) {
      shaped = of;
      near = null;
      if (!held) draw();
    },
    sync() {
      if (!held) draw();
    },
    hide: () => bringOut([]),
    press(at, ray, touch) {
      const config = deps.config();
      const room = deps.room();
      const before = stripNow();
      const found = under(at, touch ? TOUCH_HIT_PX : HIT_PX);
      const taken = before && found && gripped(before, found.grip);
      if (!config || !room || !before || !found || !taken) return false;
      const guides = buildSnapGuides(kit, config.dimensions);
      handles.over.add(guides.group);
      held = {
        id: usbStripObjectId(before.stripId),
        before,
        from: taken.strip,
        point: taken.point,
        click: found.grip.kind === "point" ? (found.next ?? taken.point) : null,
        now: null,
        anchor: found.grip.at,
        grip: { rising: false, ...offLevel(ray, found.grip.at, config) },
        last: ray.clone(),
        raised: false,
        guides,
      };
      near = keyOf(found.grip);
      draw();
      return true;
    },
    hover(at) {
      const found = at && !held ? under(at, HIT_PX) : null;
      const next = found ? keyOf(found.grip) : null;
      const changed = next !== near && !held;
      if (changed) {
        near = next;
        draw();
      }
      return { over: found?.grip.kind ?? null, changed };
    },
    move(ray, rising, free) {
      const config = deps.config();
      if (!held || !config) return;
      const { from, point } = held;
      if (held.grip.rising !== rising) {
        held.anchor = held.now?.at ?? held.anchor;
        const up = rising ? deps.onUpright(held.last, scenePoint(held.anchor, config)) : null;
        if (rising && up === null) return;
        held.grip = up === null ? { rising, ...offLevel(held.last, held.anchor, config) } : { rising, x: 0, y: up - held.anchor.z };
      }
      held.last.copy(ray);
      const { anchor, grip } = held;
      const reach = free || !deps.snaps() ? 0 : snapReach(SNAP_ENGAGE_PX, deps.metresPerPx(scenePoint(anchor, config)));
      if (rising) {
        const up = deps.onUpright(ray, scenePoint(anchor, config));
        if (up === null) return;
        held.raised = true;
        held.now = raisePoint(config, from, point, { ...anchor, z: up - grip.y }, reach);
      } else {
        const hit = deps.onLevel(ray, anchor.z);
        if (!hit) return;
        const p = sceneToPlan(hit.x, hit.z, config.dimensions);
        held.now = slidePoint(config, from, point, { x: p.x - grip.x, y: p.y - grip.y, ...(held.raised && { z: anchor.z }) }, reach);
      }
      const { strip, at: placed, guides } = held.now;
      deps.room()?.holdStrip(held.id, strip);
      const gap = stripTapeGap(config, strip);
      const text = deps.tag(rising ? placed.z : null, gap?.missing ?? null);
      const seat = roomToScene(placed.x, placed.y, placed.z, config.dimensions);
      held.guides.show(guides, placed.z, text ? { text, x: seat.x, z: seat.z, under: stripCentre(strip).y < placed.y } : null);
      draw();
    },
    drop(commit) {
      if (!held) return null;
      const { before, now, click, point } = held;
      const config = deps.config();
      held = endHeld(held);
      near = null;
      if (!now) {
        if (commit && click !== null) deps.pick(before.stripId, click, lastPoint(before));
        draw();
        return { moved: false, landed: false };
      }
      const landed = commit && config !== null && !sameRun(config, before, now.strip) && deps.land(now.strip);
      if (landed) deps.pick(before.stripId, point, lastPoint(now.strip));
      else putBack();
      return { moved: true, landed };
    },
    putBack,
    held: () => held !== null,
    now: () => held?.now?.strip ?? null,
    frame(pixelsPerMetre) {
      held?.guides.setPixelsPerMetre(pixelsPerMetre);
      held?.guides.orient(camera.quaternion);
      // Which legs have room for a square follows the zoom and the turn.
      if (pixelsPerMetre !== ppm || !seenFrom.equals(camera.quaternion)) {
        ppm = pixelsPerMetre;
        seenFrom.copy(camera.quaternion);
        if (handles.shown()) draw();
      }
    },
    drawOver: (renderer, own) => handles.draw(renderer, camera, ppm, own),
    squares: () => out,
    dispose() {
      if (held) held = endHeld(held);
      handles.dispose();
    },
  };
}

function endHeld(held: Held): null {
  held.guides.group.removeFromParent();
  held.guides.dispose();
  return null;
}
