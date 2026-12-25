import { createStore, useStoreSelector } from "@/shared/lib/store";

import { ensureStripForPort, moveStripToPort } from "../model/usbStripRoster";

/**
 * A strip's place in the room map. Only what the user does writes one, never a launch or a replug, so a setup
 * never gains a strip nobody added (`ui-and-shell.md`, "Devices → USB has one add path").
 */

/** Ports whose room-map placement could not be written, until one is. */
const rosterFailed = createStore<ReadonlySet<string>>(new Set());

function markRoster(portName: string, failed: boolean): void {
  const current = rosterFailed.get();
  if (current.has(portName) === failed) return;
  const next = new Set(current);
  if (failed) next.add(portName);
  else next.delete(portName);
  rosterFailed.set(next);
}

async function written(portName: string, write: Promise<unknown>): Promise<void> {
  try {
    await write;
    markRoster(portName, false);
  } catch (error) {
    console.error("[LumaSync] writing the strip's place in the room map failed:", error);
    markRoster(portName, true);
  }
}

/** A strip that was added on `portName`. With `others` there, a placement without a port is not taken for its. */
export const placeAdded = (portName: string, others: readonly string[]) =>
  written(portName, ensureStripForPort(portName, others[0] ?? null));

/** A strip that was on `from` until now, or on nothing. */
export const placeMoved = (from: string | null, to: string) => written(to, moveStripToPort(from, to));

/** One that is there already: a launch writes none, so it can be missing until the user asks. The port is its own
 *  previous one, since a placement without a port is this strip's when it is the only one. */
export const addToRoomMap = (portName: string) => written(portName, ensureStripForPort(portName, portName));

export function useRosterFailed(portName: string): boolean {
  return useStoreSelector(rosterFailed, (failed) => failed.has(portName));
}
