// A light that is a device now goes where one lies, off the wall it hung on as a lamp, whenever and wherever that was said.
import { isDevice } from "@/features/room-view/model/deviceLooks";
import type { LightId } from "@/shared/contracts/lights";
import { type HueFixture, type LampStructure, type RoomMapConfig, STRUCTURE_LAMP } from "@/shared/contracts/roomMap";

import { brandLampsOf, brandOf, withLooks } from "./brandLamps";
import { putInPlace } from "./deviceSpot";
import { inLamps, withSegments } from "./hueLamps";
import { lightPlaced } from "./placeLight";
import { roomObjectAdapter } from "./roomObjectKinds";

const laidAs = ({ laidAs: said, fixture }: LampStructure) => said ?? (fixture && isDevice(fixture) ? "device" : "lamp");

/** The stored room with each such light in its place, and the very same one where all are. `lookOf`: null while that is
 *  not known, which moves nothing. A place that is locked stays. */
export function settledLights(room: RoomMapConfig, lookOf: (light: LightId) => HueFixture | null): RoomMapConfig {
  let now = room;
  for (const lamp of brandLampsOf(room)) {
    const look = lamp.lightId === undefined ? null : lookOf(lamp.lightId);
    if (look === null || lamp.locked) continue;
    const is = isDevice(look) ? "device" : "lamp";
    if (is === laidAs(lamp)) continue;
    if (is === "device") {
      const shown = inLamps(withLooks(now, lookOf));
      const patch = withSegments(now, { hueChannels: shown.hueChannels.map((light) => (brandOf(light)?.structureId === lamp.id ? putInPlace(shown, light) : light)) });
      now = { ...now, ...patch };
    }
    now = { ...now, structures: now.structures?.map((entry) => (entry.id === lamp.id && (entry as { kind: string }).kind === STRUCTURE_LAMP ? { ...entry, laidAs: is } : entry)) as RoomMapConfig["structures"] };
  }
  // It says as well that it is a row of zones, and was laid out as a strip once.
  for (const { stripId, lightId, locked } of room.usbStrips) {
    const look = lightId === undefined ? null : lookOf(lightId);
    if (lightId === undefined || look === null || !isDevice(look) || locked) continue;
    const ref = { kind: "usb", stripId } as const;
    now = { ...now, ...roomObjectAdapter(ref).remove!(now, ref) };
    if (brandLampsOf(now).some((lamp) => lamp.lightId === lightId)) continue;
    const shown = inLamps(withLooks(now, lookOf));
    const { patch } = lightPlaced(shown, { id: lightId, brand: null, device: null, deviceZones: null }, () => true, { look, said: look });
    now = { ...now, ...withSegments(now, patch) };
  }
  return now;
}
