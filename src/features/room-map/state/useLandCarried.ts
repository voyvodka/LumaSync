import { useCallback } from "react";

import type { HueChannelPlacement } from "@/shared/contracts/roomMap";

import { landCarriedWith, type Raised } from "../model/carryLanding";
import type { Aside } from "../model/makeWay";
import { findScopedHueChannel } from "../model/hueChannelScope";
import { parseObjectId } from "../model/objectId";
import type { RoomMapDocument } from "./useRoomMapDocument";

/**
 * Where a piece carried across the room is put down on the plan, inside the walls: the scene's
 * origin is the room's middle, the plan's its top-left corner. False when it cannot be put down; true
 * hands the landing to the map, which may still keep it where it stood, and the view puts it back in
 * both cases. `dropInto` takes over a landing Hue light: true where it joined a zone, false where the
 * zone refused it, null where it was let go over none.
 */
export function useLandCarried(
  doc: Pick<RoomMapDocument, "apply" | "config" | "hueAreaId" | "scopedConfig">,
  dropInto?: (channel: HueChannelPlacement) => boolean | null,
) {
  const { apply, config, hueAreaId, scopedConfig } = doc;
  const { widthMeters, depthMeters } = scopedConfig.dimensions;
  return useCallback(
    (objectId: string, sceneX: number, sceneZ: number, turnDeg: number, riders: readonly string[] = [], raised?: Raised, pictures?: Aside) => {
      const cx = sceneX + widthMeters / 2;
      const cy = sceneZ + depthMeters / 2;
      const landed = landCarriedWith(config, objectId, cx, cy, turnDeg, riders, { hueAreaId }, raised, pictures);
      if (!landed) return false;
      const ref = parseObjectId(objectId);
      const light = ref?.kind === "hue" && landed.hueChannels ? findScopedHueChannel(landed.hueChannels, hueAreaId, ref.channelIndex) : undefined;
      const joined = light ? (dropInto?.(light) ?? null) : null;
      if (joined !== null) return joined;
      apply((cfg) => landCarriedWith(cfg, objectId, cx, cy, turnDeg, riders, { hueAreaId }, raised, pictures) ?? {});
      return true;
    },
    [apply, config, hueAreaId, widthMeters, depthMeters, dropInto],
  );
}
