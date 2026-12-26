import type { TFunction } from "i18next";

import { getHueAreaChannels, getHueLightNames } from "@/features/hue/hueOnboardingApi";
import { cachedHueLights, hueLightCacheKey, storeHueLights } from "@/features/hue/state/hueLightCache";
import { asksOf, lampsOf } from "@/features/light-area/model/lampParts";
import { sayOnScreenTrouble, setOnScreen } from "@/features/light-area/state/onScreenStore";
import { shellStore } from "@/features/persistence/shellStore";
import { HUE_AREA_CHANNELS_STATUS, HUE_LIGHT_NAMES_STATUS, type HueAreaChannelInfo, type HueLightName } from "@/shared/contracts/hue";
import { ON_SCREEN_STATUS, type OpenOnScreenPayload } from "@/shared/contracts/onScreen";
import { type HueChannelPlacement, type HueFixture, hueChannelsForArea } from "@/shared/contracts/roomMap";
import { parseCommandError } from "@/shared/contracts/status";

import { type LightNames, lightNames } from "../model/lightNames";
import { takeLightsFromOutside } from "./roomWriter";
import { lampsAsRead } from "./useHueLampFamilies";

export interface LampSources {
  areaChannels: readonly HueAreaChannelInfo[];
  /** The area's lamps as they stand in the room. */
  placed: readonly HueChannelPlacement[];
  families: ReadonlyMap<number, HueFixture>;
  names: LightNames;
}

/** All of the area's lamps for the bar on the screen, the one of `channelId` picked. */
export function areaOnScreen(areaId: string, channelId: number, { areaChannels, placed, families, names }: LampSources): OpenOnScreenPayload {
  const lamps = lampsOf(areaChannels).map((parts) => {
    const [first] = parts;
    const light = placed.find((one) => one.channelId === first.channelId) ?? { channelIndex: first.index, channelId: first.channelId };
    return { name: names.lamp(light), channelIds: parts.map((part) => part.channelId) };
  });
  return { show: "area", areaId, channelId, lamps, lights: asksOf(areaChannels, families) };
}

async function namesOf(ip: string, key: string, channels: readonly HueAreaChannelInfo[]): Promise<readonly HueLightName[]> {
  const ids = [...new Set(channels.flatMap((channel) => channel.lightIds))].sort();
  const kept = cachedHueLights(hueLightCacheKey(ip, ids));
  if (kept || ids.length === 0) return kept ?? [];
  const { status, lights } = await getHueLightNames(ip, key, ids);
  if (status.code !== HUE_LIGHT_NAMES_STATUS.OK) return [];
  storeHueLights(hueLightCacheKey(ip, ids), lights);
  return lights;
}

/** Sets the first lamp of the area on the real screen, from a page that knows nothing of the lamps: they are read as
 *  it is pressed. */
export async function setFirstLampOnScreen(t: TFunction): Promise<void> {
  try {
    const { lastHueBridge, hueAppKey, lastHueAreaId: areaId } = await shellStore.load();
    const [ip, key] = [lastHueBridge?.ip, hueAppKey ?? ""];
    if (!ip || !areaId) return sayOnScreenTrouble(ON_SCREEN_STATUS.NO_LIGHT);
    const { status, channels } = await getHueAreaChannels(ip, key, areaId);
    const [first] = channels;
    if (status.code !== HUE_AREA_CHANNELS_STATUS.OK || !first) return sayOnScreenTrouble(ON_SCREEN_STATUS.NO_LIGHT);
    const [lights] = await Promise.all([
      namesOf(ip, key, channels).catch((error: unknown) => {
        console.warn(`[LumaSync] Hue lamps go by their numbers on the screen: ${parseCommandError(error).message}`);
        return [];
      }),
      // Where a lamp looks is kept in its record, and one the room has never seen has none yet.
      takeLightsFromOutside({ areaId, channels }),
    ]);
    const { roomMap } = await shellStore.load();
    const { families, names } = lampsAsRead(channels, lights);
    const placed = hueChannelsForArea(roomMap?.hueChannels ?? [], areaId);
    await setOnScreen(areaOnScreen(areaId, first.channelId, { areaChannels: channels, placed, families, names: lightNames(names, [], t) }));
  } catch (error) {
    console.error(`[LumaSync] no lamp is set on the screen: ${parseCommandError(error).message}`);
    sayOnScreenTrouble(ON_SCREEN_STATUS.NO_LIGHT);
  }
}
