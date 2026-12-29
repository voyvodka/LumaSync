import { useCallback, useEffect, useRef, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import type { HueChannelPlacementOverride } from "@/shared/contracts/hue";
import { DEFAULT_ROOM_MAP, hueChannelsForArea, mergeHueChannels } from "@/shared/contracts/roomMap";
import type { HueChannelPlacement, HueZone, RoomMapConfig } from "@/shared/contracts/roomMap";
import { useTransientFlag } from "@/shared/lib/useTransientFlag";

/** The saved placements, zones and pushed arrangement the Hue page shows for `selectedAreaId`,
 *  and the writes of the two it edits. Spread onto `HuePage`. */
export function useHuePlacements(selectedAreaId: string | null) {
  const [channelPlacements, setChannelPlacements] = useState<HueChannelPlacement[]>([]);
  const [syncedPositions, setSyncedPositions] = useState<HueChannelPlacementOverride[] | undefined>();
  const [hueZones, setHueZones] = useState<HueZone[]>([]);
  const hueChannelPersistError = useTransientFlag();
  // What was sent for one area can land with another one chosen.
  const shownAreaRef = useRef(selectedAreaId);
  shownAreaRef.current = selectedAreaId;

  // Load placements from shellStore on mount and when selectedAreaId changes
  useEffect(() => {
    let cancelled = false;
    const show = (roomMap: RoomMapConfig | undefined) => {
      const stored = roomMap?.hueChannels ?? [];
      setChannelPlacements(selectedAreaId ? hueChannelsForArea(stored, selectedAreaId) : stored);
      setHueZones(roomMap?.zones ?? []);
    };
    // A read of the area numbers the lights in the file before the page is handed the new list.
    let shown = false;
    const stop = shellStore.onSaved((saved) => {
      if (!("roomMap" in saved)) return;
      shown = true;
      show(saved.roomMap);
      if (selectedAreaId && saved.hueBridgeSyncedPositions) setSyncedPositions(saved.hueBridgeSyncedPositions[selectedAreaId]);
    });
    shellStore
      .load()
      .then((state) => {
        if (cancelled) return;
        if (!shown) show(state.roomMap);
        setSyncedPositions(
          selectedAreaId ? state.hueBridgeSyncedPositions?.[selectedAreaId] : undefined,
        );
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] Devices: loading room-map placements failed:", error);
      });
    return () => {
      cancelled = true;
      stop();
    };
  }, [selectedAreaId]);

  const handlePositionChange = useCallback(async (updated: HueChannelPlacement[]) => {
    // Stamped here rather than in the panel: the panel is handed one area's
    // channels and has no reason to know which, but the merge cannot tell two
    // areas' channel 0 apart without it.
    const scoped = selectedAreaId
      ? updated.map((p) => ({ ...p, entertainmentAreaId: selectedAreaId }))
      : updated;
    if (shownAreaRef.current === selectedAreaId) setChannelPlacements(scoped);
    try {
      // Through `update`, not load-then-save: a save replaces the whole
      // `roomMap` key, so a USB strip or LED count written between the read
      // and the save would be reverted.
      await shellStore.update((current) => {
        const roomMap: RoomMapConfig = {
          ...(current.roomMap ?? DEFAULT_ROOM_MAP),
          hueChannels: mergeHueChannels(current.roomMap?.hueChannels ?? [], scoped),
        };
        return { roomMap };
      });
      hueChannelPersistError.clear();
    } catch (e) {
      console.error("[LumaSync] handlePositionChange failed", e);
      hueChannelPersistError.raise();
    }
  }, [hueChannelPersistError, selectedAreaId]);

  /** Recorded per area: two areas' arrangements are pushed independently, and a
   *  single snapshot would report one of them wrong. */
  const handleSyncedPositionsChange = useCallback(
    async (snapshot: HueChannelPlacementOverride[]) => {
      if (!selectedAreaId) return;
      const areaId = selectedAreaId;
      if (shownAreaRef.current === areaId) setSyncedPositions(snapshot);
      try {
        await shellStore.update((current) => ({
          hueBridgeSyncedPositions: {
            ...(current.hueBridgeSyncedPositions ?? {}),
            [areaId]: snapshot,
          },
        }));
      } catch (e) {
        console.error("[LumaSync] handleSyncedPositionsChange failed", e);
      }
    },
    [selectedAreaId],
  );

  return {
    channelPlacements,
    onPositionChange: handlePositionChange,
    syncedPositions,
    onSyncedPositionsChange: handleSyncedPositionsChange,
    persistError: hueChannelPersistError.active,
    zones: hueZones,
  };
}
