import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { HueAreaChannelInfo } from "@/features/hue/hueOnboardingApi";
import type { HueAreaChannelsRead } from "@/features/hue/model/onboardingTypes";
import {
  HUE_SYNC_STATE,
  bridgeSnapshot,
  deriveHueSyncState,
  differingChannelIds,
  sameSnapshot,
  snapshotAfterPush,
  toSyncSnapshot,
  type HueSyncState,
} from "@/features/hue/model/hueSyncState";
import { parseSkippedChannelIds } from "@/features/hue/model/hueWritebackResult";
import { updateHueChannelPositions } from "@/features/room-map/roomMapApi";
import { adoptBridgePlacement, resolveChannelPlacement } from "@/features/room-map/model/hueChannelSeeding";
import { HUE_AREA_CHANNELS_STATUS, HUE_RUNTIME_STATUS, type HueChannelPlacementOverride } from "@/shared/contracts/hue";
import { CHANNEL_WRITEBACK_STATUS, type HueChannelPlacement, type HueZone } from "@/shared/contracts/roomMap";

import { useBriefResult } from "./useBriefResult";

const DISMISS_MS = 3000;
/** Long enough to read which lamps the bridge kept. */
const DETAIL_DISMISS_MS = 8000;

export type BridgePlacesResult =
  | { kind: "saved" }
  | { kind: "savedPartial"; skippedIds: number[] }
  | { kind: "saveFailed"; code: string }
  | { kind: "pulled"; clampedIds: number[] }
  | { kind: "pullFailed" };

interface BridgePlacesInput {
  channels: HueAreaChannelInfo[];
  /** The area `channels` was read from. */
  channelsAreaId: string | null;
  isLoading: boolean;
  /** Its row is on the page. What came of a press goes with it. */
  isOpen: boolean;
  /** The last fetch's status code, `null` before the first answer. */
  channelsStatus: string | null;
  /** `channels` was read from the bridge with the runtime idle, so its positions
   *  are the bridge's rather than our own placements echoed back. */
  channelsFromBridge: boolean;
  placements: readonly HueChannelPlacement[];
  /** A channel bound to a zone stores its position relative to it, which is what the runtime reads. */
  zones: readonly HueZone[];
  onPositionChange: (updated: HueChannelPlacement[]) => Promise<void>;
  bridgeIp: string | undefined;
  /** `""` means "resolve from the OS keychain"; only `undefined` means no pairing exists. */
  username: string | undefined;
  areaId: string | undefined;
  /** The bridge's arrangement as last known for this area. Absent ⇒ never read or written from here. */
  syncedPositions: HueChannelPlacementOverride[] | undefined;
  /** Records the bridge's arrangement after a push, a pull, or a fresh read. */
  onSyncedPositionsChange?: (snapshot: HueChannelPlacementOverride[]) => Promise<void>;
  /** Re-reads the bridge's list. The pull adopts the read it resolves with — a
   *  list fetched while a stream was running carries our own placements. */
  onRefreshChannels: () => Promise<HueAreaChannelsRead | null>;
}

export interface BridgePlaces {
  syncState: HueSyncState;
  /** Different only because a zone holds lamps inside it: taking the bridge's arrangement again would change nothing. */
  isHeldByZone: boolean;
  canSave: boolean;
  /** The bridge has not said where the lamps of this area are, or not lately: there is nothing to go by. */
  isUnread: boolean;
  isSaving: boolean;
  isPulling: boolean;
  result: BridgePlacesResult | null;
  /** Both say whether the bridge or the room may be another one now. */
  save: () => Promise<boolean>;
  pull: () => Promise<boolean>;
}

/** What taking the bridge's arrangement leaves: each channel placed where the bridge has it, then
 *  held inside its room-map zone. */
function takeBridgeArrangement(
  bridgeChannels: readonly HueAreaChannelInfo[],
  placements: readonly HueChannelPlacement[],
  zones: readonly HueZone[],
): { adopted: HueChannelPlacement[]; resolved: HueChannelPlacement[] } {
  const adopted = bridgeChannels.map((ch) => adoptBridgePlacement(resolveChannelPlacement(ch, placements, zones), ch, zones));
  const resolved = bridgeChannels.map((ch) => resolveChannelPlacement(ch, adopted, zones));
  return { adopted, resolved };
}

/** The area's places as the bridge keeps them beside the room's: whether they are the same, and either taken for the other. */
export function useBridgePlaces({
  channels,
  channelsAreaId,
  isLoading,
  isOpen,
  channelsStatus,
  channelsFromBridge,
  placements,
  zones,
  onPositionChange,
  bridgeIp,
  username,
  areaId,
  syncedPositions,
  onSyncedPositionsChange,
  onRefreshChannels,
}: BridgePlacesInput): BridgePlaces {
  const [isSaving, setIsSaving] = useState(false);
  const [isPulling, setIsPulling] = useState(false);
  const [result, showResult] = useBriefResult<BridgePlacesResult>();
  // A press is about the area it was made in: with another one there, or its row gone, it has nothing to say.
  const shownIn = isOpen ? areaId : undefined;
  const opening = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another area, or none, is what clears it
  useEffect(() => {
    opening.current += 1;
    showResult(null);
  }, [shownIn, showResult]);
  const isUnread = isLoading || channelsAreaId !== areaId || channelsStatus === HUE_AREA_CHANNELS_STATUS.UNREACHABLE;
  const inRoom = useMemo(() => channels.map((ch) => resolveChannelPlacement(ch, placements, zones)), [channels, placements, zones]);

  // A pull reads the bridge first, and works on the room as it is by then.
  const roomRef = useRef({ placements, zones });
  roomRef.current = { placements, zones };
  const syncedPositionsRef = useRef(syncedPositions);
  syncedPositionsRef.current = syncedPositions;
  const onSyncedPositionsChangeRef = useRef(onSyncedPositionsChange);
  onSyncedPositionsChangeRef.current = onSyncedPositionsChange;

  // The bridge's own arrangement, when the list we hold is one. It is what the
  // verdict compares against, and it is recorded so the verdict survives a
  // later read that cannot be trusted (one made while lighting is on).
  const bridgeRead = useMemo(
    () => (channelsFromBridge && channelsStatus !== HUE_AREA_CHANNELS_STATUS.UNREACHABLE ? bridgeSnapshot(channels) : undefined),
    [channels, channelsFromBridge, channelsStatus],
  );
  useEffect(() => {
    if (!bridgeRead || sameSnapshot(bridgeRead, syncedPositionsRef.current)) return;
    void onSyncedPositionsChangeRef.current?.(bridgeRead);
  }, [bridgeRead]);
  const bridgeArrangement = bridgeRead ?? syncedPositions;

  const save = useCallback(async () => {
    // Under another area's id its lamps would be put where these stand.
    if (!bridgeIp || username === undefined || !areaId || isUnread) return false;
    const mine = opening.current;
    const say = (...said: Parameters<typeof showResult>) => mine === opening.current && showResult(...said);
    setIsSaving(true);
    showResult(null);
    try {
      const response = await updateHueChannelPositions({ channels: inRoom, bridgeIp, username, areaId });
      if (response.code !== HUE_RUNTIME_STATUS.CHANNEL_POSITIONS_UPDATED) {
        say({ kind: "saveFailed", code: response.code });
        return true;
      }
      // `details` is set only when the bridge skipped something.
      const skippedIds = parseSkippedChannelIds(response.details);
      void onSyncedPositionsChange?.(snapshotAfterPush(inRoom, bridgeArrangement, skippedIds));
      if (response.details) say({ kind: "savedPartial", skippedIds }, DETAIL_DISMISS_MS);
      else say({ kind: "saved" }, DISMISS_MS);
      // The bridge re-derives what it stored; read back what it actually holds.
      void onRefreshChannels();
      return true;
    } catch (err) {
      console.error("[LumaSync] Hue channel-position write-back failed:", err);
      say({ kind: "saveFailed", code: CHANNEL_WRITEBACK_STATUS.NETWORK_ERROR });
      return true;
    } finally {
      setIsSaving(false);
    }
  }, [bridgeIp, username, areaId, isUnread, inRoom, bridgeArrangement, onSyncedPositionsChange, onRefreshChannels, showResult]);

  /** Take the bridge's arrangement. Destructive — it replaces local placement —
   *  so it asks first. Gated on the runtime being off for the same reason the
   *  push is, and adopts only a fresh read that is the bridge's own: while a
   *  stream runs, the channel list carries our own placements. */
  const pull = useCallback(async () => {
    if (isUnread) return false;
    const mine = opening.current;
    const say = (...said: Parameters<typeof showResult>) => mine === opening.current && showResult(...said);
    setIsPulling(true);
    showResult(null);
    try {
      const read = await onRefreshChannels();
      if (!read?.fromBridge || read.areaId !== areaId || read.channels.length === 0) {
        console.warn(`[LumaSync] Hue pull skipped: no bridge-owned channel list (status ${read?.status ?? "none"})`);
        say({ kind: "pullFailed" });
        return false;
      }
      // `resolved` is what the room map will make of it, which is where a zone that cannot reach the
      // bridge's position shows.
      const { adopted, resolved } = takeBridgeArrangement(read.channels, roomRef.current.placements, roomRef.current.zones);
      const snapshot = bridgeSnapshot(read.channels);
      const kept = onPositionChange(adopted);
      void onSyncedPositionsChange?.(snapshot);
      const clampedIds = differingChannelIds(resolved, snapshot);
      say({ kind: "pulled", clampedIds }, clampedIds.length > 0 ? DETAIL_DISMISS_MS : DISMISS_MS);
      await kept;
      return true;
    } catch (err) {
      console.error("[LumaSync] Hue channel-position pull failed:", err);
      say({ kind: "pullFailed" });
      return false;
    } finally {
      setIsPulling(false);
    }
  }, [areaId, isUnread, onPositionChange, onSyncedPositionsChange, onRefreshChannels, showResult]);

  const syncState = deriveHueSyncState(inRoom, bridgeArrangement);
  const isHeldByZone =
    syncState === HUE_SYNC_STATE.LOCAL_AHEAD &&
    bridgeRead !== undefined &&
    differingChannelIds(inRoom, toSyncSnapshot(takeBridgeArrangement(channels, inRoom, zones).resolved)).length === 0;
  return {
    syncState,
    isHeldByZone,
    canSave: Boolean(bridgeIp && areaId) && username !== undefined && channels.length > 0,
    isUnread,
    isSaving,
    isPulling,
    result,
    save,
    pull,
  };
}
