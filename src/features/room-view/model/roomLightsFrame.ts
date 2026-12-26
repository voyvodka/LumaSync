import type { LightId } from "@/shared/contracts/lights";
import { TWIN_FRAME } from "@/shared/contracts/preview";
import type { RoomLightsLayout } from "@/shared/contracts/roomLights";

/** The lights' colours as a screen shows them, three bytes for each. */
export interface RoomColours {
  /** By light, in the order of the strip. */
  strips: ReadonlyMap<LightId, Uint8Array>;
  /** By entertainment channel: a lamp of several zones has one for each. */
  lamps: ReadonlyMap<number, Uint8Array>;
}

/** The layout a frame was cut for, or `null` for what is no frame. */
export function frameRevision(buffer: ArrayBuffer): number | null {
  return buffer.byteLength < TWIN_FRAME.HEADER_BYTES ? null : new DataView(buffer).getUint32(TWIN_FRAME.REVISION_OFFSET, true);
}

/** The colours of a frame by light, or `null` for one of another layout or of another length than its
 *  header says: a short read is dropped, never drawn half. */
export function readRoomLights(buffer: ArrayBuffer, layout: RoomLightsLayout): RoomColours | null {
  if (frameRevision(buffer) !== layout.layoutRevision) return null;
  const view = new DataView(buffer);
  const leds = view.getUint32(TWIN_FRAME.LED_COUNT_OFFSET, true);
  const lamps = view.getUint32(TWIN_FRAME.LAMP_COUNT_OFFSET, true);
  if (leds !== layout.strips.reduce((sum, strip) => sum + strip.leds, 0)) return null;
  if (buffer.byteLength !== TWIN_FRAME.HEADER_BYTES + (leds + lamps) * 3) return null;
  const strips = new Map<LightId, Uint8Array>();
  let from = TWIN_FRAME.HEADER_BYTES;
  for (const strip of layout.strips) {
    if (strip.id !== null) strips.set(strip.id, new Uint8Array(buffer, from, strip.leds * 3));
    from += strip.leds * 3;
  }
  // A stream that has no colours yet sends none: those lamps are then as they are without a feed.
  const named = lamps === layout.lamps.length ? layout.lamps : [];
  return { strips, lamps: new Map(named.map((channel, i) => [channel, new Uint8Array(buffer, from + i * 3, 3)])) };
}
