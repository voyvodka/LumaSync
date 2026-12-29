// The Hue lamps by their names, as the bridge tells them. Reads alone: unlike the room's page it puts nothing into the
// rooms.
import { getHueAreaChannels, getHueLightNames } from "@/features/hue/hueOnboardingApi";
import { isHuePaired } from "@/features/hue/model/hueStartConfig";
import { cachedHueLights, hueLightCacheKey, storeHueLights } from "@/features/hue/state/hueLightCache";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { factsOf, lookOf } from "@/features/looks/model/lookFacts";
import { readKnownLooks } from "@/features/looks/state/knownLooks";
import { lightsOnShow } from "@/features/room-map/model/hueChannelScope";
import type { HueAreaRead } from "@/features/room-map/model/hueLightNumbers";
import type { RoomsRead } from "@/features/room-map/state/roomWriter";
import { channelLampFamily } from "@/features/room-view/model/lampFamily";
import { stripsOf } from "@/features/strips/model/stripSelectors";
import { HUE_AREA_CHANNELS_STATUS, HUE_LIGHT_NAMES_STATUS, type HueAreaChannelInfo, type HueLightName } from "@/shared/contracts/hue";
import type { ShellState } from "@/shared/contracts/shell";
import { parseCommandError } from "@/shared/contracts/status";

import { wholeRoom } from "../model/describe";
import { type LampChannel, type LampFact, lampsOf, type LightFacts } from "../model/things";

/** A bridge that is away holds no call up longer: the lamps then go by the names the room has for them. */
const WAIT_MS = 3000;
/** For the calls that come one after another, and for as long as a bridge does not answer. */
const KEPT_MS = 60_000;
const AGAIN_MS = 15_000;

interface Area {
  read: HueAreaRead;
  lamps: readonly LampFact[];
}
interface Known {
  of: string;
  at: number;
  /** The last clean answer. It outlives a bridge that goes away, or the same room would read as another. */
  area: Area | null;
  isAway: boolean;
}
let known: Known | null = null;

/** Test seam: what was read is module state. */
export function __forgetLamps(): void {
  known = null;
}

async function namesOf(ip: string, key: string, channels: readonly HueAreaChannelInfo[]): Promise<readonly HueLightName[]> {
  const ids = [...new Set(channels.flatMap((channel) => channel.lightIds))].sort();
  if (ids.length === 0) return [];
  const kept = cachedHueLights(hueLightCacheKey(ip, ids));
  if (kept) return kept;
  const { status, lights } = await getHueLightNames(ip, key, ids);
  if (status.code !== HUE_LIGHT_NAMES_STATUS.OK) return [];
  storeHueLights(hueLightCacheKey(ip, ids), lights);
  return lights;
}

async function lampsOfArea(ip: string, key: string, areaId: string): Promise<Area | null> {
  const { status, channels } = await getHueAreaChannels(ip, key, areaId);
  if (status.code !== HUE_AREA_CHANNELS_STATUS.OK && status.code !== HUE_AREA_CHANNELS_STATUS.EMPTY) return null;
  const lights = await namesOf(ip, key, channels);
  const archetypes = Object.fromEntries(lights.map((light) => [light.id, light.archetype]));
  // The bridge gives a light a channel for each of its colours.
  const zones = new Map<string, number>();
  for (const id of channels.flatMap((channel) => channel.lightIds)) zones.set(id, (zones.get(id) ?? 0) + 1);
  const asKept = channels.map((channel) => ({ ...channel, channelIndex: channel.index, entertainmentAreaId: areaId }));
  const lamps = lampsOf(asKept, (own) => {
    const { lightIds } = own[0]!;
    const names = lights.filter((light) => lightIds.includes(light.id)).map((light) => light.name);
    const places = own.map(({ positionX: x, positionY: y, positionZ: z }) => ({ x, y, z }));
    return { name: names.join(", ") || null, family: names.length > 0 ? channelLampFamily(lightIds, archetypes, zones) : null, places };
  });
  return { read: { areaId, channels }, lamps };
}

export function bridgeOf(stored: ShellState): { ip: string; key: string } | null {
  const ip = stored.lastHueBridge?.ip;
  // An empty app key is the keychain's signal; the commands resolve it there.
  return ip && isHuePaired(stored) ? { ip, key: stored.hueAppKey ?? "" } : null;
}

async function readArea(stored: ShellState, isForWrite: boolean): Promise<Known | null> {
  const [bridge, areaId] = [bridgeOf(stored), stored.lastHueAreaId];
  if (!bridge || !areaId) return null;
  const of = `${bridge.ip}|${areaId}`;
  const before = known?.of === of ? known : null;
  const kept = before?.isAway ? AGAIN_MS : isForWrite ? 0 : KEPT_MS;
  if (before && Date.now() - before.at < kept) return before;
  let waited: ReturnType<typeof setTimeout> | undefined;
  const area = await Promise.race([
    lampsOfArea(bridge.ip, bridge.key, areaId).catch((error: unknown) => {
      console.warn(`[LumaSync] Hue lamps not read for a call: ${parseCommandError(error).message}`);
      return null;
    }),
    new Promise<null>((resolve) => (waited = setTimeout(() => resolve(null), WAIT_MS))),
  ]);
  clearTimeout(waited);
  known = { of, at: Date.now(), area: area ?? before?.area ?? null, isAway: area === null };
  return known;
}

async function looksNow(): Promise<LightFacts["looks"]> {
  const rows = (lightsStore.store.get().snapshot?.lights ?? []).filter(({ device }) => device !== null);
  if (rows.length === 0) return undefined;
  const known = await readKnownLooks();
  return new Map(
    rows.flatMap((row) => {
      const { look } = lookOf(factsOf(row), known);
      return look === null ? [] : [[row.id, look] as const];
    }),
  );
}

/** What of the lights the rooms are read with. `isForWrite`: the numbers in it go into the file, so they are asked for
 *  anew; older ones would put the lamps back under numbers the bridge has given to others since. */
export async function readLightFacts({ stored, rooms }: RoomsRead, isForWrite = false): Promise<LightFacts> {
  const areaId = stored.lastHueAreaId ?? null;
  const bridgeConfigured = bridgeOf(stored) !== null;
  const inOpenRoom = () =>
    lampsOf(
      lightsOnShow(wholeRoom(rooms.open).hueChannels, areaId, bridgeConfigured).map((light): LampChannel => ({ ...light, entertainmentAreaId: light.entertainmentAreaId ?? areaId })),
      () => ({ name: null, family: null, places: null }),
    );
  const answer = await readArea(stored, isForWrite);
  const read = isForWrite && answer?.isAway ? null : (answer?.area?.read ?? null);
  return { areaId, bridgeConfigured, read, lamps: answer?.area?.lamps ?? inOpenRoom(), strips: stripsOf(stored), looks: await looksNow() };
}
