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
  last = { ids: "", families: NONE, names: NO_NAMES };
}

const NONE: ReadonlyMap<number, LampFamily> = new Map();
const NO_NAMES: ReadonlyMap<number, string> = new Map();

export interface HueLamps {
  /** Each channel's shape, by its index. */
  families: ReadonlyMap<number, LampFamily>;
  /** What the bridge calls it; none until it has said. */
  names: ReadonlyMap<number, string>;
}
/** As read last. The room opened again starts with them: without, every lamp was built as a bulb and then once more. */
let last: HueLamps & { ids: string } = { ids: "", families: NONE, names: NO_NAMES };

const archetypesOf = (lights: readonly HueLightName[]): Readonly<Record<string, string | null>> =>
  Object.fromEntries(lights.map((light) => [light.id, light.archetype]));

const sameEntries = <V,>(a: ReadonlyMap<number, V>, b: ReadonlyMap<number, V>) => a.size === b.size && [...a].every(([index, value]) => b.get(index) === value);

export function lampsAsRead(channels: readonly HueAreaChannelInfo[], lights: readonly HueLightName[]): HueLamps {
  const archetypes = archetypesOf(lights);
  // The bridge gives a light a channel for each of its colours.
  const zones = new Map<string, number>();
  for (const id of channels.flatMap((channel) => channel.lightIds)) zones.set(id, (zones.get(id) ?? 0) + 1);
  const families = new Map(channels.map((channel) => [channel.index, channelLampFamily(channel.lightIds, archetypes, zones)]));
  const names = new Map(
    channels.flatMap(({ index, lightIds: ids }): [number, string][] => {
      const own = lights.filter(({ id }) => ids.includes(id)).flatMap(({ name }) => name || []);
      return own.length > 0 ? [[index, own.join(", ")]] : [];
    }),
  );
  return { families, names };
}

/** Each Hue channel's lamp shape and name, read from the bridge only while
 *  the room is open: the view draws by the shape and the inspector names it. It shares the light names'
 *  session cache, so the Hue page's read serves it and its Revalidate refreshes it.
 *  Until the first answer lands, or without one, the maps are empty and every light draws as a bulb. */
export function useHueLampFamilies(channels: readonly HueAreaChannelInfo[]): HueLamps {
  const lightIds = useMemo(() => [...new Set(channels.flatMap((channel) => channel.lightIds))].sort(), [channels]);
  const [known, setKnown] = useState<{ ids: string; lights: readonly HueLightName[] } | null>(null);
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
          if (!cancelled) setKnown({ ids: idsKey, lights: cached });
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
        if (!cancelled) setKnown({ ids: idsKey, lights: response.lights });
      })
      .catch((error: unknown) => {
        if (!cancelled) console.warn(`[LumaSync] Hue lamp shapes not read: ${parseCommandError(error).message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  return useMemo(() => {
    if (known?.ids !== idsKey) return channels.length === 0 || last.ids === idsKey ? last : { families: NONE, names: NO_NAMES };
    const { families: read, names } = lampsAsRead(channels, known.lights);
    // The same maps while they say the same: the room is built again for a new one.
    last = { ids: idsKey, families: sameEntries(read, last.families) ? last.families : read, names: sameEntries(names, last.names) ? last.names : names };
    return last;
  }, [known, channels, idsKey]);
}
