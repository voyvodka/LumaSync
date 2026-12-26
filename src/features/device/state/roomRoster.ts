import type { LightId } from "@/shared/contracts/lights";
import { createStore, useStoreSelector } from "@/shared/lib/store";

import { ensureStripForPort, moveStripOffPort, moveStripToPort } from "../model/usbStripRoster";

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

/** A strip that was added on `portName`. `alone`: it is the one strip light, so a placement without a port is its. */
export const placeAdded = (portName: string, alone: boolean) => written(portName, ensureStripForPort(portName, alone));

/** A strip that was on `from` until now, or on nothing. */
export const placeMoved = (from: string | null, to: string, alone: boolean) => written(to, moveStripToPort(from, to, alone));

/** A strip that was on `from` until now, and is on the network. */
export const placeOffPort = (from: string, id: LightId) =>
  moveStripOffPort(from, id).catch((error: unknown) => console.error("[LumaSync] writing the strip's place in the room map failed:", error));

/** One that is there already: a launch writes none, so it can be missing until the user asks. A placement without a
 *  port is this strip's when it is the only one. */
export const addToRoomMap = (portName: string) => written(portName, ensureStripForPort(portName, true));

export function useRosterFailed(portName: string): boolean {
  return useStoreSelector(rosterFailed, (failed) => failed.has(portName));
}
