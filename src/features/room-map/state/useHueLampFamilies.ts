import { useEffect, useMemo, useState } from "react";

import { getHueLightNames, type HueAreaChannelInfo } from "@/features/hue/hueOnboardingApi";
import {
  __resetHueLightCache,
  cachedHueLights,
  hueLightCacheKey,
  storeHueLights,
} from "@/features/hue/state/hueLightCache";
import { shellStore } from "@/features/persistence/shellStore";
import { channelLampFamily, type LampFamily } from "@/features/room-view/model/lampFamily";
import { HUE_LIGHT_NAMES_STATUS, type HueLightName } from "@/shared/contracts/hue";
import { parseCommandError } from "@/shared/contracts/status";

/** Test seam — the cache is module state, shared with the light names. */
export function __resetHueLampFamilyCache(): void {
  __resetHueLightCache();
  last = { ids: "", families: NONE };
}

const NONE: ReadonlyMap<number, LampFamily> = new Map();
/** As read last. The room opened again starts with them: without, every lamp was built as a bulb and then once more. */
let last = { ids: "", families: NONE };

const archetypesOf = (lights: readonly HueLightName[]): Readonly<Record<string, string | null>> =>
  Object.fromEntries(lights.map((light) => [light.id, light.archetype]));

/** Each Hue channel's lamp shape (channel index → family), read from the bridge only while
 *  the room is open: the view draws by it and the inspector names it. It shares the light names'
 *  session cache, so the Hue page's read serves it and its Revalidate refreshes it.
 *  Until the first answer lands, or without one, the map is empty and every light draws as a bulb. */
export function useHueLampFamilies(channels: readonly HueAreaChannelInfo[]): ReadonlyMap<number, LampFamily> {
  const lightIds = useMemo(() => [...new Set(channels.flatMap((channel) => channel.lightIds))].sort(), [channels]);
  const [archetypes, setArchetypes] = useState<{ ids: string; value: Readonly<Record<string, string | null>> } | null>(null);
  const idsKey = lightIds.join(",");

  // biome-ignore lint/correctness/useExhaustiveDependencies: idsKey stands for lightIds
  useEffect(() => {
    if (lightIds.length === 0) return;
    let cancelled = false;
    void shellStore
      .load()
      .then(async (state) => {
        const ip = state.lastHueBridge?.ip;
        if (!ip) return;
        const key = hueLightCacheKey(ip, lightIds);
        const cached = cachedHueLights(key);
        if (cached) {
          if (!cancelled) setArchetypes({ ids: idsKey, value: archetypesOf(cached) });
          return;
        }
        // An empty app key is the keychain signal; the command resolves it there.
        const response = await getHueLightNames(ip, state.hueAppKey ?? "", lightIds);
        if (response.status.code !== HUE_LIGHT_NAMES_STATUS.OK) {
          console.warn(
            `[LumaSync] Hue lamp shapes not read (${response.status.code}): ${response.status.details ?? response.status.message}`,
          );
          return;
        }
        // Kept even when the view closed meanwhile, so reopening it does not ask again.
        storeHueLights(key, response.lights);
        if (!cancelled) setArchetypes({ ids: idsKey, value: archetypesOf(response.lights) });
      })
      .catch((error: unknown) => {
        if (!cancelled) console.warn(`[LumaSync] Hue lamp shapes not read: ${parseCommandError(error).message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  return useMemo(() => {
    if (archetypes?.ids !== idsKey) return channels.length === 0 || last.ids === idsKey ? last.families : NONE;
    // The bridge gives a light a channel for each of its colours.
    const zones = new Map<string, number>();
    for (const id of channels.flatMap((channel) => channel.lightIds)) zones.set(id, (zones.get(id) ?? 0) + 1);
    const read = new Map(channels.map((channel) => [channel.index, channelLampFamily(channel.lightIds, archetypes.value, zones)]));
    const same = read.size === last.families.size && [...read].every(([index, family]) => last.families.get(index) === family);
    last = { ids: idsKey, families: same ? last.families : read };
    return last.families;
  }, [archetypes, channels, idsKey]);
}
