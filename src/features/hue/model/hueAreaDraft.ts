import type { HueAreaChange, HueAreaChannelPlace, HueAreaDraft, HueAreaLight, HueAreaPlacedLight, HueAreaReadResult, HueAreaSpot } from "@/shared/contracts/hueAreas";
import { HUE_AREA_PLACE_FROM, HUE_AREA_SPOT_AT } from "@/shared/contracts/hueAreas";

import { isChannelOf } from "./hueAreaPlaces";

/** An area as the user is shaping it. Nothing of it is on the bridge until it is sent. */
export interface AreaDraft {
  name: string;
  /** Service ids. */
  ticked: ReadonlySet<string>;
  /** Only where the user picked one: any other light goes as the bridge or the guess has it. */
  spots: ReadonlyMap<string, HueAreaSpot>;
}

type Read = Pick<HueAreaReadResult, "area" | "lights" | "suggestedName">;

export function openDraft(read: Read, nameless: string): AreaDraft {
  const { area, lights, suggestedName } = read;
  return {
    name: area?.name ?? suggestedName ?? nameless,
    ticked: new Set(lights.filter((light) => (area ? light.inArea : light.suggested)).map(({ serviceId }) => serviceId)),
    spots: new Map(),
  };
}

/** The lights shown at once, and those of other Hue rooms, which fold away: an area is most often one room's. */
export function lightGroups({ area, lights }: Pick<Read, "area" | "lights">): { near: HueAreaLight[]; far: HueAreaLight[] } {
  const isIn = (light: HueAreaLight) => (area ? light.inArea : light.suggested);
  const rooms = new Set(lights.filter(isIn).map(({ roomId }) => roomId));
  // A light of no room says nothing of the others without one.
  const near = lights.filter((light) => isIn(light) || (light.roomId !== null && rooms.has(light.roomId)));
  return near.length === 0 ? { near: lights, far: [] } : { near, far: lights.filter((light) => !near.includes(light)) };
}

/** What the box beside a light says: a spot, or that it stands as the room has it. */
export function placeOf(light: HueAreaLight, draft: AreaDraft): HueAreaSpot | "asInRoom" {
  return draft.spots.get(light.serviceId) ?? (light.placeFrom === HUE_AREA_PLACE_FROM.ROOM ? "asInRoom" : light.spot);
}

export function isGuess(light: HueAreaLight, draft: AreaDraft): boolean {
  return light.placeFrom === HUE_AREA_PLACE_FROM.SPREAD && !draft.spots.has(light.serviceId);
}

/** What keeps it from being sent. */
export function missingIn(draft: AreaDraft): "name" | "lights" | null {
  if (draft.name.trim() === "") return "name";
  return draft.ticked.size === 0 ? "lights" : null;
}

function placedLight({ serviceId, points }: HueAreaLight, draft: AreaDraft): HueAreaPlacedLight {
  const spot = draft.spots.get(serviceId);
  return spot ? { serviceId, points, spot } : { serviceId, points };
}

export function newAreaOf({ lights }: Pick<Read, "lights">, draft: AreaDraft): HueAreaDraft {
  return {
    name: draft.name.trim(),
    lights: lights.filter(({ serviceId }) => draft.ticked.has(serviceId)).map((light) => placedLight(light, draft)),
  };
}

/** What differs from the area as it was read; `null` for nothing. */
export function changeOf({ area, lights }: Pick<Read, "area" | "lights">, draft: AreaDraft): HueAreaChange | null {
  if (area === null) return null;
  const isTicked = (light: HueAreaLight) => draft.ticked.has(light.serviceId);
  const moved = lights.flatMap((light) => {
    const spot = draft.spots.get(light.serviceId);
    return light.inArea && isTicked(light) && spot ? [{ serviceId: light.serviceId, spot }] : [];
  });
  const added = lights.filter((light) => !light.inArea && isTicked(light)).map((light) => placedLight(light, draft));
  const removed = lights.filter((light) => light.inArea && !isTicked(light)).map(({ serviceId }) => serviceId);
  const change: HueAreaChange = {
    ...(draft.name.trim() !== area.name && { name: draft.name.trim() }),
    ...(moved.length > 0 && { moved }),
    ...(added.length > 0 && { added }),
    ...(removed.length > 0 && { removed }),
  };
  return Object.keys(change).length > 0 ? change : null;
}

export const lightsComeOrGo = (change: HueAreaChange | null): boolean =>
  (change?.added?.length ?? 0) + (change?.removed?.length ?? 0) > 0;

/** How far the light goes, whole, to have its middle at the spot, as far as the walls let it (`moved_to` in
 *  `commands/hue/areas/place.rs`). */
function stepTo({ points }: HueAreaLight, spot: HueAreaSpot): { dx: number; dy: number } {
  const step = (axis: "x" | "y", to: number) => {
    const along = points.map((point) => point[axis]);
    const middle = along.reduce((sum, at) => sum + at, 0) / along.length;
    return Math.min(Math.max(to - middle, -1 - Math.min(...along)), 1 - Math.max(...along));
  };
  const [x, y] = HUE_AREA_SPOT_AT[spot];
  return { dx: step("x", x), dy: step("y", y) };
}

/** What a place may differ by and still be the one that was sent (`KEPT_WITHIN` in `assumptions.rs`). */
const KEPT_WITHIN = 0.005;

function standsAt(light: HueAreaLight | undefined, spot: HueAreaSpot): boolean {
  if (!light?.inArea || light.points.length === 0) return false;
  const { dx, dy } = stepTo(light, spot);
  return Math.abs(dx) <= KEPT_WITHIN && Math.abs(dy) <= KEPT_WITHIN;
}

/** The same wishes against a newer read, without what it already has: a light that stands at the spot
 *  picked for it needs no move. */
export function draftAgainst({ lights }: Pick<Read, "lights">, draft: AreaDraft): AreaDraft {
  const known = new Map(lights.map((light) => [light.serviceId, light]));
  return {
    name: draft.name,
    ticked: new Set([...draft.ticked].filter((serviceId) => known.has(serviceId))),
    spots: new Map([...draft.spots].filter(([serviceId, spot]) => !standsAt(known.get(serviceId), spot))),
  };
}

/** The channels where a picked spot has them, for a place the bridge did not take: the light whole with
 *  its middle at the spot. */
export function channelsAtSpots(
  channels: readonly HueAreaChannelPlace[],
  lights: readonly HueAreaLight[],
  spots: ReadonlyMap<string, HueAreaSpot>,
): HueAreaChannelPlace[] {
  const steps = lights.flatMap((light) => {
    const spot = spots.get(light.serviceId);
    return spot && light.points.length > 0 ? [{ serviceId: light.serviceId, ...stepTo(light, spot) }] : [];
  });
  // To the five decimals the bridge keeps.
  const kept = (at: number) => Math.round(at * 100_000) / 100_000;
  return channels.map((channel) => {
    const step = steps.find(({ serviceId }) => isChannelOf(channel.lightKey, serviceId));
    return step ? { ...channel, positionX: kept(channel.positionX + step.dx), positionY: kept(channel.positionY + step.dy) } : channel;
  });
}
