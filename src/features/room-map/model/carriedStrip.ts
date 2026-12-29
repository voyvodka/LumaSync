// How a device was laid out as a strip before it was one, which its lamp carries (`LampStructure.strip`): it goes with the
// room, and comes back once its light is a strip again.
import { type LampStructure, type RoomMapConfig, STRUCTURE_LAMP, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { brandLampsOf, brandOf, carrying } from "./brandLamps";
import { keepStripInside, roomBoxOf } from "./pieceGeometry";

export const carriedStrip = ({ lightId, strip }: LampStructure): UsbStripPlacement | null =>
  strip && lightId !== undefined && strip.lightId === lightId && [strip.startX, strip.startY, strip.endX, strip.endY].every(Number.isFinite) ? strip : null;

/** The stored room with a changed record of the lamp `id`, or without it. */
export const withLamp = (room: RoomMapConfig, id: string, change: (lamp: LampStructure) => LampStructure | null): RoomMapConfig => ({
  ...room,
  structures: (room.structures as readonly unknown[]).flatMap((entry) => {
    const lamp = entry as LampStructure;
    return lamp?.id === id && lamp.kind === STRUCTURE_LAMP ? (change(lamp) ?? []) : [entry];
  }) as RoomMapConfig["structures"],
});

/** The strip in the place of its lamp; null where it has none to come back, or is locked as it is. */
export function withStripBack(room: RoomMapConfig, lamp: LampStructure): RoomMapConfig | null {
  const strip = carriedStrip(lamp);
  const isKept = lamp.locked || (lamp.laidAs != null && lamp.laidAs !== "device");
  if (!strip || isKept || room.usbStrips.some((one) => one.stripId === strip.stripId || one.lightId === strip.lightId)) return null;
  const { tvAnchor } = room;
  const isBehind = lamp.isStripBacklight && tvAnchor && tvAnchor.backlightStripId === undefined;
  return {
    ...withLamp(room, lamp.id, () => null),
    usbStrips: [...room.usbStrips, keepStripInside(strip, roomBoxOf(room))],
    ...(isBehind && { tvAnchor: { ...tvAnchor, backlightStripId: strip.stripId } }),
  };
}

/** `change`, which keeps the strips in their order, done to the strips that lamps carry as well: in a stored room and in
 *  one as it is shown, whose lamps are among its lights. */
export function alsoCarried(from: RoomMapConfig, change: (from: RoomMapConfig) => Partial<RoomMapConfig>): Partial<RoomMapConfig> {
  const stored = brandLampsOf(from).filter(carriedStrip);
  const shown = from.hueChannels.filter((light) => brandOf(light)?.strip);
  if (stored.length + shown.length === 0) return change(from);
  const laid = from.usbStrips.length;
  const carried = [...stored.map(({ strip }) => strip!), ...shown.map((light) => brandOf(light)!.strip!)];
  const { usbStrips, ...patch } = change({ ...from, usbStrips: [...from.usbStrips, ...carried] });
  if (!usbStrips) return patch;
  const [now, nowShown] = [usbStrips.slice(laid), usbStrips.slice(laid + stored.length)];
  const room = stored.reduce((all, { id }, i) => withLamp(all, id, (lamp) => ({ ...lamp, strip: now[i]! })), { ...from, ...patch });
  const numbers = shown.map(({ channelIndex }) => channelIndex);
  const lit = room.hueChannels.map((light) => (numbers.includes(light.channelIndex) && brandOf(light) ? carrying(light, nowShown[numbers.indexOf(light.channelIndex)]!) : light));
  return { ...patch, ...(stored.length > 0 && { structures: room.structures }), ...(shown.length > 0 && { hueChannels: lit }), ...(laid > 0 && { usbStrips: usbStrips.slice(0, laid) }) };
}
