import { unbound } from "@/features/strips/model/placementStrip";
import { type HueChannelPlacement, resolveHueFacing, resolveHueFixture, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { isDevice } from "@/features/room-view/model/deviceLooks";
import { autoHueFacing } from "./hueFacing";
import { findHueChannel, FURNITURE_VARIANTS, replaceHueChannel, resolveFurnitureVariant, resolveRoomFootprint, resolveStripWrap, translateStrip } from "@/shared/contracts/roomMap";

import { backlightOf, tvEdited } from "./backlight";
import { brandOf } from "./brandLamps";
import { findDecorLight, moveDecorLight, removeDecorLight, updateDecorLight } from "./decorLight";
import { moveHueChannelToWorld, nudgeHueChannel, resolveHueChannelWorld } from "./hueChannelPosition";
import { seatMovedLight } from "./lightSeat";
import { findScopedHueChannel, updateScopedHueChannel } from "./hueChannelScope";
import { inLamps, lampAngle, segmentSpots, turnedLamp } from "./hueLamps";
import { lightStopped, pieceStopped, pointStopped, stripStopped } from "./innerStop";
import { shiftAllInside } from "./insideWalls";
import { copySpot } from "./makeWay";
import { monitorCopy } from "./monitorSpot";
import { furnitureObjectId, usbStripObjectId, type RoomObjectKind, type RoomObjectRef } from "./objectId";
import { keepStripInside, roomBoxOf, slidInside } from "./pieceGeometry";
import { pointBox } from "./roomGroups";
import type { InspectorTarget } from "./resolveInspectorTarget";
import { screenTurnedBy } from "./screenTurned";
import { editStructure } from "./storedStructures";
import { polesMeet, stepStrip, woundAt } from "./stripWrap";
import { findWallItem, moveWallItem, nudgeWallItem, updateWallItem, type WallItem, wallItemAdded, wallItemObjectId } from "./wallItems";

type Patch = Partial<RoomMapConfig>;

export interface RoomObjectContext {
  /** The entertainment area on screen; Hue channel ids resolve inside it. */
  hueAreaId: string | null;
}

/** An arrow key as a direction on screen: x right, y down. */
export interface NudgeDirection {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
  /** Shift held: a metre instead of ten centimetres. */
  coarse: boolean;
}

/** One kind's answers to everything the editor does to an object. `null` means the kind cannot. */
export interface RoomObjectAdapter<K extends RoomObjectKind> {
  /** Still in the config — undo can take the selected object away. */
  exists: (config: RoomMapConfig, ref: RoomObjectRef<K>) => boolean;
  isLocked: (config: RoomMapConfig, ref: RoomObjectRef<K>, ctx: RoomObjectContext) => boolean;
  toggleLock: (
    config: RoomMapConfig,
    ref: RoomObjectRef<K>,
    visibleHueChannels: readonly HueChannelPlacement[],
  ) => Patch | null;
  remove: ((config: RoomMapConfig, ref: RoomObjectRef<K>) => Patch) | null;
  duplicate:
    | ((config: RoomMapConfig, ref: RoomObjectRef<K>, offset: number) => { patch: Patch; objectId: string } | null)
    | null;
  moveTo: (config: RoomMapConfig, ref: RoomObjectRef<K>, x: number, y: number, ctx: RoomObjectContext) => Patch | null;
  /** Reads the newest config: a held arrow applies many of these in a row. `base` is the map the key was pressed on. */
  nudge: ((config: RoomMapConfig, ref: RoomObjectRef<K>, direction: NudgeDirection, ctx: RoomObjectContext, base?: RoomMapConfig) => Patch) | null;
  rotateBy: ((config: RoomMapConfig, ref: RoomObjectRef<K>, degrees: number, ctx?: RoomObjectContext) => Patch) | null;
  /** A new name, from the inspector's name field. */
  rename: ((config: RoomMapConfig, ref: RoomObjectRef<K>, label: string, ctx: RoomObjectContext) => Patch) | null;
  inspect: (config: RoomMapConfig, ref: RoomObjectRef<K>) => InspectorTarget | null;
}

/** Closer than this, one piece hides the other; a stored centimetre and a clamped millimetre differ. */
const SAME_SPOT_M = 0.05;
const near = (a: number, b: number) => Math.abs(a - b) < SAME_SPOT_M;

/** A copy a step down and right of its original, or up and left where a corner leaves no room for
 *  that; further out while another piece already stands there. */
function besideOriginal<T>(at: (step: number) => T, offset: number, taken: (copy: T) => boolean): T {
  for (let reach = 1; reach <= 8; reach++) {
    for (const step of [reach * offset, -reach * offset]) {
      const copy = at(step);
      if (!taken(copy)) return copy;
    }
  }
  return at(offset);
}

export const worldStep = ({ x, y, coarse }: NudgeDirection) => {
  const metres = coarse ? 1.0 : 0.1;
  return { dx: x * metres, dy: y * metres };
};

/** Hue channels live in [-1, 1] with y towards the front, so screen-up is +y. */
const HUE_NUDGE_STEP = 0.05;

/** What is on a wall: one row for all of it, since it moves, is copied and goes alike. */
type OnWall = WallItem["kind"];
const wallItem = (config: RoomMapConfig, ref: RoomObjectRef<OnWall>) => findWallItem(config, ref.structureId, ref.kind);
const ON_A_WALL = {
  exists: (config, ref) => wallItem(config, ref) !== null,
  isLocked: (config, ref) => !!wallItem(config, ref)?.locked,
  toggleLock: (config, ref) => {
    const item = wallItem(config, ref);
    return item && updateWallItem(config, item, { locked: !item.locked });
  },
  remove: (config, ref) => editStructure(config, ref.structureId, ref.kind, () => null) ?? {},
  // On the free stretch of wall nearest it; a step down and right of it is off its wall.
  duplicate: (config, ref) => {
    const item = wallItem(config, ref);
    const spot = item && copySpot(config, item);
    if (!spot) return null;
    const copy = { ...item, ...spot, id: crypto.randomUUID() };
    return { patch: wallItemAdded(config, copy), objectId: wallItemObjectId(copy) };
  },
  moveTo: (config, ref, x, y) => {
    const item = wallItem(config, ref);
    return item && moveWallItem(config, item, x, y);
  },
  nudge: (cfg, ref, direction, _ctx?: RoomObjectContext, base = cfg) => {
    const item = wallItem(cfg, ref);
    const { dx, dy } = worldStep(direction);
    return (item && nudgeWallItem(cfg, item, dx, dy, base)) ?? {};
  },
  rotateBy: null,
  rename: (config, ref, label) => {
    const item = wallItem(config, ref);
    return (item && updateWallItem(config, item, { label })) ?? {};
  },
  inspect: (config, ref) => {
    const item = wallItem(config, ref);
    return item && ({ kind: item.kind, item } as InspectorTarget);
  },
} satisfies RoomObjectAdapter<OnWall>;

/**
 * Every room-map object kind, one row each. A new kind fails to compile here
 * until each of the editor's operations has an answer for it.
 */
export const ROOM_OBJECT_KINDS = {
  tv: {
    exists: (config) => config.tvAnchor !== undefined,
    isLocked: (config) => !!config.tvAnchor?.locked,
    toggleLock: (config) =>
      config.tvAnchor ? { tvAnchor: { ...config.tvAnchor, locked: !config.tvAnchor.locked } } : null,
    remove: () => ({ tvAnchor: undefined }),
    duplicate: null,
    moveTo: (config, _ref, x, y) => (config.tvAnchor ? tvEdited(config, { x, y }) : null),
    // The strips as the key found them: stepped out and back, the screen puts its backlight back too.
    nudge: (cfg, _ref, direction, _ctx?: RoomObjectContext, base = cfg): Patch => {
      const { dx, dy } = worldStep(direction);
      const tv = cfg.tvAnchor;
      if (!tv) return {};
      return tvEdited({ ...cfg, usbStrips: base.usbStrips }, { x: tv.x + dx, y: tv.y + dy });
    },
    rotateBy: (config, _ref, degrees) => screenTurnedBy(config, degrees),
    rename: (config, _ref, label) => (config.tvAnchor ? { tvAnchor: { ...config.tvAnchor, label } } : {}),
    inspect: (config) => (config.tvAnchor ? { kind: "tv", tv: config.tvAnchor } : null),
  },
  furniture: {
    exists: (config, ref) => config.furniture.some((f) => f.id === ref.furnitureId),
    isLocked: (config, ref) => !!config.furniture.find((f) => f.id === ref.furnitureId)?.locked,
    toggleLock: (config, ref) => ({
      furniture: config.furniture.map((f) => (f.id === ref.furnitureId ? { ...f, locked: !f.locked } : f)),
    }),
    remove: (config, ref) => ({ furniture: config.furniture.filter((f) => f.id !== ref.furnitureId) }),
    duplicate: (config, ref, offset) => {
      const src = config.furniture.find((f) => f.id === ref.furnitureId);
      if (!src) return null;
      const id = crypto.randomUUID();
      // 20 cm off its original it hung through it.
      const other = resolveFurnitureVariant(src) === FURNITURE_VARIANTS.MONITOR ? monitorCopy(config, src, id) : undefined;
      if (other === null) return null;
      const dup = other ?? besideOriginal(
        (step) => pieceStopped(src, slidInside({ ...src, id, x: src.x + step, y: src.y + step }, roomBoxOf(config)), config),
        // In a room with no place beside it, past its panel all the same.
        other === undefined && resolveFurnitureVariant(src) === FURNITURE_VARIANTS.MONITOR ? src.width : offset,
        (copy) => config.furniture.some((f) => near(f.x, copy.x) && near(f.y, copy.y)),
      );
      return { patch: { furniture: [...config.furniture, dup] }, objectId: furnitureObjectId(dup.id) };
    },
    moveTo: (config, ref, x, y) => ({
      furniture: config.furniture.map((f) => (f.id === ref.furnitureId ? pieceStopped(f, slidInside({ ...f, x, y }, roomBoxOf(config)), config) : f)),
    }),
    nudge: (cfg, ref, direction) => {
      const { dx, dy } = worldStep(direction);
      return {
        furniture: cfg.furniture.map((f) =>
          f.id === ref.furnitureId ? pieceStopped(f, slidInside({ ...f, x: f.x + dx, y: f.y + dy }, roomBoxOf(cfg)), cfg) : f,
        ),
      };
    },
    rotateBy: (config, ref, degrees) => ({
      furniture: config.furniture.map((f) =>
        f.id === ref.furnitureId ? pieceStopped(f, slidInside({ ...f, rotation: ((f.rotation ?? 0) + degrees) % 360 }, roomBoxOf(config)), config) : f,
      ),
    }),
    rename: (config, ref, label) => ({
      furniture: config.furniture.map((f) => (f.id === ref.furnitureId ? { ...f, label } : f)),
    }),
    inspect: (config, ref) => {
      const item = config.furniture.find((f) => f.id === ref.furnitureId);
      return item ? { kind: "furniture", item } : null;
    },
  },
  usb: {
    exists: (config, ref) => config.usbStrips.some((s) => s.stripId === ref.stripId),
    isLocked: (config, ref) => !!config.usbStrips.find((s) => s.stripId === ref.stripId)?.locked,
    toggleLock: (config, ref) => ({
      usbStrips: config.usbStrips.map((s) => (s.stripId === ref.stripId ? { ...s, locked: !s.locked } : s)),
    }),
    remove: (config, ref) => ({
      usbStrips: config.usbStrips.filter((s) => s.stripId !== ref.stripId),
      ...(config.tvAnchor?.backlightStripId === ref.stripId ? { tvAnchor: { ...config.tvAnchor, backlightStripId: undefined } } : {}),
    }),
    duplicate: (config, ref, offset) => {
      const src = config.usbStrips.find((s) => s.stripId === ref.stripId);
      if (!src) return null;
      // A copy is a drawn strip: the original keeps the light.
      const drawn = unbound(src);
      const stripId = crypto.randomUUID();
      const light = backlightOf(config)?.strip;
      const dup = besideOriginal(
        (step) => {
          const copy = keepStripInside({ ...translateStrip(drawn, step, step), stripId }, roomBoxOf(config));
          return resolveStripWrap(copy) ? woundAt(config, copy, { x: copy.startX, y: copy.startY }) : stripStopped({ ...drawn, stripId }, copy, config);
        },
        offset,
        // Beside its original behind the screen, it left the screen with two strips and neither its light.
        (copy) =>
          backlightOf({ ...config, usbStrips: [...config.usbStrips, copy] })?.strip !== light ||
          config.usbStrips.some((s) => polesMeet(config, s, copy)) ||
          config.usbStrips.some(
            (s) => near(s.startX, copy.startX) && near(s.startY, copy.startY) && near(s.endX, copy.endX) && near(s.endY, copy.endY),
          ),
      );
      return { patch: { usbStrips: [...config.usbStrips, dup] }, objectId: usbStripObjectId(dup.stripId) };
    },
    // A strip moves by its start point; the end keeps the same offset from it.
    moveTo: (config, ref, x, y) => ({
      usbStrips: config.usbStrips.map((s) => {
        if (s.stripId !== ref.stripId) return s;
        return resolveStripWrap(s) ? woundAt(config, s, { x, y }) : stripStopped(s, keepStripInside(translateStrip(s, x - s.startX, y - s.startY), roomBoxOf(config)), config);
      }),
    }),
    nudge: (cfg, ref, direction) => {
      const { dx, dy } = worldStep(direction);
      return {
        usbStrips: cfg.usbStrips.map((s) => (s.stripId === ref.stripId ? stripStopped(s, stepStrip(cfg, s, dx, dy), cfg) : s)),
      };
    },
    rotateBy: null,
    rename: null,
    inspect: (config, ref) => {
      const strip = config.usbStrips.find((s) => s.stripId === ref.stripId);
      return strip ? { kind: "usb", strip } : null;
    },
  },
  hue: {
    // Asked of the room as it is stored, which has a lamp of another brand among its structures.
    exists: (config, ref) => [config, inLamps(config)].some(({ hueChannels }) => hueChannels.some((c) => c.channelIndex === ref.channelIndex)),
    isLocked: (config, ref, { hueAreaId }) =>
      !!findScopedHueChannel(config.hueChannels, hueAreaId, ref.channelIndex)?.locked,
    toggleLock: (config, ref, visibleHueChannels) => {
      const target = visibleHueChannels.find((ch) => ch.channelIndex === ref.channelIndex);
      return target ? { hueChannels: replaceHueChannel(config.hueChannels, { ...target, locked: !target.locked }) } : null;
    },
    // Of a lamp of another brand alone, which `canRemove` asks. Channels are bridge-managed, and a light leaves its zone
    // through its zone picker. See docs/architecture/room-map.md for the bug that removing one caused.
    remove: (config, ref) => (canRemove(config, ref) ? { hueChannels: config.hueChannels.filter((light) => light.channelIndex !== ref.channelIndex) } : {}),
    duplicate: null,
    moveTo: (config, ref, x, y, { hueAreaId }) => ({
      hueChannels: updateScopedHueChannel(config.hueChannels, hueAreaId, ref.channelIndex, (ch) => {
        const at = lightStopped(ch, { x, y }, config);
        return seatMovedLight(ch, moveHueChannelToWorld(ch, config.zones, at.x, at.y), config);
      }),
    }),
    // Hue ignores Shift: its space is [-1, 1], where a metre-sized step would leave the room.
    // Seated from the height the key found it at: held across a desk, a light hung lower came down to the floor.
    nudge: (cfg, ref, { x, y }, { hueAreaId }, base = cfg) => ({
      hueChannels: updateScopedHueChannel(base.hueChannels, hueAreaId, ref.channelIndex, (was) => {
        const now = findScopedHueChannel(cfg.hueChannels, hueAreaId, ref.channelIndex) ?? was;
        const to = resolveHueChannelWorld(nudgeHueChannel(now, cfg.zones, x * HUE_NUDGE_STEP, -y * HUE_NUDGE_STEP), cfg.zones);
        const at = lightStopped(now, to, cfg);
        return seatMovedLight(was, moveHueChannelToWorld(was, cfg.zones, at.x, at.y), cfg);
      }),
    }),
    // A lamp that lies along its zones. One on a spot faces a way by its own field.
    rotateBy: (config, ref, degrees, ctx?: RoomObjectContext) => ({
      hueChannels: updateScopedHueChannel(config.hueChannels, ctx?.hueAreaId ?? null, ref.channelIndex, (ch) => {
        const look = resolveHueFixture(ch);
        if (look && isDevice(look)) return { ...ch, facing: ((((resolveHueFacing(ch) ?? autoHueFacing(ch, config)) + degrees) % 360) + 360) % 360 };
        if (lampAngle(ch, config) === null) return ch;
        const turned = turnedLamp(ch, degrees, config);
        if (turned === ch) return ch;
        const by = shiftAllInside(segmentSpots(turned, config).map(pointBox), resolveRoomFootprint(config));
        if (!by) return ch;
        const { widthMeters, depthMeters } = config.dimensions;
        return nudgeHueChannel(turned, config.zones, (2 * by.x) / widthMeters, (-2 * by.y) / depthMeters);
      }),
    }),
    rename: (config, ref, label, { hueAreaId }) => ({
      hueChannels: updateScopedHueChannel(config.hueChannels, hueAreaId, ref.channelIndex, (ch) => ({ ...ch, label })),
    }),
    inspect: (config, ref) => {
      const channel = findHueChannel(config.hueChannels, ref.channelIndex);
      if (!channel) return null;
      return { kind: "hueChannel", channel };
    },
  },
  decor: {
    exists: (config, ref) => findDecorLight(config, ref.structureId) !== null,
    isLocked: (config, ref) => !!findDecorLight(config, ref.structureId)?.locked,
    toggleLock: (config, ref) => {
      const light = findDecorLight(config, ref.structureId);
      return light ? updateDecorLight(config, ref.structureId, { locked: !light.locked }) : null;
    },
    remove: (config, ref) => removeDecorLight(config, ref.structureId) ?? {},
    duplicate: null,
    moveTo: (config, ref, x, y) => {
      const light = findDecorLight(config, ref.structureId);
      const at = light && pointStopped(light, { x, y }, config);
      return at && moveDecorLight(config, ref.structureId, at.x, at.y);
    },
    nudge: (cfg, ref, direction) => {
      const light = findDecorLight(cfg, ref.structureId);
      const { dx, dy } = worldStep(direction);
      if (!light) return {};
      const at = pointStopped(light, { x: light.x + dx, y: light.y + dy }, cfg);
      return moveDecorLight(cfg, ref.structureId, at.x, at.y) ?? {};
    },
    rotateBy: null,
    rename: (config, ref, label) => updateDecorLight(config, ref.structureId, { label }) ?? {},
    inspect: (config, ref) => {
      const light = findDecorLight(config, ref.structureId);
      return light ? { kind: "decor", light } : null;
    },
  },
  window: ON_A_WALL,
  picture: ON_A_WALL,
  door: ON_A_WALL,
  image: {
    exists: (config, ref) => config.imageLayers.some((l) => l.id === ref.layerId),
    isLocked: (config, ref) => !!config.imageLayers.find((l) => l.id === ref.layerId)?.locked,
    toggleLock: (config, ref) => ({
      imageLayers: config.imageLayers.map((l) => (l.id === ref.layerId ? { ...l, locked: !l.locked } : l)),
    }),
    remove: (config, ref) => ({ imageLayers: config.imageLayers.filter((l) => l.id !== ref.layerId) }),
    duplicate: null,
    moveTo: (config, ref, x, y) => ({
      imageLayers: config.imageLayers.map((l) => (l.id === ref.layerId ? { ...l, offsetX: x, offsetY: y } : l)),
    }),
    nudge: null,
    rotateBy: null,
    rename: (config, ref, label) => ({
      imageLayers: config.imageLayers.map((l) => (l.id === ref.layerId ? { ...l, label } : l)),
    }),
    inspect: (config, ref) => {
      const layer = config.imageLayers.find((l) => l.id === ref.layerId);
      return layer ? { kind: "image", layer } : null;
    },
  },
} satisfies { [K in RoomObjectKind]: RoomObjectAdapter<K> };

/** Whether the user can take it out of the room: a Hue light is the bridge's. */
export function canRemove(config: RoomMapConfig, ref: RoomObjectRef): boolean {
  if (ref.kind !== "hue") return roomObjectAdapter(ref).remove !== null;
  return config.hueChannels.some((light) => light.channelIndex === ref.channelIndex && brandOf(light) !== null);
}

/** The row for a parsed id. The one cast that ties `ref.kind` to its row's parameter types. */
export function roomObjectAdapter<K extends RoomObjectKind>(ref: RoomObjectRef<K>): RoomObjectAdapter<K> {
  return ROOM_OBJECT_KINDS[ref.kind] as unknown as RoomObjectAdapter<K>;
}
