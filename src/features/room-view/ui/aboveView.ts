// The view from straight above: the camera locked over the room, the TV wall at the top of the screen, and
// what stands beside the canvas told where the plan lies on it.
import { type OrthographicCamera, Vector3 } from "three";

import type { Aside } from "@/features/room-map/model/makeWay";
import { WALL_THICKNESS } from "./scene/environment";
import type { RoomDimensions, RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { roomToScene } from "../model/roomSpace";
import type { HandleMark } from "./scene/stripHandles";
import type { PlanPoint } from "../model/zoneGesture";

/** What is in the hand, by how far it was taken from where the map has it. */
export interface AboveHeld {
  ids: readonly string[];
  /** Metres on the plan. */
  dx: number;
  dy: number;
  /** Degrees more than it stands turned, about `pivot`. */
  turn: number;
  pivot: PlanPoint;
  /** Metres further the screen goes, which turns with nothing: what keeps a monitor on its turned desk. */
  aside?: PlanPoint;
  /** Where the pictures it goes over would hang, by their own ids. */
  pictures?: Aside;
}

/** Where the plan lies in the view, in its own pixels, as the frame just drawn shows it. */
export interface AboveFrame {
  pxPerMetre: number;
  /** The plan's own corner, where the TV wall meets the left one. */
  x: number;
  y: number;
  /** The view's own, by which what stands at its foot is kept clear of. */
  height?: number;
  held: AboveHeld | null;
  /** The map the room is drawn from: while a key is held it is built again a few times a second, not at each step. */
  drawn?: RoomMapConfig;
  /** A strip as a square being dragged has it. */
  strip: UsbStripPlacement | null;
  /** The squares the picked strip is shaped by, the one on top last: drawn over its mark, which is over the canvas. */
  squares: readonly (PlanPoint & Pick<HandleMark, "hollow" | "picked" | "near">)[];
}

/** What a press there is on, where a mark says so rather than the piece under it. */
export interface Aimed {
  id: string;
  /** Where its mark stands, when that is off its own place: it is carried from there. */
  from?: PlanPoint;
  /** Only where no piece was pressed. */
  under?: boolean;
  /** On the floor before it: a click there is on it, a drag only once it is picked. */
  floor?: boolean;
}

/** Something other than a piece, held from above: each step of the pointer, and how it ends. */
export interface AboveGrab {
  cursor: string;
  move(at: PlanPoint, free: boolean): void;
  /** Let go after it moved, or, not `commit`, put back as it was. */
  drop(commit: boolean): void;
  /** Let go where it was pressed, when that means something of its own; else it is a click on what is there. */
  click?(): void;
}

/** What is pressed and dragged from above besides the pieces: the walls, the box, a zone being drawn, the floor plan.
 *  `on` is what stands at the point, null for nothing; without it, asked before anything there is. */
export interface AboveGround {
  grab(at: PlanPoint, pxPerMetre: number, additive: boolean, on?: string | null): AboveGrab | null;
  /** The cursor there, and null where it has nothing; `at` null as the pointer leaves. */
  hover(at: PlanPoint | null, pxPerMetre: number, on?: string | null): string | null;
  /** A click on bare floor: true where it was answered. */
  click(at: PlanPoint): boolean;
  /** A double-click: true where it was answered. */
  twice(at: PlanPoint, pxPerMetre: number, on: string | null): boolean;
}

/** A picture's place on the floor, in metres from the plan's corner. */
export interface FloorPlanPlace {
  x: number;
  y: number;
  width: number;
  depth: number;
}

/** A floor plan laid under the room, to place it by. */
export interface FloorPlan extends FloorPlanPlace {
  id: string;
  image: HTMLImageElement;
  /** 0 to 1. */
  opacity: number;
}

/** Left round the room and its walls: at the head for the wall's name, at the foot and the sides for a strip's height. */
const PAD_PX = 26;
/** Straight down has no up on the screen; this much toward the room's foot puts the TV wall there. */
const LEAN = 1e-6;

/** Pixels a metre at which the whole room fits what is left free of the view. */
export function wholeRoomScale(view: { width: number; height: number }, insets: { top: number; bottom: number }, dims: RoomDimensions): number {
  const free = view.height - insets.top - insets.bottom;
  const wide = dims.widthMeters + 2 * WALL_THICKNESS;
  const deep = dims.depthMeters + 2 * WALL_THICKNESS;
  return Math.max(1, Math.min((view.width - 2 * PAD_PX) / wide, (free - 2 * PAD_PX) / deep));
}

export function cameraOver(target: Vector3, distance: number): Vector3 {
  return new Vector3(target.x, target.y + distance, target.z + distance * LEAN);
}

const corner = new Vector3();

/** Where the plan's corner is drawn. */
export function planCorner(camera: OrthographicCamera, dims: RoomDimensions, view: { width: number; height: number }): PlanPoint {
  const { x, y, z } = roomToScene(0, 0, 0, dims);
  corner.set(x, y, z).project(camera);
  return { x: ((corner.x + 1) / 2) * view.width, y: ((1 - corner.y) / 2) * view.height };
}
