import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { stripLedCount, withStripForPort } from "@/features/device/model/usbStripRoster";
import { hasDevice, kindOf, lightName, lightsOf } from "@/features/lights/model/lights";
import { isStripRow, portOf, savedStripsOf } from "@/features/lights/model/stripRows";
import { lightsStore, sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import { lookWithoutPick } from "@/features/looks/model/lookFacts";
import { useKnownLooks } from "@/features/looks/state/knownLooks";
import { useLooksOfLights } from "@/features/looks/state/useLooks";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import { placementStrip } from "@/features/strips/model/placementStrip";
import type { LightId, LightRow } from "@/shared/contracts/lights";
import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { brandOf } from "../model/brandLamps";
import { usbStripObjectId } from "../model/objectId";
import { lightPlaced } from "../model/placeLight";
import type { RoomMapDocument } from "./useRoomMapDocument";
import type { LightNow } from "./useUsbStripStatus";

/** A light of the user's that is nowhere in the room. */
export interface UnplacedLight {
  id: LightId;
  name: string;
  look: LampFamily;
}

/** Those the room can have: every light but Hue, whose lamps come with their area. */
const placeable = (rows: readonly LightRow[] | null) =>
  lightsOf((rows ?? []).filter((row) => kindOf(row) !== "hue" && hasDevice(row))).map(({ id, brand, name, kind, called, ordinal }) => ({ id, brand, name, kind, called, ordinal }));

export function useUnplacedLights(config: Pick<RoomMapConfig, "usbStrips" | "hueChannels">, stripStatus: (strip: UsbStripPlacement) => LightNow): readonly UnplacedLight[] {
  const { t } = useTranslation();
  const lights = useLightRows(placeable, sameRows);
  const lookOf = useLooksOfLights();
  return useMemo(() => {
    const placed = new Set([...config.usbStrips.map((strip) => stripStatus(strip).id), ...config.hueChannels.map((lamp) => brandOf(lamp)?.lightId)]);
    return lights.filter(({ id }) => !placed.has(id)).map((light) => ({ id: light.id, name: lightName(light, t), look: lookOf(light.id) ?? "deskDevice" }));
  }, [config.usbStrips, config.hueChannels, lights, stripStatus, t, lookOf]);
}

/** Puts a light into the room and picks it there; `false` for one that is no more. */
export function usePlaceLight({ config, apply, select }: Pick<RoomMapDocument, "config" | "apply" | "select">): (id: LightId | null) => boolean {
  const lookOf = useLooksOfLights();
  const known = useKnownLooks(true);
  return useCallback(
    (id) => {
      const rows = lightsStore.store.get().snapshot?.lights ?? [];
      const row = rows.find((one) => one.id === id);
      if (!row) return false;
      const port = portOf(row);
      if (port === null) {
        const { patch, objectId } = lightPlaced(config, row, (other) => rows.some((one) => one.id === other), { look: lookOf(row.id) ?? "deskDevice", said: lookWithoutPick(row, known) });
        apply(patch);
        select(objectId);
        return true;
      }
      const saved = savedStripsOf(rows);
      const isAlone = rows.filter((one) => isStripRow(one)).length === 1;
      const { roomMap } = withStripForPort(config, port, stripLedCount(row.layout ?? undefined, row.tape ?? undefined), () => `usb-${crypto.randomUUID()}`, isAlone, saved);
      apply({ usbStrips: roomMap.usbStrips });
      const placed = roomMap.usbStrips.find((strip) => placementStrip(strip, saved)?.id === row.id);
      if (placed) select(usbStripObjectId(placed.stripId));
      return true;
    },
    [config, apply, select, lookOf, known],
  );
}
