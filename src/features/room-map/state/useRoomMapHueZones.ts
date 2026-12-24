import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HueChannelPlacement, HueZone, RoomMapConfig, ZoneRelativePosition } from "@/shared/contracts/roomMap";
import {
  addZone,
  assignChannel,
  deleteZone,
  updateZone,
  type HueZoneEdit,
  type HueZoneRefusal,
} from "../model/hueZoneRules";
import { zoneToken } from "../model/zoneColor";
import { bottomKeptCenterZ, withCubeEdge, zoneEdge } from "../model/zoneCube";
import { type CubeFootprint, defaultZoneEdge } from "../model/zoneRect";
import type { RoomMapPatch } from "./roomMapReducer";
import { fieldGesture } from "./fieldGesture";
import type { ApplyOptions } from "./useRoomMapState";

export interface UseRoomMapHueZonesArgs {
  config: RoomMapConfig;
  apply: (patch: RoomMapPatch, options?: ApplyOptions) => void;
  activeHueZoneId: string | null;
  selectHueZone: (zoneId: string | null) => void;
  /** The area new zones are authored in (`useRoomMapHueArea`); `null` adds nothing. */
  hueAreaId: string | null;
}

export interface UseRoomMapHueZonesReturn {
  hueZones: HueZone[];
  activeHueZone: HueZone | null;
  /** Why the last refused edit was refused, until dismissed. `null` while nothing is. */
  hueZoneRejection: HueZoneRefusal | null;
  dismissHueZoneRejection: () => void;
  /** Without `footprint`, half the tallest cube the room holds, at its middle. */
  handleAddHueZone: (footprint?: CubeFootprint) => void;
  handleDeleteHueZone: (zoneId: string) => void;
  handleRenameHueZone: (zoneId: string, name: string) => void;
  /** Without `dropped`, the stored light lands at the zone's middle. False when refused, as the two below. */
  handleAssignChannelToZone: (channelIndex: number, targetZoneId: string | null, dropped?: DroppedLight) => boolean;
  /** `held`: a key's run of steps, one undo step and one save. Without `centerZ`, its height stays. */
  handleHueZoneCenterChange: (zoneId: string, centerX: number, centerY: number, held?: boolean, centerZ?: number) => boolean;
  handleHueZoneUpdate: (zoneId: string, patch: Partial<HueZone>, held?: boolean) => void;
  /** One undo step per release: unlike a field's stream, two resizes a beat apart must not merge.
   *  Without `centerZ`, its bottom stays. */
  handleHueZoneResize: (zoneId: string, footprint: CubeFootprint & { centerZ?: number }) => boolean;
}

const SHAPE_KEYS = ["centerX", "centerY", "centerZ", "scaleX", "scaleY", "scaleZ"] as const;

export interface DroppedLight {
  channel: HueChannelPlacement;
  at: ZoneRelativePosition;
}

type Plan = (room: RoomMapConfig) => HueZoneEdit;

/** Hue zone edits. Each is planned by the rules and written whole, or refused with nothing moved.
 *  See docs/architecture/room-map.md. */
export function useRoomMapHueZones({
  config,
  apply,
  activeHueZoneId,
  selectHueZone,
  hueAreaId,
}: UseRoomMapHueZonesArgs): UseRoomMapHueZonesReturn {
  const { t } = useTranslation();

  const hueZones = config.zones;

  const [hueZoneRejection, setHueZoneRejection] = useState<HueZoneRefusal | null>(null);
  const dismissHueZoneRejection = useCallback(() => setHueZoneRejection(null), []);

  // The map with this hook's own edits since the last render, so a second one in the same tick is
  // planned on the first.
  const latestRef = useRef(config);
  latestRef.current = config;
  const lateRefusalRef = useRef<HueZoneRefusal | null>(null);

  // Planned again on the state it lands on: an edit from elsewhere may have got there first, and a
  // plan from before it would write over it. `false` when refused.
  const edit = useCallback(
    (plan: Plan, options?: ApplyOptions): boolean => {
      const planned = plan(latestRef.current);
      if (!planned.ok) {
        console.warn(`[LumaSync] Hue zone edit refused: ${planned.refusal}`);
        setHueZoneRejection(planned.refusal);
        return false;
      }
      latestRef.current = { ...latestRef.current, ...planned.patch };
      apply((current) => {
        const landed = plan(current);
        if (landed.ok) return landed.patch;
        // Said once the render is done: this runs inside the reducer.
        lateRefusalRef.current = landed.refusal;
        return {};
      }, options);
      return true;
    },
    [apply],
  );

  useEffect(() => {
    if (lateRefusalRef.current === null) return;
    setHueZoneRejection(lateRefusalRef.current);
    lateRefusalRef.current = null;
  });

  const handleAddHueZone = useCallback(
    (footprint?: CubeFootprint) => {
      if (!hueAreaId) return;
      // Outside the plan, which runs more than once: the zone selected has to be the one stored.
      const id = `hue-zone-${crypto.randomUUID()}`;
      const added = edit((room) => {
        const { widthMeters: w, depthMeters: d, heightMeters: h } = room.dimensions;
        const draft: HueZone = {
          id,
          name: t("roomMap:hueZones.defaultName", { N: String(room.zones.length + 1) }),
          entertainmentAreaId: hueAreaId,
          centerX: 0,
          centerY: 0,
          centerZ: 0,
          scaleX: 0.5,
          scaleY: 0.5,
          scaleZ: 0.5,
          channelIndices: [],
          borderColor: zoneToken(room.zones.length),
        };
        const centre = { x: footprint?.centerX ?? 0, y: footprint?.centerY ?? 0, z: 0 };
        return addZone(room, withCubeEdge(draft, footprint?.edge ?? defaultZoneEdge(w, d, h), room.dimensions, centre));
      });
      if (added) selectHueZone(id);
    },
    [hueAreaId, edit, t, selectHueZone],
  );

  const handleDeleteHueZone = useCallback(
    (zoneId: string) => {
      edit((room) => deleteZone(room, zoneId));
    },
    [edit],
  );

  const handleRenameHueZone = useCallback(
    (zoneId: string, name: string) => {
      edit((room) => updateZone(room, zoneId, (zone) => ({ ...zone, name })));
    },
    [edit],
  );

  // One handler for both channel→zone paths (the light's zone picker and the zone's light chips).
  const handleAssignChannelToZone = useCallback(
    (channelIndex: number, targetZoneId: string | null, dropped?: DroppedLight) =>
      edit((room) => assignChannel(room, { channelIndex, areaId: hueAreaId, zoneId: targetZoneId, dropped })),
    [edit, hueAreaId],
  );

  const activeHueZone: HueZone | null = activeHueZoneId
    ? hueZones.find((z) => z.id === activeHueZoneId) ?? null
    : null;

  const handleHueZoneCenterChange = useCallback(
    (zoneId: string, centerX: number, centerY: number, held = false, centerZ?: number) =>
      edit(
        (room) =>
          updateZone(room, zoneId, (zone) =>
            withCubeEdge(zone, zoneEdge(zone, room.dimensions), room.dimensions, {
              x: centerX,
              y: centerY,
              z: centerZ ?? zone.centerZ,
            }),
          ),
        held ? { gesture: `hue-zone:${zoneId}:centerX,centerY` } : undefined,
      ),
    [edit],
  );

  // A patch that touches its shape is made a cube again, taking `scaleX` as the edge.
  const handleHueZoneUpdate = useCallback(
    (zoneId: string, patch: Partial<HueZone>, held?: boolean) => {
      // The size slider and the colour picker land here once per input event;
      // the gesture keeps a drag across either one undo step and one save.
      edit(
        (room) =>
          updateZone(room, zoneId, (zone) => {
            const merged = { ...zone, ...patch };
            return SHAPE_KEYS.some((key) => key in patch)
              ? withCubeEdge(merged, zoneEdge(merged, room.dimensions), room.dimensions)
              : merged;
          }),
        fieldGesture(`hue-zone:${zoneId}`, patch, held),
      );
    },
    [edit],
  );

  const handleHueZoneResize = useCallback(
    (zoneId: string, footprint: CubeFootprint & { centerZ?: number }) =>
      edit((room) =>
        updateZone(room, zoneId, (zone) =>
          withCubeEdge(zone, footprint.edge, room.dimensions, {
            x: footprint.centerX,
            y: footprint.centerY,
            z: footprint.centerZ ?? bottomKeptCenterZ(zone, footprint.edge, room.dimensions),
          }),
        ),
      ),
    [edit],
  );

  return {
    hueZones,
    activeHueZone,
    hueZoneRejection,
    dismissHueZoneRejection,
    handleAddHueZone,
    handleDeleteHueZone,
    handleRenameHueZone,
    handleAssignChannelToZone,
    handleHueZoneCenterChange,
    handleHueZoneUpdate,
    handleHueZoneResize,
  };
}
