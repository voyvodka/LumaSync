import { useCallback, useEffect, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { getHueAreaChannels, type HueAreaChannelInfo } from "@/features/hue/hueOnboardingApi";
import { HUE_AREA_CHANNELS_STATUS } from "@/shared/contracts/hue";

import { liveChannelIdSet } from "../model/hueChannelSeeding";
import type { HueAreaRead } from "../model/hueLightNumbers";
import { parseCommandError } from "@/shared/contracts/status";

export interface UseRoomMapHueChannelsArgs {
  /** The open room: another one opening is seeded too, in case the bridge answered in between. */
  roomId: string;
  /** Puts the lights read into the rooms; resolves once they are there (`useRoomMapState`). */
  takeLights: (read: HueAreaRead) => Promise<boolean>;
  /** Bumped once the file takes writes again after it refused the lights. */
  takeAgain: number;
  hueAreaId: string | null;
  hueBridgeConfigured: boolean;
  /** False while the persisted map is still loading — seeding into the default
   *  map would be overwritten by the load a moment later. */
  ready: boolean;
}

export interface UseRoomMapHueChannelsReturn {
  /** The area's channels as the bridge reports them — light counts and all.
   *  Empty until a clean read lands and the rooms have taken it: the numbers in it are the lights' new ones,
   *  and against a room under the old ones each would be read as another light. */
  areaChannels: HueAreaChannelInfo[];
  /** Last fetch's code, `null` before the first answer. */
  channelsStatus: string | null;
  isLoadingChannels: boolean;
  /** Bridge ids the area reports, or `null` when no clean read has landed. A
   *  placement outside a non-null set is a ghost; `null` marks nothing. An
   *  EMPTY set is a definite answer — the area really has no lights. */
  liveChannelIds: ReadonlySet<number> | null;
  refreshChannels: () => void;
}

/** Scoped to the area it came from: without that, switching areas would seed the
 *  previous area's channels under the new area's id. */
interface ChannelSnapshot {
  areaId: string;
  channels: HueAreaChannelInfo[];
  ids: Set<number>;
}

/** Not `useHueOnboarding`: a second copy of that state machine doubles its poll
 *  loop, which is why the editor stayed bridge-blind. Fetches on open and on
 *  demand, never on a timer. */
export function useRoomMapHueChannels({
  roomId,
  takeLights,
  takeAgain,
  hueAreaId,
  hueBridgeConfigured,
  ready,
}: UseRoomMapHueChannelsArgs): UseRoomMapHueChannelsReturn {
  const [snapshot, setSnapshot] = useState<ChannelSnapshot | null>(null);
  const [taken, setTaken] = useState<ChannelSnapshot | null>(null);
  const [channelsStatus, setChannelsStatus] = useState<string | null>(null);
  const [isLoadingChannels, setIsLoadingChannels] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  const refreshChannels = useCallback(() => {
    setRefreshToken((n) => n + 1);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshToken is a re-run trigger; bumping it re-reads the channels
  useEffect(() => {
    if (!hueBridgeConfigured || !hueAreaId) {
      setChannelsStatus(null);
      return;
    }
    const areaId = hueAreaId;

    let cancelled = false;
    setIsLoadingChannels(true);

    void shellStore
      .load()
      .then((state) => {
        const ip = state.lastHueBridge?.ip;
        if (!ip) return null;
        // An empty app key is the keychain signal, and the command resolves it
        // there — passing `""` is correct, not a missing credential.
        return getHueAreaChannels(ip, state.hueAppKey ?? "", areaId);
      })
      .then((response) => {
        if (cancelled || !response) return;
        const { status, channels } = response;
        setChannelsStatus(status.code);
        // INVARIANT: only a clean read says anything about which lights the area
        // has. Unreachable, unparseable and 403 all arrive as an empty array
        // meaning "no answer", and adopting one is what turns a Wi-Fi blip into
        // a map full of ghosts. EMPTY is the one legitimate empty answer.
        if (
          status.code === HUE_AREA_CHANNELS_STATUS.OK ||
          status.code === HUE_AREA_CHANNELS_STATUS.EMPTY
        ) {
          setSnapshot({ areaId, channels, ids: liveChannelIdSet(channels) });
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setChannelsStatus(HUE_AREA_CHANNELS_STATUS.FAILED);
        console.warn(`[LumaSync] Room map Hue channel fetch failed: ${parseCommandError(error).message}`);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingChannels(false);
      });

    return () => {
      cancelled = true;
    };
  }, [hueBridgeConfigured, hueAreaId, refreshToken]);

  // A snapshot taken for another area is not an answer about this one.
  const read = snapshot !== null && snapshot.areaId === hueAreaId ? snapshot : null;
  const current = taken !== null && taken.areaId === hueAreaId ? taken : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: roomId and takeAgain are triggers, not values read.
  useEffect(() => {
    if (!ready || read === null) return;
    let left = false;
    void takeLights(read).then((ok) => {
      if (ok && !left) setTaken(read);
    });
    return () => {
      left = true;
    };
  }, [read, ready, roomId, takeLights, takeAgain]);

  return {
    areaChannels: current?.channels ?? [],
    channelsStatus,
    isLoadingChannels,
    liveChannelIds: current?.ids ?? null,
    refreshChannels,
  };
}
