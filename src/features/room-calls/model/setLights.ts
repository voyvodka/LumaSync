// Where the lights of the room stand: the Hue lamps, the house's own, and the strips.
import { stripLedCount, withStripForPort } from "@/features/device/model/usbStripRoster";
import { backlightOf } from "@/features/room-map/model/backlight";
import { DECOR_LOWEST_M, moveDecorLight, setDecorLightHeight, updateDecorLight } from "@/features/room-map/model/decorLight";
import { moveHueChannelToWorld, planMetresToHue } from "@/features/room-map/model/hueChannelPosition";
import { hangHeight } from "@/features/room-map/model/hueHang";
import { runInside } from "@/features/room-map/model/insideWalls";
import { atHeightMetres, lightHeightMetres } from "@/features/room-map/model/lightSeat";
import { ceilingOf, withHeights } from "@/features/room-map/model/stripPath";
import { ONE_SIDED } from "@/features/room-view/model/lampFamily";
import { type HueChannelPlacement, isSameHueChannel, MAX_STRIP_CORNERS, replaceHueChannel, resolveRoomFootprint, type RoomCorner, STRUCTURE_KINDS, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { HUE_LIGHT_ID } from "@/shared/contracts/lights";

import type { ChangeOf } from "./changes";
import { drawnAs, mm, upTo360 } from "./describe";
import type { Hands } from "./hands";
import { houseLightOf, lampFamilyOf } from "./lampWords";
import type { LampFact, Thing } from "./things";
import { refuse } from "./wire";

const HAIR = 0.0015;
/** Shorter than this between two of its points a strip is nothing anybody could lay or see. */
const LEAST_LEG_M = 0.01;

/** The record a room has of a lamp, or a new one for a lamp that came to the area since the room was open. */
function lampOf(h: Hands, light: string): { channel: HueChannelPlacement; fact: LampFact | undefined } {
  const there = h.things().find((thing) => thing.sort === "lamp" && thing.id === light);
  if (there?.sort === "lamp") {
    h.take(light);
    return { channel: there.item, fact: there.fact };
  }
  const fact = h.facts.lamps.find((lamp) => lamp.light === light);
  if (!fact) return h.facts.strips.some((strip) => strip.id === light) || light === HUE_LIGHT_ID ? refuse("does_not_fit") : refuse("not_found", { about: light });
  const channel: HueChannelPlacement = { ...fact.channel, x: 0, y: 0, z: 0 };
  // The room is under the bridge's numbers by now. A record that still has this one is another lamp's, and only the
  // bridge can say which: put in its place, that lamp would lose where it stands.
  if (h.room.hueChannels.some((other) => isSameHueChannel(other, channel))) refuse("not_reached", { about: light });
  h.apply({ hueChannels: [...h.room.hueChannels, channel] });
  h.asked.add(light);
  return { channel, fact };
}

function setLamp(h: Hands, light: string, change: ChangeOf<"lamp">, to: RoomCorner): void {
  const family = lampFamilyOf(change.looks) ?? refuse("does_not_fit");
  const { channel, fact } = lampOf(h, light);
  const { widthMeters, depthMeters, heightMeters } = h.room.dimensions;
  let next = channel;
  if (family !== drawnAs(channel, fact?.family)) next = { ...next, fixture: family === fact?.family ? undefined : family };
  const place = planMetresToHue(to.x, to.y, widthMeters, depthMeters);
  next = moveHueChannelToWorld(next, h.room.zones, place.x, place.y);
  // A ceiling light is drawn on the ceiling whatever its height says, and the lights go by the height.
  const height = family === "ceiling" ? heightMeters : change.height;
  if (Math.abs(lightHeightMetres(next, h.room) - height) > HAIR) next = atHeightMetres(next, h.room, height);
  // Counted from the front wall, as the room keeps it.
  if (change.turn !== undefined && ONE_SIDED.has(family)) next = { ...next, facing: upTo360(change.turn + 180) };
  if (next !== channel) h.apply({ hueChannels: replaceHueChannel(h.room.hueChannels, next) });
}

function setHouseLight(h: Hands, id: string, change: ChangeOf<"lamp">, { x, y }: RoomCorner): void {
  const fixture = houseLightOf(change.looks) ?? refuse("does_not_fit");
  const ceiling = h.room.dimensions.heightMeters;
  h.apply(moveDecorLight(h.room, id, x, y) ?? {});
  const hangs = hangHeight(fixture, ceiling);
  // Said nothing of, it hangs where one of its kind does, and goes up with the ceiling.
  h.apply(updateDecorLight(h.room, id, { fixture, dropMeters: undefined }) ?? {});
  if (hangs === null || Math.abs(hangs - change.height) > HAIR) h.apply(setDecorLightHeight(h.room, id, Math.max(change.height, DECOR_LOWEST_M)) ?? {});
}

export function setLight(h: Hands, change: ChangeOf<"lamp">): void {
  if (change.light !== undefined && change.id !== undefined) refuse("not_understood", { about: `${change.where}.id` });
  const ceiling = h.room.dimensions.heightMeters;
  if (change.height < -HAIR) refuse("does_not_fit");
  if (change.height > ceiling + HAIR) refuse("does_not_fit", { most: ceiling });
  const to = h.onFloor(change.at);
  if (change.light !== undefined) return setLamp(h, change.light, change, to);
  if (change.id !== undefined) {
    const thing: Thing = h.take(change.id);
    if (thing.sort === "lamp") return setLamp(h, thing.id, change, to);
    return thing.sort === "house" ? setHouseLight(h, thing.item.id, change, to) : refuse("not_found", { about: change.id });
  }
  const fixture = houseLightOf(change.looks) ?? refuse("does_not_fit");
  const id = h.newId();
  h.addStructure({ id, kind: STRUCTURE_KINDS.LIGHT, ...to, fixture });
  setHouseLight(h, id, change, to);
  h.made.push(h.things().find((thing) => thing.sort === "house" && thing.item.id === id)!.id);
}

/** The strip of that light in the room, laid as a connect lays one where it has none. */
function stripOf(h: Hands, light: string): UsbStripPlacement {
  const saved = h.facts.strips.find((strip) => strip.id === light) ?? refuse("not_found", { about: light });
  const own = () => h.things().flatMap((thing) => (thing.sort === "strip" && thing.light === light ? [thing] : []));
  if (own().length === 0) {
    if (saved.transport?.kind !== "serial") return refuse("does_not_fit");
    h.apply(withStripForPort(h.room, saved.transport.portName, stripLedCount(saved.layout), () => h.newId(), h.facts.strips.length === 1).roomMap);
  }
  const all = own();
  const free = all.find(({ item }) => !item.locked) ?? refuse("locked", { about: all[0]?.id ?? light });
  h.asked.add(free.id);
  return free.item;
}

function letGoOf(h: Hands, stripId: string): void {
  const { tvAnchor: tv } = h.room;
  if (tv?.backlightStripId !== stripId) return;
  if (tv.locked) refuse("locked", { about: "screen" });
  h.apply({ tvAnchor: { ...tv, backlightStripId: undefined } });
}

export function setStrip(h: Hands, change: ChangeOf<"strip">): void {
  const { where, light, points, behind } = change;
  if ((points === undefined) === (behind === undefined)) refuse("not_understood", { about: points ? `${where}.behind` : where });
  if (behind !== undefined) {
    const screen = h.find(behind);
    if (screen.sort !== "screen") return refuse("does_not_fit");
    const { stripId } = stripOf(h, light);
    if (backlightOf(h.room)?.strip.stripId === stripId && screen.item.backlightStripId === stripId) return;
    if (screen.item.locked) refuse("locked", { about: behind });
    return h.apply({ tvAnchor: { ...h.room.tvAnchor!, backlightStripId: stripId } });
  }
  const run = points!;
  if (run.length < 2) refuse("not_understood", { about: `${where}.points` });
  if (run.length > MAX_STRIP_CORNERS + 2) refuse("does_not_fit", { most: MAX_STRIP_CORNERS + 2 });
  const ceiling = h.room.dimensions.heightMeters;
  if (run.some(([, , z]) => z > ceiling + HAIR)) refuse("does_not_fit", { most: ceiling });
  const path = run.map(([x, y]) => h.onFloor([x, y]));
  if (run.some(([, , z]) => z < -HAIR) || !runInside(path, resolveRoomFootprint(h.room))) refuse("does_not_fit");
  if (run.some(([x, y, z], i) => i > 0 && Math.hypot(x - run[i - 1]![0], y - run[i - 1]![1], z - run[i - 1]![2]) < LEAST_LEG_M)) refuse("does_not_fit");
  const { stripId } = stripOf(h, light);
  letGoOf(h, stripId);
  const [first, last] = [path[0]!, path[path.length - 1]!];
  const corners = path.slice(1, -1).map(({ x, y }) => ({ x: mm(x), y: mm(y) }));
  const laid = (strip: UsbStripPlacement): UsbStripPlacement =>
    withHeights(
      {
        ...strip,
        startX: mm(first.x),
        startY: mm(first.y),
        endX: mm(last.x),
        endY: mm(last.y),
        corners: corners.length > 0 ? corners : null,
        wrap: null,
        // The word on where it lies, or a screen near it would take it for its own.
        ledsPerMeter: strip.ledsPerMeter ?? null,
      },
      run.map(([, , z]) => Math.min(Math.max(z, 0), ceilingOf(h.room))),
    );
  h.apply({ usbStrips: h.room.usbStrips.map((strip) => (strip.stripId === stripId ? laid(strip) : strip)) });
}
