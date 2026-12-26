// Where the lights of the room stand: the Hue lamps, the house's own, and the strips.
import { stripLedCount, withStripForPort } from "@/features/device/model/usbStripRoster";
import { backlightOf } from "@/features/room-map/model/backlight";
import { brandOf } from "@/features/room-map/model/brandLamps";
import { DECOR_LOWEST_M, moveDecorLight, setDecorLightHeight, updateDecorLight } from "@/features/room-map/model/decorLight";
import { hueToPlanMetres, metresToHue, moveHueChannelToWorld, planMetresToHue, resolveHueChannelWorld } from "@/features/room-map/model/hueChannelPosition";
import { hangHeight } from "@/features/room-map/model/hueHang";
import { inLamps, segmentsOf, turnAngle, turnedLamp, withSegments } from "@/features/room-map/model/hueLamps";
import { lightInside } from "@/features/room-map/model/innerStop";
import { runInside } from "@/features/room-map/model/insideWalls";
import { alongBody } from "@/features/room-map/model/lampTogether";
import { atHeightMetres, lightHeightMetres } from "@/features/room-map/model/lightSeat";
import { ceilingOf, withHeights } from "@/features/room-map/model/stripPath";
import { withStripTapes } from "@/features/room-map/model/stripTapes";
import { type LampFamily, ONE_SIDED } from "@/features/room-view/model/lampFamily";
import { HUE_CHANNEL_HEIGHT_ORIGIN, type HueChannelPlacement, isSameHueChannel, MAX_STRIP_CORNERS, replaceHueChannel, resolveRoomFootprint, type RoomCorner, STRUCTURE_KINDS, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { HUE_LIGHT_ID } from "@/shared/contracts/lights";

import type { ChangeOf } from "./changes";
import { drawnAs, mm, upTo360 } from "./describe";
import type { Hands } from "./hands";
import { houseLightOf, lampFamilyOf } from "./lampWords";
import type { LampFact, Thing, ThingOf } from "./things";
import { refuse } from "./wire";

const HAIR = 0.0015;
/** An angle is told to a hundredth of a degree. */
const SAME_DEG = 0.01;
const AXES = ["x", "y", "z"] as const;
/** Shorter than this between two of its points a strip is nothing anybody could lay or see. */
const LEAST_LEG_M = 0.01;

/** Records for the zones of a lamp that the room does not have: as they stand to one another in the bridge, or along the
 *  lamp's body where that says nothing. What it is put by, or the zones that are there, say where. */
function recordsOf(h: Hands, { zones, places }: LampFact, family: LampFamily): HueChannelPlacement[] {
  if (zones.length === 1) return [{ ...zones[0]!, x: 0, y: 0, z: 0 }];
  const { widthMeters, depthMeters, heightMeters } = h.room.dimensions;
  const spread = places?.some((one) => AXES.some((axis) => Math.abs((one[axis] ?? 0) - (places[0]![axis] ?? 0)) > 1e-6)) && places.every(({ x, y }) => Math.abs(x) <= 1 && Math.abs(y) <= 1);
  if (spread) return zones.map((zone, i) => ({ ...zone, ...places![i]!, z: places![i]!.z ?? 0, zOrigin: places![i]!.z === null ? null : HUE_CHANNEL_HEIGHT_ORIGIN.BRIDGE }));
  const body = alongBody(family, zones.length, { x: widthMeters / 2, y: depthMeters / 2, z: heightMeters / 2 });
  return zones.map((zone, i) => ({ ...zone, ...planMetresToHue(body[i]!.x, body[i]!.y, widthMeters, depthMeters), z: metresToHue(body[i]!.z, heightMeters), zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER }));
}

/** The lamp as the room has it, or put into it for one that came to the area since the room was open. */
function lampOf(h: Hands, light: string, family: LampFamily): { lamp: HueChannelPlacement; fact: LampFact | undefined } {
  const inRoom = () => h.things().find((thing): thing is ThingOf<"lamp"> => thing.sort === "lamp" && thing.id === light);
  const there = inRoom();
  if (there) {
    // One of another brand is put where it stands in the app alone.
    if (brandOf(there.item)) refuse("does_not_fit", { about: light });
    h.take(light);
    // A record from before keys were kept is one zone of it, and which are the others only the bridge can say.
    if (there.fact && there.fact.zones.length > 1 && !there.item.lightKey) refuse("not_reached", { about: light });
    return { lamp: there.item, fact: there.fact };
  }
  const fact = h.facts.lamps.find((lamp) => lamp.light === light);
  if (!fact) return h.facts.strips.some((strip) => strip.id === light) || light === HUE_LIGHT_ID ? refuse("does_not_fit") : refuse("not_found", { about: light });
  const records = recordsOf(h, fact, family);
  // The room is under the bridge's numbers by now. A record that still has this one is another lamp's, and only the
  // bridge can say which: put in its place, that lamp would lose where it stands.
  if (h.room.hueChannels.some((other) => records.some((record) => isSameHueChannel(other, record)))) refuse("not_reached", { about: light });
  h.apply({ hueChannels: [...h.room.hueChannels, ...records] });
  h.asked.add(light);
  return { lamp: inRoom()!.item, fact };
}

/** A lamp of several zones set down with its middle there and lying that way, whole inside the walls. */
function laidWhole({ room }: Hands, lamp: HueChannelPlacement, family: LampFamily, to: RoomCorner, turn: number | undefined): HueChannelPlacement {
  const { widthMeters, depthMeters } = room.dimensions;
  const lies = turnAngle(lamp, family, room);
  const by = turn === undefined || lies === null ? 0 : ((((turn - lies) % 360) + 540) % 360) - 180;
  const is = hueToPlanMetres(resolveHueChannelWorld(lamp, room.zones), widthMeters, depthMeters);
  // Said again as it was read, it is where it was.
  if (Math.abs(by) < SAME_DEG && Math.hypot(is.x - to.x, is.y - to.y) < HAIR / 2) return lamp;
  const turned = Math.abs(by) < SAME_DEG ? lamp : turnedLamp(lamp, by, room);
  if (turned === lamp && Math.abs(by) >= SAME_DEG) refuse("does_not_fit");
  const place = planMetresToHue(to.x, to.y, widthMeters, depthMeters);
  return lightInside(moveHueChannelToWorld(turned, room.zones, place.x, place.y), room) ?? refuse("does_not_fit");
}

function setLamp(h: Hands, light: string, change: ChangeOf<"lamp">, to: RoomCorner): void {
  const family = lampFamilyOf(change.looks) ?? refuse("does_not_fit");
  const { lamp, fact } = lampOf(h, light, family);
  const { widthMeters, depthMeters, heightMeters } = h.room.dimensions;
  let next = lamp;
  if (family !== drawnAs(lamp, fact?.family)) next = { ...next, fixture: family === fact?.family ? undefined : family };
  if (segmentsOf(lamp, h.room).length > 1) next = laidWhole(h, next, family, to, change.turn);
  else {
    const place = planMetresToHue(to.x, to.y, widthMeters, depthMeters);
    next = moveHueChannelToWorld(next, h.room.zones, place.x, place.y);
  }
  // A ceiling light is drawn on the ceiling whatever its height says, and the lights go by the height.
  const height = family === "ceiling" || family === "ceilingPanel" ? heightMeters : change.height;
  if (Math.abs(lightHeightMetres(next, h.room) - height) > HAIR) next = atHeightMetres(next, h.room, height);
  // Counted from the front wall, as the room keeps it.
  if (change.turn !== undefined && ONE_SIDED.has(family)) next = { ...next, facing: upTo360(change.turn + 180) };
  if (next !== lamp) h.apply(withSegments(h.room, { hueChannels: replaceHueChannel(inLamps(h.room).hueChannels, next) }));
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
    h.apply(withStripForPort(h.room, saved.transport.portName, stripLedCount(saved.layout, saved.tape), () => h.newId(), h.facts.strips.length === 1, h.facts.strips).roomMap);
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
  // Of the strip itself: its place keeps a copy, which can be older.
  const tape = withStripTapes(h.room, h.facts.strips).usbStrips.find((strip) => strip.stripId === stripId);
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
        ledCount: tape?.ledCount ?? strip.ledCount,
        ledsPerMeter: tape?.ledsPerMeter ?? null,
      },
      run.map(([, , z]) => Math.min(Math.max(z, 0), ceilingOf(h.room))),
    );
  h.apply({ usbStrips: h.room.usbStrips.map((strip) => (strip.stripId === stripId ? laid(strip) : strip)) });
}
