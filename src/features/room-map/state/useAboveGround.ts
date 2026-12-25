import { useMemo, useRef, useSyncExternalStore } from "react";

import type { AboveGrab, AboveGround } from "@/features/room-view/ui/aboveView";
import type { RoomCorner, RoomMapConfig } from "@/shared/contracts/roomMap";
import { resolveRoomFootprint } from "@/shared/contracts/roomMap";

import { pullWall, type RoomWall, roomWalls, type WallLength, type WallPull, wallAt } from "../model/aboveWalls";
import { onPlan, type PlanRect } from "../model/floorPlan";
import { notchAt } from "../model/roomFootprint";
import type { RoomSideResize } from "../model/roomResize";
import { clickedZoneRect, drawnZoneRect, type ZoneRect } from "../model/zoneRect";

/** What the pointer has drawn over the room so far. */
export type AboveSketch =
  | { kind: "box" | "zone"; rect: ZoneRect }
  /** A floor plan carried or pulled by a corner. */
  | { kind: "plan"; rect: PlanRect }
  /** The wall under the pointer or in the hand, and the room as letting go would leave it. */
  | { kind: "walls"; wall: Pick<RoomWall, "a" | "b"> | null; outline: readonly RoomCorner[] | null; lengths: readonly WallLength[] };

export interface SketchBook {
  draw: (sketch: AboveSketch | null) => void;
  read: () => AboveSketch | null;
  follow: (tell: () => void) => () => void;
}

export interface AboveGroundArgs {
  config: Pick<RoomMapConfig, "dimensions" | "footprint">;
  /** A zone is being drawn: the next press draws it, whatever stands there. */
  drawing: ((rect: ZoneRect) => void) | null;
  /** A box dragged over the floor: what it covers is picked. */
  onBox: (box: ZoneRect, additive: boolean) => void;
  /** An outer wall let go somewhere else. */
  onResize: (room: RoomSideResize) => void;
  /** Another outline in the same box: a wall inside it moved, or a notch cut. */
  onReshape: (corners: RoomCorner[]) => void;
  /** The picked floor plan, where it may be moved: it is carried from anywhere on it, whatever stands there. */
  plan: { rect: PlanRect; onHold: (at: PlanRect | null) => void; onMove: (to: PlanRect) => void } | null;
  /** A click on bare floor: true where it was a floor plan's. */
  onFloor: (at: RoomCorner) => boolean;
}

const across = (wall: RoomWall) => (wall.a.y === wall.b.y ? "row-resize" : "col-resize");

const boxOf = (a: RoomCorner, b: RoomCorner): ZoneRect => ({ x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) });

/** What is dragged from straight above beside the pieces. Its steps are drawn over the room and reach the map once,
 *  as it is let go: the room is built again for each change of the map. */
export function useAboveGround(args: AboveGroundArgs): { ground: AboveGround; sketch: SketchBook } {
  const latest = useRef(args);
  latest.current = args;
  return useMemo(() => {
    let drawn: AboveSketch | null = null;
    const followers = new Set<() => void>();
    const draw = (next: AboveSketch | null) => {
      if (drawn === null && next === null) return;
      drawn = next;
      for (const tell of followers) tell();
    };

    const drawZone = (at: RoomCorner): AboveGrab => {
      const { widthMeters: w, depthMeters: d, heightMeters: h } = latest.current.config.dimensions;
      const from = { x: Math.min(Math.max(at.x, 0), w), y: Math.min(Math.max(at.y, 0), d) };
      let rect = clickedZoneRect(from, w, d, h);
      const done = () => {
        draw(null);
        latest.current.drawing?.(rect);
      };
      return {
        cursor: "crosshair",
        move(to) {
          rect = drawnZoneRect(from, to, w, d, h);
          draw({ kind: "zone", rect });
        },
        drop: (commit) => (commit ? done() : draw(null)),
        click: done,
      };
    };

    const dragBox = (from: RoomCorner, additive: boolean): AboveGrab => {
      let rect = boxOf(from, from);
      return {
        cursor: "crosshair",
        move(to) {
          rect = boxOf(from, to);
          draw({ kind: "box", rect });
        },
        drop(commit) {
          draw(null);
          if (commit) latest.current.onBox(rect, additive);
        },
      };
    };

    const wallUnder = (at: RoomCorner, pxPerMetre: number): RoomWall | null => {
      const { config } = latest.current;
      return wallAt(roomWalls(resolveRoomFootprint(config), config.dimensions), at, pxPerMetre);
    };
    // A window lies in its wall and goes nowhere, so there a click is its and a drag the wall's.
    const wallsOwn = (on: string | null | undefined) => on === null || on?.startsWith("window-") === true;

    const dragWall = (wall: RoomWall, from: RoomCorner): AboveGrab => {
      const { config } = latest.current;
      let pull: WallPull | null = null;
      return {
        cursor: across(wall),
        move(to) {
          pull = pullWall(config, wall, from, to);
          draw({ kind: "walls", wall, outline: pull?.outline ?? null, lengths: pull?.lengths ?? [] });
        },
        drop(commit) {
          draw(null);
          if (!commit || !pull) return;
          if (pull.room) latest.current.onResize(pull.room);
          else if (pull.corners) latest.current.onReshape(pull.corners);
        },
      };
    };

    const dragPlan = (from: RoomCorner): AboveGrab | null => {
      const { plan } = latest.current;
      if (!plan || !onPlan(plan.rect, from)) return null;
      let rect = plan.rect;
      return {
        cursor: "grabbing",
        move(to) {
          rect = { ...plan.rect, x: plan.rect.x + to.x - from.x, y: plan.rect.y + to.y - from.y };
          draw({ kind: "plan", rect });
          plan.onHold(rect);
        },
        drop(commit) {
          draw(null);
          plan.onHold(null);
          if (commit) plan.onMove(rect);
        },
      };
    };

    const ground: AboveGround = {
      grab(at, pxPerMetre, additive, on) {
        if (latest.current.drawing) return on === undefined ? drawZone(at) : null;
        if (on === undefined) return dragPlan(at);
        const wall = wallsOwn(on) ? wallUnder(at, pxPerMetre) : null;
        if (wall) return dragWall(wall, at);
        return on === null ? dragBox(at, additive) : null;
      },
      hover(at, pxPerMetre, on) {
        if (at && latest.current.drawing) return "crosshair";
        if (at && on === undefined) return latest.current.plan && onPlan(latest.current.plan.rect, at) ? "grab" : null;
        const wall = at && wallsOwn(on) ? wallUnder(at, pxPerMetre) : null;
        const shown = drawn?.kind === "walls" ? drawn.wall : null;
        if (!wall) draw(null);
        else if (shown?.a !== wall.a) draw({ kind: "walls", wall, outline: null, lengths: [] });
        return wall && across(wall);
      },
      click: (at) => latest.current.onFloor(at),
      twice(at, pxPerMetre, on) {
        const wall = wallsOwn(on) ? wallUnder(at, pxPerMetre) : null;
        if (!wall) return false;
        const { dimensions } = latest.current.config;
        // Only a plain room's: eight corners is the most an outline may have.
        const notched = wall.side && notchAt(resolveRoomFootprint(latest.current.config), dimensions, wall.side, wall.a.y === wall.b.y ? at.x : at.y);
        if (notched) latest.current.onReshape(notched);
        return true;
      },
    };
    const sketch: SketchBook = {
      draw,
      read: () => drawn,
      follow(tell) {
        followers.add(tell);
        return () => followers.delete(tell);
      },
    };
    return { ground, sketch };
  }, []);
}

export const useSketch = (book: SketchBook): AboveSketch | null => useSyncExternalStore(book.follow, book.read);
