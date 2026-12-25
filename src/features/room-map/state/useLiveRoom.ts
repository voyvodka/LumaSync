import { useMemo } from "react";

import { useRunningLightingMode } from "@/features/mode/state/lightingControl";
import { usePreviewOn } from "@/features/preview/state/previewSessionStore";
import { useRoomLights } from "@/features/room-view/state/useRoomLights";
import type { LiveStrips } from "@/features/room-view/ui/RoomView3D";
import { useWindowPresence } from "@/features/shell/windowVisibility";
import type { LightId } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";
import { prefersReducedMotion } from "@/shared/lib/motion";

import { usbStripObjectId } from "../model/objectId";
import { unlitStrips, type UsbStripStatus } from "./useUsbStripStatus";

export interface LiveRoom {
  live: LiveStrips;
  /** The strips drawn dark whatever runs, by object id: those that cannot be lit, and once it is known what
   *  the run drives, those it leaves out. */
  unlit: ReadonlySet<string>;
}

/**
 * The strips of the room in the colours they have now, while a mode runs and the room is seen: a covered
 * window stops it at once, though the room itself is kept a while. The preview has the same colours over
 * the screen, so the room stands still under it.
 */
export function useLiveRoom(strips: readonly UsbStripPlacement[], stripStatus: UsbStripStatus["stripStatus"]): LiveRoom {
  const running = useRunningLightingMode();
  const presence = useWindowPresence();
  const previewOn = usePreviewOn();
  const lights = useMemo(
    () => new Map(strips.flatMap((strip): [string, LightId][] => {
      const { id } = stripStatus(strip);
      return id === null ? [] : [[usbStripObjectId(strip.stripId), id]];
    })),
    [strips, stripStatus],
  );
  const runs = running !== null && running.kind !== LIGHTING_MODE_KIND.OFF;
  const { driven, listen } = useRoomLights(runs && presence === "visible" && !previewOn && lights.size > 0 && !prefersReducedMotion());

  const unlit = useMemo(() => {
    const away = unlitStrips(strips, stripStatus);
    if (driven === null) return away;
    return new Set([...away, ...[...lights].flatMap(([objectId, id]) => (driven.has(id) ? [] : [objectId]))]);
  }, [strips, stripStatus, driven, lights]);

  const live = useMemo<LiveStrips>(
    () => ({
      listen: (draw) =>
        listen((colours) =>
          draw(colours && new Map([...lights].flatMap(([objectId, id]) => {
            const own = colours.get(id);
            return own ? [[objectId, own] as const] : [];
          }))),
        ),
    }),
    [listen, lights],
  );
  return { live, unlit };
}
