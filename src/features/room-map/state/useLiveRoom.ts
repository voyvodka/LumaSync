import { useEffect, useMemo, useRef } from "react";

import { useLightRows } from "@/features/lights/state/lightsStore";
import { useRunningLightingMode } from "@/features/mode/state/lightingControl";
import { usePreviewOn } from "@/features/preview/state/previewSessionStore";
import { useRoomLights } from "@/features/room-view/state/useRoomLights";
import type { LiveLights } from "@/features/room-view/ui/RoomView3D";
import { useWindowPresence } from "@/features/shell/windowVisibility";
import { LIGHT_STATE, type LightId, type LightRow } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { prefersReducedMotion } from "@/shared/lib/motion";

import { everySegment } from "../model/hueLamps";
import { hueChannelObjectId, usbStripObjectId } from "../model/objectId";
import { unlitStrips, type UsbStripStatus } from "./useUsbStripStatus";

export interface LiveRoom {
  live: LiveLights;
  /** The strips drawn dark whatever runs, by object id: those that cannot be lit, and once it is known what
   *  the run drives, those it leaves out. */
  unlit: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();
const isAnyLit = (rows: readonly LightRow[] | null) => rows?.some(({ state }) => state === LIGHT_STATE.LIT) ?? false;

/**
 * The strips and lamps of the room in the colours they have now, while a mode runs and the room is seen: a covered
 * window stops it at once, though the room itself is kept a while. The preview has the same colours over
 * the screen, so the room stands still under it.
 */
export function useLiveRoom(config: RoomMapConfig, stripStatus: UsbStripStatus["stripStatus"]): LiveRoom {
  const strips = config.usbStrips;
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
  /** Each zone of a lamp by the channel it is sent as. */
  const zones = useMemo(
    () => new Map(everySegment(config).flatMap((zone): [number, string][] => (zone.channelId == null ? [] : [[zone.channelId, hueChannelObjectId(zone.channelIndex)]]))),
    [config],
  );
  const runs = running !== null && running.kind !== LIGHTING_MODE_KIND.OFF;
  const { driven, listen } = useRoomLights(runs && presence === "visible" && !previewOn && lights.size + zones.size > 0 && !prefersReducedMotion());

  // The run's own word where the room asks for its colours, and else how the lights are. The list and the mode
  // come one after the other: a list with nothing lit says nothing of a mode that runs.
  const isLit = useLightRows(isAnyLit);
  const leftOut = useMemo(() => {
    if (!runs || (driven === null && !isLit)) return null;
    const ids = strips.filter((strip) => {
      const { id, lit } = stripStatus(strip);
      return id !== null && !(driven ? driven.has(id) : lit);
    });
    return new Set(ids.map((strip) => usbStripObjectId(strip.stripId)));
  }, [runs, driven, isLit, strips, stripStatus]);
  // Held while nothing says it, an Off above all: one left out would light up there to go out with the others.
  const lastOut = useRef(NONE);
  useEffect(() => {
    if (leftOut) lastOut.current = leftOut;
  }, [leftOut]);
  const unlit = useMemo(
    () => new Set([...unlitStrips(strips, stripStatus), ...(leftOut ?? lastOut.current)]),
    [strips, stripStatus, leftOut],
  );

  const live = useMemo<LiveLights>(
    () => ({
      listen: (draw) =>
        listen((colours) =>
          draw(colours && new Map([
            ...[...lights].flatMap(([objectId, id]) => {
              const own = colours.strips.get(id);
              return own ? [[objectId, own] as const] : [];
            }),
            ...[...colours.lamps].flatMap(([channel, own]) => {
              const objectId = zones.get(channel);
              return objectId === undefined ? [] : [[objectId, own] as const];
            }),
          ])),
        ),
    }),
    [listen, lights, zones],
  );
  return { live, unlit };
}
