import { useEffect, useMemo, useRef } from "react";

import { useLightRows } from "@/features/lights/state/lightsStore";
import { useRunningLightingMode } from "@/features/mode/state/lightingControl";
import { isDevice } from "@/features/room-view/model/deviceLooks";
import { useRoomLights } from "@/features/room-view/state/useRoomLights";
import type { LiveLights } from "@/features/room-view/ui/RoomView3D";
import { useWindowPresence } from "@/features/shell/windowVisibility";
import { LIGHT_STATE, type LightId, type LightRow } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import { resolveHueFixture, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { prefersReducedMotion } from "@/shared/lib/motion";

import { brandOf } from "../model/brandLamps";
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
const DARK = new Uint8Array(3);

/** The one colour a lamp is drawn in, of all it shows. */
function meanOf(colours: Uint8Array): Uint8Array {
  const count = Math.floor(colours.length / 3);
  if (count < 2) return colours;
  const mean = [0, 1, 2].map((channel) => {
    let sum = 0;
    for (let i = channel; i < count * 3; i += 3) sum += colours[i]!;
    return Math.round(sum / count);
  });
  return Uint8Array.from(mean);
}

const isAnyLit = (rows: readonly LightRow[] | null) => rows?.some(({ state }) => state === LIGHT_STATE.LIT) ?? false;

/**
 * The strips and lamps of the room in the colours they have now, while a mode runs and the room is seen: a covered
 * window stops it at once, though the room itself is kept a while.
 */
export function useLiveRoom(config: RoomMapConfig, stripStatus: UsbStripStatus["stripStatus"]): LiveRoom {
  const strips = config.usbStrips;
  const running = useRunningLightingMode();
  const presence = useWindowPresence();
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
  /** The lamps of other brands, by the light each is. */
  const others = useMemo(
    () => new Map(config.hueChannels.flatMap((lamp): [string, LightId][] => {
      const id = brandOf(lamp)?.lightId;
      return id === undefined ? [] : [[hueChannelObjectId(lamp.channelIndex), id]];
    })),
    [config.hueChannels],
  );
  /** Those drawn zone by zone. */
  const zoned = useMemo(
    () => new Set(config.hueChannels.flatMap((lamp) => (isDevice(resolveHueFixture(lamp) ?? "") ? [hueChannelObjectId(lamp.channelIndex)] : []))),
    [config.hueChannels],
  );
  const runs = running !== null && running.kind !== LIGHTING_MODE_KIND.OFF;
  const { driven, listen } = useRoomLights(runs && presence === "visible" && lights.size + zones.size + others.size > 0 && !prefersReducedMotion());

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
            // One the run leaves out is dark, or it would glow as the rest do.
            ...[...others].map(([objectId, id]) => [objectId, zoned.has(objectId) ? (colours.strips.get(id) ?? DARK) : meanOf(colours.strips.get(id) ?? DARK)] as const),
          ])),
        ),
    }),
    [listen, lights, zones, others, zoned],
  );
  return { live, unlit };
}
