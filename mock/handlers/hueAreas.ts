/**
 * Hue's areas, made and changed on the mock's bridge the way `commands/hue/areas/` does it on a real
 * one: the area is read again before each change, and only what is asked for is written.
 */

import { HUE_RUNTIME_STATUS } from "../../src/shared/contracts/hue";
import {
  ALLOW_HUE_AREA_STATUS,
  CREATE_HUE_AREA_STATUS,
  DELETE_HUE_AREA_STATUS,
  HUE_AREA_COMMANDS,
  HUE_AREA_NAME_MAX,
  HUE_AREA_PLACE_FROM,
  HUE_AREA_STREAMER,
  HUE_AREA_UNDO_OF,
  READ_HUE_AREA_STATUS,
  SAVE_HUE_AREA_STATUS,
  UNDO_HUE_AREA_STATUS,
  HUE_AREA_PART,
  type HueAreaChange,
  type HueAreaChangeResult,
  type HueAreaLight,
  type HueAreaPart,
  type HueAreaPoint,
  type HueAreaRoom,
  type HueAreaState,
  type HueAreaStreamer,
  type HueAreaUndoOf,
} from "../../src/shared/contracts/hueAreas";
import { resolveHueChannelWorld } from "../../src/features/room-map/model/hueChannelPosition";
import type { ShellState } from "../../src/shared/contracts/shell";
import { channelsOf, counted, lampsOf, lightsOf, movedTo, revisionOf, spotOf } from "../hueAreas";
import { getWorld, mutate, type MockHueArea } from "../state";
import { releaseHue } from "./lighting";
import { patchShellStateAsRust, removeShellStateKeys } from "./shell";
import { status } from "./status";
import type { TypedHandlers } from "./types";

const TICKED_AT_FIRST = 10;

const saved = (): Partial<ShellState> => getWorld().shellState ?? {};
const changeable = () => saved().hueChangeableAreas ?? [];
const find = (areaId: string | null | undefined) => getWorld().hue.areas.find((area) => area.id === areaId);

function streamerOf(area: MockHueArea): HueAreaStreamer {
  const { hue } = getWorld();
  if (hue.streaming && saved().lastHueAreaId === area.id) return HUE_AREA_STREAMER.OURS;
  return area.activeStreamer ? HUE_AREA_STREAMER.OTHER_APP : HUE_AREA_STREAMER.NONE;
}

function stateOf(area: MockHueArea): HueAreaState {
  const { hue } = getWorld();
  return {
    id: area.id,
    name: area.name,
    kind: area.kind ?? "screen",
    revision: revisionOf(hue, area),
    streamer: streamerOf(area),
    mayChange: changeable().includes(area.id),
    channels: channelsOf(hue, area).map(({ channelId, lightKey, point }) => ({
      channelId,
      lightKey,
      positionX: point.x,
      positionY: point.y,
      positionZ: point.z,
    })),
  };
}

/** The user moved it in the room since the bridge was last told (`stands_elsewhere` in `offer.rs`). */
function standsElsewhere(areaId: string, serviceId: string, points: readonly HueAreaPoint[]): boolean {
  const { roomMap } = saved();
  const records = roomMap?.hueChannels.filter((one) => one.entertainmentAreaId === areaId && one.lightKey?.startsWith(`${serviceId}:`)) ?? [];
  if (!roomMap || records.length === 0) return false;
  const middle = (of: readonly { x: number; y: number }[], axis: "x" | "y") => of.reduce((sum, at) => sum + at[axis], 0) / of.length;
  const inRoom = records.map((one) => resolveHueChannelWorld(one, roomMap.zones));
  return (["x", "y"] as const).some((axis) => Math.abs(middle(inRoom, axis) - middle(points, axis)) > 0.005);
}

function offered(area: MockHueArea | undefined): HueAreaLight[] {
  const { hue } = getWorld();
  const held = area ? lightsOf(hue, area) : [];
  const lamps = lampsOf(hue);
  return lamps.map((lamp) => {
    const own = held.find((light) => light.serviceId === lamp.serviceId);
    const points = own?.points ?? lamp.points;
    return {
      serviceId: lamp.serviceId,
      lightId: lamp.lightId,
      name: lamp.name,
      archetype: lamp.archetype,
      roomId: lamp.room ? `room-${lamp.room}` : null,
      roomName: lamp.room || null,
      inArea: own !== undefined,
      canJoin: true,
      points,
      spot: spotOf(points),
      placeFrom: !area || !own ? lamp.placeFrom : standsElsewhere(area.id, lamp.serviceId, points) ? HUE_AREA_PLACE_FROM.ROOM : HUE_AREA_PLACE_FROM.BRIDGE,
      suggested: false,
    };
  });
}

const isByTheScreen = ({ name, archetype }: HueAreaLight) => /\b(tv|play)\b/i.test(name ?? "") || /play|tv/.test(archetype ?? "");

/** `rooms_of` in `offer.rs`: the room by the screen first, then the one with the most lights. */
function roomsOf(lights: readonly HueAreaLight[]): HueAreaRoom[] {
  const { hue } = getWorld();
  const taken = (name: string) => hue.areas.some((other) => other.name === name);
  const free = (name: string, n = 1): string => {
    const numbered = n === 1 ? name : `${name} ${n}`;
    return taken(numbered) ? free(name, n + 1) : numbered;
  };
  const rooms = [...new Set(lights.map(({ roomId }) => roomId))].map((roomId) => {
    const of = lights.filter((light) => light.roomId === roomId);
    const name = of[0]?.roomName ?? null;
    const rank = (of.some(isByTheScreen) ? 1000 : 0) + (roomId === null ? 0 : 100) + of.length;
    const first = [...of.filter(isByTheScreen), ...of.filter((light) => !isByTheScreen(light))];
    return { roomId, name, areaName: name === null ? null : free(name), serviceIds: first.slice(0, TICKED_AT_FIRST).map(({ serviceId }) => serviceId), lightCount: of.length, rank };
  });
  const lit = rooms.sort((a, b) => b.rank - a.rank).map(({ rank: _, ...room }) => room);
  const dark = (hue.roomsWithout ?? []).map((name) => ({ roomId: `room-${name}`, name, areaName: null, serviceIds: [], lightCount: 0 }));
  return [...lit, ...dark];
}

/** `null` while the bridge can be asked. */
function noBridge(): { code: "HUE_AREA_NOT_REACHED" | typeof HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED; message: string } | null {
  const { hue } = getWorld();
  if (!hue.reachable) return { code: "HUE_AREA_NOT_REACHED", message: "Bridge unreachable" };
  if (!hue.credentialValid) return { code: HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED, message: "Key rejected" };
  return null;
}

function result<TCode extends string>(
  code: TCode,
  message: string,
  { area, replaced = null, details = null }: { area?: MockHueArea; replaced?: string | null; details?: string | null } = {},
): HueAreaChangeResult<TCode> {
  const { hue } = getWorld();
  return {
    status: status(code, message, details),
    area: area ? stateOf(area) : null,
    areas: noBridge()
      ? null
      : hue.areas.map(({ id, name, roomName, kind = "screen", channelCount, lightCount, activeStreamer }) => ({
          id,
          name,
          roomName,
          kind,
          channelCount,
          lightCount,
          activeStreamer,
        })),
    notSaved: [],
    undo: hue.areaUndo ? { id: hue.areaUndo.id, of: hue.areaUndo.of, areaId: hue.areaUndo.areaId, areaName: hue.areaUndo.areaName } : null,
    replacedAreaId: replaced,
  };
}

/** Changes the bridge's list, and what can be taken back with it. */
function change(edit: (areas: MockHueArea[]) => MockHueArea[]): void {
  mutate((w) => {
    w.hue.areas = edit(w.hue.areas).map(counted);
  });
}

function remember(of: HueAreaUndoOf, area: MockHueArea, before: MockHueArea | null, wasChosen = false): void {
  mutate((w) => {
    w.hue.areaUndo = { id: (w.hue.areaUndoCount ?? 0) + 1, of, areaId: area.id, areaName: area.name, before, wasChosen };
    w.hue.areaUndoCount = (w.hue.areaUndoCount ?? 0) + 1;
  });
}

const forgetUndo = () =>
  mutate((w) => {
    w.hue.areaUndo = null;
  });

const allow = (id: string) => {
  if (!changeable().includes(id)) patchShellStateAsRust({ hueChangeableAreas: [...changeable(), id] });
};

/** Hue leaves the mode, and no area is chosen: what goes before the delete itself. */
function letGoOf(area: MockHueArea): boolean {
  if (streamerOf(area) === HUE_AREA_STREAMER.OURS) {
    releaseHue();
  }
  const wasChosen = saved().lastHueAreaId === area.id;
  if (wasChosen) removeShellStateKeys(["lastHueAreaId"]);
  return wasChosen;
}

/** The bridge has one less. */
function remove(area: MockHueArea): boolean {
  const wasChosen = letGoOf(area);
  patchShellStateAsRust({ hueChangeableAreas: changeable().filter((id) => id !== area.id) });
  change((areas) => areas.filter(({ id }) => id !== area.id));
  mutate((w) => {
    if (w.hue.selectedAreaId === area.id) w.hue.selectedAreaId = null;
  });
  return wasChosen;
}

/** The code the panel asks for, where it is an ending with nothing written: the rest would not fit an
 *  area that was changed. */
const isForced = (command: string, code: string) => getWorld().forcedCodes[command] === code;

function partsOf({ name, moved, added, removed }: HueAreaChange): HueAreaPart[] {
  return [
    ...(name === undefined ? [] : [HUE_AREA_PART.NAME]),
    ...(added || removed ? [HUE_AREA_PART.LIGHTS] : []),
    ...(moved || added || removed ? [HUE_AREA_PART.PLACES] : []),
  ];
}

/** A delete whose end nobody saw, and which came to nothing: the next change finds the area and chooses it
 *  again (`Work::settle` in `change.rs`). */
function settle(): void {
  const step = getWorld().hue.areaUndo;
  if (step?.of !== HUE_AREA_UNDO_OF.DELETE || !find(step.areaId)) return;
  forgetUndo();
  if (step.wasChosen && !saved().lastHueAreaId) patchShellStateAsRust({ lastHueAreaId: step.areaId });
}

/** Every record of the rooms that names its area, as `move_area` in `kept.rs`. */
function movedArea(value: unknown, from: string, to: string): unknown {
  if (Array.isArray(value)) return value.map((item) => movedArea(item, from, to));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === "entertainmentAreaId" && item === from ? to : movedArea(item, from, to),
    ]),
  );
}

export const hueAreaHandlers = {
  [HUE_AREA_COMMANDS.READ]: ({ areaId }) => {
    const { hue } = getWorld();
    const nothing = { area: null, lights: [], rooms: [], suggestedName: null, areaIds: hue.areas.map(({ id }) => id) };
    const stopped = noBridge();
    if (stopped) return { ...nothing, areaIds: [], status: status(stopped.code, stopped.message) };
    const area = areaId === null ? undefined : find(areaId);
    if (areaId !== null && !area) return { ...nothing, status: status(READ_HUE_AREA_STATUS.GONE, "No such area") };
    const lights = offered(area);
    const rooms = area ? [] : roomsOf(lights);
    const [first] = rooms;
    return {
      ...nothing,
      status: status(READ_HUE_AREA_STATUS.READ, "Read"),
      area: area ? stateOf(area) : null,
      lights: lights.map((light) => ({ ...light, suggested: first?.serviceIds.includes(light.serviceId) ?? false })),
      rooms,
      suggestedName: first?.areaName ?? null,
    };
  },

  [HUE_AREA_COMMANDS.CREATE]: ({ draft, seenAreaIds }) => {
    const stopped = noBridge();
    if (stopped) return result(stopped.code, stopped.message);
    const name = draft.name.trim();
    if (name.length === 0 || [...name].length > HUE_AREA_NAME_MAX) return result(CREATE_HUE_AREA_STATUS.INVALID, "Invalid", { details: "name" });
    if (draft.lights.length === 0) return result(CREATE_HUE_AREA_STATUS.INVALID, "Invalid", { details: "lights" });
    settle();
    if (getWorld().hue.areas.some(({ id }) => !seenAreaIds.includes(id))) return result(CREATE_HUE_AREA_STATUS.LIST_CHANGED, "Another area appeared");
    if (isForced(HUE_AREA_COMMANDS.CREATE, CREATE_HUE_AREA_STATUS.REFUSED)) return result(CREATE_HUE_AREA_STATUS.REFUSED, "Refused");
    const id = `area-made-${(getWorld().hue.areaUndoCount ?? 0) + 1}`;
    const lights = draft.lights.map(({ serviceId, points, spot }) => ({ serviceId, points: spot ? movedTo(points, spot) : points }));
    change((areas) => [...areas, { id, name, roomName: null, channelCount: 0, lightCount: 0, activeStreamer: false, lights }]);
    allow(id);
    const made = find(id) as MockHueArea;
    remember(HUE_AREA_UNDO_OF.CREATE, made, null);
    return result(CREATE_HUE_AREA_STATUS.CREATED, "Made", { area: made });
  },

  [HUE_AREA_COMMANDS.SAVE]: ({ areaId, revision, change: asked }) => {
    const stopped = noBridge();
    if (stopped) return result(stopped.code, stopped.message);
    settle();
    const { hue } = getWorld();
    const area = find(areaId);
    if (!area) return result(SAVE_HUE_AREA_STATUS.GONE, "No such area");
    if (streamerOf(area) === HUE_AREA_STREAMER.OTHER_APP) return result(SAVE_HUE_AREA_STATUS.IN_USE, "In use", { area });
    if (!changeable().includes(areaId)) return result(SAVE_HUE_AREA_STATUS.ASK_FIRST, "Ask first", { area });
    if (revisionOf(hue, area) !== revision) return result(SAVE_HUE_AREA_STATUS.CHANGED_ELSEWHERE, "Changed elsewhere", { area });
    const name = asked.name?.trim() ?? area.name;
    if (name.length === 0 || [...name].length > HUE_AREA_NAME_MAX) return result(SAVE_HUE_AREA_STATUS.INVALID, "Invalid", { area, details: "name" });
    const spots = new Map(asked.moved?.map(({ serviceId, spot }) => [serviceId, spot]));
    const lights = lightsOf(hue, area)
      .filter(({ serviceId }) => !asked.removed?.includes(serviceId))
      .map((light) => {
        const spot = spots.get(light.serviceId);
        return spot ? { ...light, points: movedTo(light.points, spot) } : light;
      })
      .concat((asked.added ?? []).map(({ serviceId, points, spot }) => ({ serviceId, points: spot ? movedTo(points, spot) : points })));
    if (lights.length === 0) return result(SAVE_HUE_AREA_STATUS.INVALID, "Invalid", { area, details: "removed" });
    const wanted: MockHueArea = { ...area, name, lights };
    if (revisionOf(hue, wanted) === revision) return result(SAVE_HUE_AREA_STATUS.NOTHING_TO_SAVE, "Nothing to save", { area });
    if (isForced(HUE_AREA_COMMANDS.SAVE, SAVE_HUE_AREA_STATUS.REFUSED)) {
      return { ...result(SAVE_HUE_AREA_STATUS.REFUSED, "Refused", { area }), notSaved: partsOf(asked) };
    }
    change((areas) => areas.map((other) => (other.id === areaId ? wanted : other)));
    const now = find(areaId) as MockHueArea;
    remember(HUE_AREA_UNDO_OF.EDIT, now, { ...area, lights: lightsOf(hue, area) });
    return result(SAVE_HUE_AREA_STATUS.SAVED, "Saved", { area: now });
  },

  [HUE_AREA_COMMANDS.DELETE]: ({ areaId, revision }) => {
    const stopped = noBridge();
    if (stopped) return result(stopped.code, stopped.message);
    settle();
    const area = find(areaId);
    if (!area) return result(DELETE_HUE_AREA_STATUS.GONE, "No such area");
    if (streamerOf(area) === HUE_AREA_STREAMER.OTHER_APP) return result(DELETE_HUE_AREA_STATUS.IN_USE, "In use", { area });
    if (!changeable().includes(areaId)) return result(DELETE_HUE_AREA_STATUS.ASK_FIRST, "Ask first", { area });
    if (revisionOf(getWorld().hue, area) !== revision) return result(DELETE_HUE_AREA_STATUS.CHANGED_ELSEWHERE, "Changed elsewhere", { area });
    if (isForced(HUE_AREA_COMMANDS.DELETE, DELETE_HUE_AREA_STATUS.REFUSED)) return result(DELETE_HUE_AREA_STATUS.REFUSED, "Refused", { area });
    if (isForced(HUE_AREA_COMMANDS.DELETE, DELETE_HUE_AREA_STATUS.UNKNOWN)) {
      const wasChosen = letGoOf(area);
      remember(HUE_AREA_UNDO_OF.DELETE, area, area, wasChosen);
      return { ...result(DELETE_HUE_AREA_STATUS.UNKNOWN, "Nobody saw the end"), areas: null };
    }
    remember(HUE_AREA_UNDO_OF.DELETE, area, area, remove(area));
    return result(DELETE_HUE_AREA_STATUS.DELETED, "Deleted");
  },

  [HUE_AREA_COMMANDS.UNDO]: ({ undoId }) => {
    const { hue } = getWorld();
    const step = hue.areaUndo;
    if (!step || step.id !== undoId) return result(UNDO_HUE_AREA_STATUS.EXPIRED, "Nothing to take back");
    const stopped = noBridge();
    if (stopped) return result(stopped.code, stopped.message);
    const area = find(step.areaId);
    if (step.of !== HUE_AREA_UNDO_OF.DELETE && !area) {
      forgetUndo();
      return result(UNDO_HUE_AREA_STATUS.GONE, "No such area");
    }
    if (step.of === HUE_AREA_UNDO_OF.CREATE && area) {
      remove(area);
      forgetUndo();
      return result(UNDO_HUE_AREA_STATUS.UNDONE, "Taken back");
    }
    if (step.of === HUE_AREA_UNDO_OF.DELETE && area) {
      settle();
      return result(UNDO_HUE_AREA_STATUS.UNDONE, "It was never gone", { area });
    }
    const before = step.before as MockHueArea;
    if (step.of === HUE_AREA_UNDO_OF.EDIT && area) {
      change((areas) => areas.map((other) => (other.id === area.id ? before : other)));
      forgetUndo();
      return result(UNDO_HUE_AREA_STATUS.UNDONE, "Taken back", { area: find(area.id) });
    }
    const id = `${before.id}-again-${step.id}`;
    change((areas) => [...areas, { ...before, id }]);
    const { roomMap, roomLayouts, hueBridgeSyncedPositions = {}, lastHueAreaId } = saved();
    const { [before.id]: lastKnown, ...others } = hueBridgeSyncedPositions;
    patchShellStateAsRust({
      ...(roomMap ? { roomMap: movedArea(roomMap, before.id, id) } : {}),
      ...(roomLayouts ? { roomLayouts: movedArea(roomLayouts, before.id, id) } : {}),
      hueBridgeSyncedPositions: lastKnown ? { ...others, [id]: lastKnown } : others,
      hueChangeableAreas: [...changeable(), id],
      ...(step.wasChosen && !lastHueAreaId ? { lastHueAreaId: id } : {}),
    });
    forgetUndo();
    return result(UNDO_HUE_AREA_STATUS.UNDONE, "Taken back", { area: find(id), replaced: before.id });
  },

  [HUE_AREA_COMMANDS.ALLOW]: ({ areaId }) => {
    allow(areaId);
    return status(ALLOW_HUE_AREA_STATUS.ALLOWED, "Allowed");
  },
} satisfies TypedHandlers;
