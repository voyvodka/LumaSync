/**
 * The schedule of the lights: at a time of day, on the days picked, they go off or come on in a scene or a
 * mode. It runs while LumaSync does and never wakes the computer. docs/architecture/light-schedule.md
 *
 * Rust handoff: `src-tauri/src/schedule/`.
 */

import type { LightingOutcome } from "./lightingRuntime";
import type { LightId } from "./lights";

export const LIGHT_SCHEDULE_COMMANDS = {
  GET_LIGHT_SCHEDULE: "get_light_schedule",
} as const;

export const LIGHT_SCHEDULE_EVENTS = {
  /** The payload is a {@link LightScheduleSnapshot}. Sent to the main window when it changes. */
  CHANGED: "light-schedule://changed",
} as const;

/** What happens: one of the user's scenes, Ambilight at the user's own brightness, or the lights go off. A scene has
 *  to be in `ShellState.scenes`: a window that offers the seeded ones saves that list in the same write. */
export type ScheduledLight = { sceneId: string } | { kind: "ambilight" | "off" };

/** ISO: 1 is Monday, 7 is Sunday. */
export type ScheduleDay = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/**
 * One entry of `ShellState.lightSchedule`. One that cannot be read, whose scene is gone, or whose kind this
 * build does not know stays in the list and does nothing. Of two at the same minute the later in the list counts.
 */
export type StoredScheduleEntry = {
  /** A uuid. */
  id: string;
  /** It stays in the list while `false`, and does nothing. */
  on: boolean;
  /** Local time, `HH:MM`, 00:00 to 23:59. One that daylight saving skips runs right after the gap, one it repeats runs once. */
  time: string;
  /** At least one, each once. */
  days: ScheduleDay[];
  /**
   * By `LightRow.id`: these come on and every other light goes off. One that is gone is passed over. Absent, every
   * light there is by then comes on. Not read beside `off`, which is for all of them.
   */
  lights?: LightId[];
} & ScheduledLight;

export interface LightScheduleSnapshot {
  /** Strictly increasing; a listener drops anything older than what it holds. */
  revision: number;
  refused: RefusedScheduleEntry | null;
}

/** The entry that ran last and did not do what it says. It holds until another runs or the list changes. */
export interface RefusedScheduleEntry {
  id: string;
  /** `null`: none of its lights is there any more. */
  why: LightingOutcome | null;
}

/** `ShellState.lightScheduleNote`: Rust's own, which no window reads or writes. */
export interface LightScheduleNote {
  /** Epoch ms. Everything up to then was done or left out. */
  lookedAt?: number;
  /** By `StoredScheduleEntry.id`, when it last came round: the local day, `YYYY-MM-DD`, and the time it had then. */
  ran?: Record<string, { date: string; time: string }>;
  /** What is still to be switched as an app gives the lights back. */
  lights?: Record<LightId, boolean>;
}
