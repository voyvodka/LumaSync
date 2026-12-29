// A light that is a device now goes where one lies, off the wall it hung on as a lamp, whenever and wherever that was said.
// See docs/architecture/light-looks.md, "Whether it is a device".
import type { Resolved } from "@/features/looks/model/lookFacts";
import { isDevice } from "@/features/room-view/model/deviceLooks";
import type { LightId } from "@/shared/contracts/lights";
import { type LampStructure, type RoomMapConfig, STRUCTURE_LAMP, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { brandLampsOf, brandOf, withLooks } from "./brandLamps";
import { putInPlace } from "./deviceSpot";
import { inLamps, withSegments } from "./hueLamps";
import { lightPlaced } from "./placeLight";
import { roomObjectAdapter } from "./roomObjectKinds";

/** What its place was found for; null for a word of a later build. */
function laidAs({ laidAs: said, fixture }: LampStructure): "lamp" | "device" | null {
  if (said == null) return fixture && isDevice(fixture) ? "device" : "lamp";
  return said === "lamp" || said === "device" ? said : null;
}

const withLamp = (room: RoomMapConfig, id: string, change: (lamp: LampStructure) => LampStructure | null): RoomMapConfig => ({
  ...room,
  structures: (room.structures as readonly unknown[]).flatMap((entry) => {
    const lamp = entry as LampStructure;
    return lamp?.id === id && lamp.kind === STRUCTURE_LAMP ? (change(lamp) ?? []) : [entry];
  }) as RoomMapConfig["structures"],
});

const withStrip = (room: RoomMapConfig, stripId: string, change: (strip: UsbStripPlacement) => UsbStripPlacement): RoomMapConfig => ({
  ...room,
  usbStrips: room.usbStrips.map((strip) => (strip.stripId === stripId ? change(strip) : strip)),
});

/** The stored room with each light in the place of what it is, and the very same one where all are. `looks`: null while
 *  that is not known, which moves nothing. A place that is locked stays, and stays once it is unlocked. */
export function settledLights(room: RoomMapConfig, looks: (light: LightId) => Resolved | null): RoomMapConfig {
  const lookOf = (light: LightId) => looks(light)?.look ?? null;
  let now = room;
  for (const lamp of brandLampsOf(room)) {
    const { id, lightId, locked, strip } = lamp;
    const [resolved, was] = [lightId === undefined ? null : looks(lightId), laidAs(lamp)];
    if (!resolved?.look || was === null) continue;
    // With the pick taken back, only a guess is left, and that makes no device of a strip.
    const is = isDevice(resolved.look) && !(strip && resolved.isGuess) ? "device" : "lamp";
    if (is === was) continue;
    if (!locked && is === "device") {
      const shown = inLamps(withLooks(now, lookOf));
      const patch = withSegments(now, { hueChannels: shown.hueChannels.map((light) => (brandOf(light)?.structureId === id ? putInPlace(shown, light) : light)) });
      now = { ...now, ...patch };
    }
    if (!locked && is === "lamp" && strip && strip.lightId === lightId && !now.usbStrips.some((one) => one.stripId === strip.stripId || one.lightId === lightId)) {
      const { tvAnchor } = now;
      const isBehind = lamp.isStripBacklight && tvAnchor && tvAnchor.backlightStripId === undefined;
      now = { ...withLamp(now, id, () => null), usbStrips: [...now.usbStrips, strip], ...(isBehind && { tvAnchor: { ...tvAnchor, backlightStripId: strip.stripId } }) };
      continue;
    }
    now = withLamp(now, id, (one) => ({ ...one, laidAs: is }));
  }
  for (const strip of room.usbStrips) {
    const { stripId, lightId, locked } = strip;
    const is = lightId === undefined ? null : looks(lightId);
    if (lightId === undefined || !is?.look) continue;
    if (!isDevice(is.look)) {
      // A new pick is a new question.
      if (strip.laidAs === "device") now = withStrip(now, stripId, ({ laidAs: _, ...rest }) => rest);
      continue;
    }
    // Many a strip says no more of itself than that it is something: what is only guessed moves none.
    if (is.isGuess || strip.laidAs != null || brandLampsOf(now).some((lamp) => lamp.lightId === lightId)) continue;
    if (locked) {
      now = withStrip(now, stripId, (one) => ({ ...one, laidAs: "device" }));
      continue;
    }
    const isStripBacklight = now.tvAnchor?.backlightStripId === stripId;
    const ref = { kind: "usb", stripId } as const;
    now = { ...now, ...roomObjectAdapter(ref).remove!(now, ref) };
    const shown = inLamps(withLooks(now, lookOf));
    const lampId = crypto.randomUUID();
    const { patch } = lightPlaced({ ...shown, hueChannels: shown.hueChannels.filter((light) => brandOf(light)?.lightId !== undefined || !brandOf(light)) }, { id: lightId, brand: null, device: null, deviceZones: null }, () => true, { look: is.look, said: is.look }, () => lampId);
    const added = patch.hueChannels!.filter((light) => brandOf(light)?.structureId === lampId);
    now = { ...now, ...withSegments(now, { hueChannels: [...shown.hueChannels, ...added] }) };
    now = withLamp(now, lampId, (one) => ({ ...one, strip, ...(isStripBacklight && { isStripBacklight }) }));
  }
  return now;
}
