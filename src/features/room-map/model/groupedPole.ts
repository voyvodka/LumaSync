// A strip on a pole that moves with others. Round a column of the room it cannot go as they do: the first few steps
// would show nothing, so it is put clear of the column at once, and stands there until the others have come as far.
import { resolveStripWrap, type RoomCorner, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { stripExtent } from "./pieceGeometry";
import type { Box } from "./roomGroups";
import { columnAt, offColumn, outOf, type PoleOutline, poleOutline, woundAt } from "./stripWrap";

type Room = Pick<RoomMapConfig, "dimensions" | "footprint" | "structures" | "usbStrips">;

/** Where its group has taken a strip, which is not where it stands while a column is in the way. */
interface Course {
  /** As the group's first step found it, and which others were round its column then. */
  was: UsbStripPlacement;
  beside: string;
  from: RoomCorner;
  at: RoomCorner;
}

/** By the strip a step made, never one it was given: any other edit makes a strip with none, and an undo finds the
 *  course of the strip it brings back. */
const courses = new WeakMap<UsbStripPlacement, Course>();

/** One step of its group. */
export interface GroupedStep {
  dx: number;
  dy: number;
  /** By an arrow, which takes it off a column in one press; under the pointer it leaves as the pointer does. */
  stepped: boolean;
  /** The strips that stay: a column one of those is round is not all this one's. */
  staying: readonly UsbStripPlacement[];
  /** With nobody whose distance it could keep. */
  alone?: boolean;
}

const mm = (v: number) => Math.round(v * 1000) / 1000;
const between = (a: RoomCorner, b: RoomCorner) => Math.hypot(a.x - b.x, a.y - b.y);
const SAME_M = 2e-3;
/** The way off a column is looked for this finely, whatever the step. */
const LEAVE_M = 0.1;

const besideOn = (room: Room, column: string | null, staying: readonly UsbStripPlacement[]) =>
  column === null ? "" : staying.flatMap((strip) => (poleOutline(room, strip)?.column === column ? [strip.stripId] : [])).join();

function courseOf(room: Room, strip: UsbStripPlacement, now: PoleOutline, staying: readonly UsbStripPlacement[]): Course {
  const kept = courses.get(strip);
  const from = kept && poleOutline(room, kept.was);
  // A column put elsewhere since is another place to come back to.
  if (kept && from && between(from, kept.from) < SAME_M) return kept;
  return { was: strip, beside: besideOn(room, now.column, staying), from: { x: now.x, y: now.y }, at: { x: now.x, y: now.y } };
}

/** What a strip on a pole takes of the floor as one of a group: its own pole where the group has it, on a column
 *  too, which stays. Null for one on no pole. */
export function groupedBox(room: Room, strip: UsbStripPlacement): Box | null {
  const now = poleOutline(room, strip);
  if (!now) return null;
  const { at } = courseOf(room, strip, now, []);
  const out = stripExtent(strip);
  return { x0: at.x - out, x1: at.x + out, y0: at.y - out, y1: at.y + out };
}

/** The strip after a step of its group; null where a wall leaves it no way off its column on that side. */
export function groupedStep<T extends UsbStripPlacement>(room: Room, strip: T, step: GroupedStep): T | null {
  const now = poleOutline(room, strip);
  if (!now) return strip;
  const course = courseOf(room, step.alone ? { ...strip } : strip, now, step.staying);
  const home = poleOutline(room, course.was)!;
  const at = { x: mm(course.at.x + step.dx), y: mm(course.at.y + step.dy) };
  // All the way back it is as it was, its turns and its height too.
  if (between(at, course.from) < SAME_M && course.beside === besideOn(room, home.column, step.staying)) return course.was as T;
  const next = step.stepped ? steppedTo(room, strip, now, home, course, at, step) : woundAt(room, strip, at);
  if (!next) return null;
  const made = next === strip ? { ...next } : next;
  courses.set(made, { ...course, at });
  return made;
}

function steppedTo<T extends UsbStripPlacement>(room: Room, strip: T, now: PoleOutline, home: PoleOutline, course: Course, at: RoomCorner, { dx, dy }: GroupedStep): T | null {
  const { diameterMeters } = resolveStripWrap(strip)!;
  const leave = (column: PoleOutline, ...ways: RoomCorner[]): T | null => {
    for (const { x, y } of ways) {
      const far = Math.hypot(x, y);
      const to = far > 0 && offColumn(room, column, diameterMeters, (x / far) * LEAVE_M, (y / far) * LEAVE_M);
      if (to) return woundAt(room, strip, to);
    }
    return null;
  };
  const own = home.column !== null && outOf(home, at) < diameterMeters / 2 - 1e-6;
  const column = own ? home : columnAt(room, at);
  if (!column) return woundAt(room, strip, at);
  const on = now.column === column.column;
  if (own) {
    // Out it goes ahead of the others and waits for them; back it is home before them.
    const away = between(at, home) > between(course.at, home) + 1e-6;
    if (on) return away ? leave(home, { x: at.x - home.x, y: at.y - home.y }, { x: dx, y: dy }) : strip;
    return away ? strip : woundAt(room, strip, at);
  }
  if (on) return leave(column, { x: dx, y: dy });
  // Put clear of it already, or only now come to it.
  return between(now, course.at) > SAME_M ? strip : woundAt(room, strip, at);
}
