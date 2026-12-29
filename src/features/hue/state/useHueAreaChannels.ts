import { useCallback, useEffect, useRef, useState } from "react";

import {
  HUE_AREA_CHANNELS_STATUS,
  HUE_RUNTIME_STATES,
  HUE_RUNTIME_STATUS,
} from "@/shared/contracts/hue";

import {
  getHueAreaChannels,
  type HueOnboardingCommandStatus,
  type HueAreaChannelInfo,
  type HueBridgeSummary,
  type HuePairingCredentials,
} from "../hueOnboardingApi";
import { getHueHealth } from "../hueHealthApi";
import { shellStore } from "@/features/persistence/shellStore";
import { type HueAreaRead, readLightsInRooms } from "@/features/room-map/model/hueLightNumbers";
import { parseCommandError } from "@/shared/contracts/status";
import type { HueAreaChannelsRead } from "../model/onboardingTypes";

export type { HueAreaChannelsRead };

export interface UseHueAreaChannelsResult {
  /** Of the chosen area alone: empty until that one has answered. */
  areaChannels: HueAreaChannelInfo[];
  channelsAreaId: string | null;
  isLoadingChannels: boolean;
  /** The last fetch's code, `null` before the first answer. Kept because an
   * empty area, an unreachable bridge and a parse failure all leave an empty
   * list, and the surface has to tell them apart. */
  channelsStatus: string | null;
  /** Whether `areaChannels` is the bridge's own arrangement; see
   *  `HueAreaChannelsRead.fromBridge`. */
  channelsFromBridge: boolean;
  /** Re-read the bridge's list; resolves with that read, `null` when there is
   *  nothing to read. A list fetched while a stream was running carries our
   *  own placements, not the bridge's. */
  refreshChannels: () => Promise<HueAreaChannelsRead | null>;
}

const NO_CHANNELS: HueAreaChannelInfo[] = [];

async function runtimeIsIdle(): Promise<boolean> {
  try {
    // A local runtime read in Rust — no bridge call.
    const health = await getHueHealth();
    return health?.stream?.status?.state === HUE_RUNTIME_STATES.IDLE;
  } catch (error) {
    console.warn(
      `[LumaSync] Hue runtime state unreadable, not trusting the channel list as the bridge's: ${parseCommandError(error).message}`,
    );
    return false;
  }
}

/** The rooms before the list: what the page draws it against is under the numbers in it by then. */
async function putInRooms(read: HueAreaRead): Promise<void> {
  try {
    await shellStore.update((stored) => readLightsInRooms(stored, read));
  } catch (error) {
    console.error(`[LumaSync] Hue lights not put into the rooms: ${parseCommandError(error).message}`);
  }
}

export function useHueAreaChannels(
  selectedBridge: HueBridgeSummary | null,
  credentials: HuePairingCredentials | null,
  selectedAreaId: string | null,
  /** Invoked when the channel fetch is rejected specifically by a bridge 403. */
  onAuthInvalid?: (status: HueOnboardingCommandStatus) => void,
): UseHueAreaChannelsResult {
  const [last, setLast] = useState<HueAreaChannelsRead | null>(null);
  const [isLoadingChannels, setIsLoadingChannels] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  // A read superseded by a newer one hands its waiters on rather than
  // answering them with a list the caller did not ask for.
  const waitersRef = useRef<Array<(read: HueAreaChannelsRead | null) => void>>([]);
  const settle = useCallback((read: HueAreaChannelsRead | null) => {
    const waiters = waitersRef.current;
    waitersRef.current = [];
    for (const resolve of waiters) resolve(read);
  }, []);

  const refreshChannels = useCallback(
    () =>
      new Promise<HueAreaChannelsRead | null>((resolve) => {
        waitersRef.current.push(resolve);
        setRefreshToken((n) => n + 1);
      }),
    [],
  );

  useEffect(() => () => settle(null), [settle]);

  // Handed on once the page is drawn from it: a pull works on the places the page shows.
  const [answer, setAnswer] = useState<HueAreaChannelsRead | null>(null);
  useEffect(() => {
    if (answer) settle(answer);
  }, [answer, settle]);

  // Held in a ref so an inline callback at the call site cannot widen the fetch
  // effect's dep array into a refetch-per-render loop.
  const onAuthInvalidRef = useRef(onAuthInvalid);
  onAuthInvalidRef.current = onAuthInvalid;

  // Load channels whenever the selected area or credentials change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshToken is a re-run trigger; bumping it re-reads the channels
  useEffect(() => {
    if (!selectedBridge || !credentials || !selectedAreaId) {
      setLast(null);
      settle(null);
      return;
    }

    let cancelled = false;
    const areaId = selectedAreaId;
    const { ip } = selectedBridge;
    const { username } = credentials;

    setIsLoadingChannels(true);
    void (async () => {
      try {
        const idleBefore = await runtimeIsIdle();
        const { status, channels } = await getHueAreaChannels(ip, username, areaId);
        const idleAfter = await runtimeIsIdle();
        if (cancelled) {
          return;
        }
        const answered =
          status.code === HUE_AREA_CHANNELS_STATUS.OK ||
          status.code === HUE_AREA_CHANNELS_STATUS.EMPTY;
        if (answered) {
          await putInRooms({ areaId, channels });
          if (cancelled) return;
        }
        // INVARIANT: an unreachable bridge must leave the list alone. The empty
        // array on that code means "no answer", not "no channels", and clearing
        // here is what makes a Wi-Fi blip look like a deleted area.
        if (status.code === HUE_AREA_CHANNELS_STATUS.UNREACHABLE) {
          setLast((was) => (was?.areaId === areaId ? { ...was, status: status.code } : { areaId, status: status.code, channels: [], fromBridge: false }));
          console.warn(
            `[LumaSync] Hue bridge unreachable, keeping last known channels: ${status.details ?? status.message}`,
          );
          settle({ areaId, status: status.code, channels: [], fromBridge: false });
          return;
        }
        const fromBridge = answered && idleBefore && idleAfter;
        const read = { areaId, status: status.code, channels, fromBridge };
        setLast(read);
        // Only the 403 escalates — a transient bridge failure must not prompt
        // a re-pair. An empty area is `HUE_AREA_CHANNELS_EMPTY`, not a failure.
        if (status.code === HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED) {
          // Spread, not rebuild: keeps the bridge's own message and details.
          // The literal re-pins `code` into the narrower onboarding union.
          onAuthInvalidRef.current?.({
            ...status,
            code: HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED,
          });
        } else if (status.code === HUE_AREA_CHANNELS_STATUS.FAILED) {
          console.warn(`[LumaSync] Hue area channel fetch failed: ${status.details ?? status.message}`);
        }
        setAnswer(read);
      } catch (error: unknown) {
        // The command itself never throws; this is the invoke layer rejecting —
        // an unregistered command or an IPC channel torn down mid-flight.
        if (cancelled) {
          return;
        }
        const read = { areaId, status: HUE_AREA_CHANNELS_STATUS.FAILED, channels: [], fromBridge: false };
        setLast(read);
        console.warn(`[LumaSync] Hue area channel invoke rejected: ${parseCommandError(error).message}`);
        settle(read);
      } finally {
        if (!cancelled) {
          setIsLoadingChannels(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedBridge, credentials, selectedAreaId, refreshToken, settle]);

  // INVARIANT: one area's lamps are never handed on as another's: they are written under the chosen one's id, on the
  // bridge and in the room.
  const shown = last?.areaId === selectedAreaId ? last : null;
  return {
    areaChannels: shown?.channels ?? NO_CHANNELS,
    channelsAreaId: shown?.areaId ?? null,
    isLoadingChannels,
    channelsStatus: shown?.status ?? null,
    channelsFromBridge: shown?.fromBridge ?? false,
    refreshChannels,
  };
}
