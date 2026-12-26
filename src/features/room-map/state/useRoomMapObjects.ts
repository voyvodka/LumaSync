import { useCallback } from "react";
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { autoScreenKind } from "@/features/room-view/model/furnitureModel";
import { ridersOf } from "@/features/room-view/model/riders";
import type {
  FurniturePlacement,
  FurnitureVariant,
  RoomMapConfig,
  ScreenKind,
  TvAnchorPlacement,
  UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import { resolveFurnitureType, resolveRoomFootprint, SCREEN_KINDS } from "@/shared/contracts/roomMap";
import type { Arrow } from "../model/cameraArrows";
import { placedAt, turnedBy } from "../model/carryLanding";
import { floorSpot } from "../model/floorSpot";
import { followMonitor, takenOver, tookOver } from "../model/followedScreen";
import { modelSize, type NewPiece } from "../model/furnitureKinds";
import { moveGroup } from "../model/groupMove";
import { roomOnShow } from "../model/hueChannelScope";
import { shiftInside } from "../model/insideWalls";
import { SCREEN_FOOTPRINT } from "../model/libraryDrop";
import { openRun } from "../model/newStripPlace";
import { lampsOn } from "../model/lightSeat";
import { houseLampAdded } from "../model/decorLight";
import { decorLightObjectId, furnitureObjectId, parseObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../model/objectId";
import type { PlacedMonitor, PlacedScreen } from "../model/placeAtWall";
import { screenDropped, staysOnKey } from "../model/screenTurned";
import { boxAround } from "../model/roomGroups";
import { roomObjectAdapter, worldStep } from "../model/roomObjectKinds";
import { type NewWallItem, roomToPlaceIn, type WallItem, wallItemAdded, wallItemObjectId, wallItemOf } from "../model/wallItems";
import { useHeldTurn } from "./useHeldTurn";
import type { ApplyOptions } from "./useRoomMapState";
import type { RoomMapPatch } from "./roomMapReducer";

export const ARROW_DIRECTIONS: Partial<Record<string, Arrow>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/** R's turn, and ⇧R's. */
export const TURN_DEG = 15;
export const QUARTER_TURN_DEG = 90;

export interface UseRoomMapObjectsArgs {
  config: RoomMapConfig;
  /** The entertainment area the editor shows; Hue channel ids resolve inside it. */
  hueAreaId: string | null;
  hueBridgeConfigured: boolean;
  apply: (patch: RoomMapPatch, options?: ApplyOptions) => void;
  selectedId: string | null;
  select: (objectId: string | null) => void;
  /** A window was to be set in, or copied to, walls that are full of them. */
  onNoWall: () => void;
  /** Another monitor was to go on, or be copied to, a desk with no place for one. */
  onNoMonitorPlace: () => void;
  /** The followed screen went, and the lights go by a monitor that is left. */
  onTookOver: () => void;
}

export interface UseRoomMapObjectsReturn {
  /** `at` is the top-left a drop names; absent, the default place. */
  handleAddTv: (at?: { x: number; y: number }, kind?: ScreenKind) => void;
  /** A screen already placed, with the desk it comes on, or the one there is made another kind: one step. */
  handleAddScreen: (placed: PlacedScreen) => void;
  handleAddFurniture: (type: FurniturePlacement["type"], at?: { x: number; y: number }, variant?: FurnitureVariant) => void;
  /** Pieces already placed, as one step; the last is selected. */
  handleAddPieces: (pieces: readonly NewPiece[]) => void;
  /** A monitor beside the followed screen, with the desk it brings; null where there is no place for it. */
  handleAddMonitor: (placed: PlacedMonitor | null) => void;
  /** The lights go by that monitor, and the one they followed is a piece in its place: one step, the followed one picked. What it changed. */
  handleFollowMonitor: (furnitureId: string) => Partial<RoomMapConfig> | null;
  /** Null where no wall has room for it. */
  handleAddHouseLamp: () => void;
  handleAddWallItem: (item: NewWallItem | null) => void;
  handleAddUsb: () => void;
  isLocked: (id: string) => boolean;
  deleteById: (id: string) => void;
  handleDelete: () => void;
  /** `held`: the key repeats, so its turns are one undo step. `byKey`: R, which leaves a TV hung over a piece. */
  handleRotate: (degrees?: number, held?: boolean, byKey?: boolean) => void;
  handleDuplicate: (id: string) => void;
  /** `asSeen` turns the key into the plan's direction where the room is seen turned. */
  handleArrowNudge: (e: React.KeyboardEvent<HTMLDivElement>, asSeen?: (arrow: Arrow) => Arrow) => void;
  handleUpdatePosition: (id: string, x: number, y: number, options?: ApplyOptions) => void;
  /** Renames any kind that takes a name, the viewed area's Hue light included. */
  handleRename: (id: string, label: string) => void;
}

/** Create, delete, duplicate and transform handlers for every non-image object kind. */
export function useRoomMapObjects({
  config,
  hueAreaId,
  hueBridgeConfigured,
  apply,
  selectedId,
  select,
  onNoWall,
  onNoMonitorPlace,
  onTookOver,
}: UseRoomMapObjectsArgs): UseRoomMapObjectsReturn {
  const { widthMeters } = config.dimensions;
  const roomFor = useCallback((map: RoomMapConfig, id: string) => roomToPlaceIn(map, id, hueAreaId, hueBridgeConfigured), [hueAreaId, hueBridgeConfigured]);

  const handleAddTv = useCallback(
    (at?: { x: number; y: number }, kind: ScreenKind = SCREEN_KINDS.TV) => {
      const { width, depth } = SCREEN_FOOTPRINT[kind];
      const dropped = at && screenDropped(config, kind, { x: at.x + width / 2, y: at.y + depth / 2 });
      const turned = dropped?.rotation !== undefined;
      const placed: TvAnchorPlacement = {
        x: turned ? dropped.x : (at?.x ?? widthMeters / 2 - width / 2),
        y: turned ? dropped.y : (at?.y ?? 0.3),
        width,
        height: depth,
        ...(turned && { rotation: dropped.rotation }),
      };
      const by = at ? null : shiftInside(boxAround(placed), resolveRoomFootprint(config));
      const newTv: TvAnchorPlacement = by ? { ...placed, x: placed.x + by.x, y: placed.y + by.y } : placed;
      // Said only where it would read as the other: over a desk a TV was drawn as a monitor.
      const read = autoScreenKind({ ...config, tvAnchor: newTv });
      apply({ tvAnchor: read === kind ? newTv : { ...newTv, screenKind: kind } });
      select(TV_ANCHOR_OBJECT_ID);
    },
    [widthMeters, config, apply, select],
  );

  const handleAddScreen = useCallback(
    ({ screen, desk }: PlacedScreen) => {
      apply({ tvAnchor: screen, ...(desk && { furniture: [...config.furniture, { ...desk, id: `furniture-${crypto.randomUUID()}` }] }) });
      select(TV_ANCHOR_OBJECT_ID);
    },
    [config, apply, select],
  );

  const handleAddFurniture = useCallback(
    (type: FurniturePlacement["type"], at?: { x: number; y: number }, variant?: FurnitureVariant) => {
      const id = `furniture-${crypto.randomUUID()}`;
      const size = modelSize(type, variant);
      // The free place nearest the room's middle: a rug may go under furniture, so it keeps clear of
      // other rugs only; anything else keeps clear of every piece but the rugs, and of the TV.
      const rug = type === "rug";
      const around = [
        ...config.furniture.filter((f) => (resolveFurnitureType(f.type) === "rug") === rug).flatMap(coveredPieces),
        ...(config.tvAnchor && !rug ? [config.tvAnchor] : []),
      ];
      // A drop names its own place; overlap is the user's to judge, as a carry's is.
      const { x, y } = at ?? floorSpot(config, size.width, size.depth, around);
      const newItem: FurniturePlacement = {
        id,
        type,
        ...(variant && { variant }),
        x,
        y,
        width: size.width,
        height: size.depth,
      };
      apply({ furniture: [...config.furniture, newItem] });
      select(furnitureObjectId(id));
    },
    [config, apply, select],
  );

  const handleAddPieces = useCallback(
    (pieces: readonly NewPiece[]) => {
      const added = pieces.map((piece): FurniturePlacement => ({ ...piece, id: `furniture-${crypto.randomUUID()}` }));
      const last = added[added.length - 1];
      if (!last) return;
      apply({ furniture: [...config.furniture, ...added] });
      select(furnitureObjectId(last.id));
    },
    [config.furniture, apply, select],
  );

  const handleAddMonitor = useCallback(
    (placed: PlacedMonitor | null) => {
      if (placed) handleAddPieces([...(placed.desk ? [placed.desk] : []), placed.piece]);
      else onNoMonitorPlace();
    },
    [handleAddPieces, onNoMonitorPlace],
  );

  const handleFollowMonitor = useCallback(
    (furnitureId: string) => {
      const patch = followMonitor(config, furnitureId);
      if (!patch) return null;
      apply(patch);
      select(TV_ANCHOR_OBJECT_ID);
      return patch;
    },
    [config, apply, select],
  );

  const handleAddWallItem = useCallback(
    (item: NewWallItem | null) => {
      if (!item) {
        onNoWall();
        return;
      }
      const added: WallItem = { ...item, id: crypto.randomUUID() };
      apply(wallItemAdded(roomOnShow(config, hueAreaId, hueBridgeConfigured), added));
      select(wallItemObjectId(added));
    },
    [config, hueAreaId, hueBridgeConfigured, apply, select, onNoWall],
  );

  const handleAddHouseLamp = useCallback(() => {
    const id = crypto.randomUUID();
    apply(houseLampAdded(config, id));
    select(decorLightObjectId(id));
  }, [config, apply, select]);

  const handleAddUsb = useCallback(() => {
    const stripId = `usb-${crypto.randomUUID()}`;
    const newStrip: UsbStripPlacement = { stripId, ...openRun(config, 1), ledCount: 60 };
    apply({ usbStrips: [...config.usbStrips, newStrip] });
    select(usbStripObjectId(stripId));
  }, [config, apply, select]);

  const isLocked = useCallback(
    (id: string): boolean => {
      const ref = parseObjectId(id);
      return ref ? roomObjectAdapter(ref).isLocked(config, ref, { hueAreaId }) : false;
    },
    [config, hueAreaId],
  );

  const deleteById = useCallback(
    (id: string) => {
      if (isLocked(id)) return;
      const ref = parseObjectId(id);
      // A kind with no `remove` (Hue channels) only loses the selection.
      const remove = ref ? roomObjectAdapter(ref).remove : null;
      if (ref && remove) {
        const patch = takenOver(config, remove(config, ref));
        apply(patch);
        if (tookOver(config, patch)) onTookOver();
      }
      select(null);
    },
    [config, apply, isLocked, select, onTookOver],
  );

  const handleDelete = useCallback(() => {
    if (!selectedId) return;
    deleteById(selectedId);
  }, [selectedId, deleteById]);

  const stepTurn = useHeldTurn();
  const handleRotate = useCallback(
    (degrees: number = TURN_DEG, held = false, byKey = false) => {
      if (selectedId && isLocked(selectedId)) return;
      const ref = selectedId ? parseObjectId(selectedId) : null;
      if (!selectedId || !ref || !roomObjectAdapter(ref).rotateBy) return;
      const { press, patch } = stepTurn(config, degrees, held);
      apply(patch((map, by) => (byKey && ref.kind === "tv" && staysOnKey(map) ? null : turnedBy(map, selectedId, by, { hueAreaId }))), { gesture: `turn:${selectedId}:${press}`, continued: held });
    },
    [selectedId, config, apply, isLocked, stepTurn, hueAreaId],
  );

  const handleDuplicate = useCallback(
    (id: string) => {
      const ref = parseObjectId(id);
      const duplicate = ref ? roomObjectAdapter(ref).duplicate : null;
      const result = ref && duplicate ? duplicate(roomFor(config, id), ref, 0.2) : null;
      if (!result) {
        if (wallItemOf(config, id)) onNoWall();
        else if (ref?.kind === "furniture") onNoMonitorPlace();
        return;
      }
      apply(result.patch);
      select(result.objectId);
    },
    [config, roomFor, apply, select, onNoWall, onNoMonitorPlace],
  );

  const handleArrowNudge = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>, asSeen: (arrow: Arrow) => Arrow = (arrow) => arrow) => {
      if (!selectedId || isLocked(selectedId)) return;
      const arrow = ARROW_DIRECTIONS[e.key];
      if (!arrow) return;
      e.preventDefault();
      const direction = asSeen(arrow);

      const ref = parseObjectId(selectedId);
      const nudge = ref ? roomObjectAdapter(ref).nudge : null;
      if (!ref || !nudge) return;
      const step = { ...direction, coarse: e.shiftKey };
      const nudged = (cfg: RoomMapConfig, base: RoomMapConfig) => {
        // What stands on it goes along, read as the key found it: a desk held over a speaker on the floor took that too.
        const riders = ridersOf(base, new Set([selectedId]));
        if (riders.length === 0 && lampsOn(base, new Set([selectedId])).length === 0) return nudge(roomFor(cfg, selectedId), ref, step, { hueAreaId }, roomFor(base, selectedId));
        const { dx, dy } = worldStep(step);
        return moveGroup(cfg, new Set([selectedId, ...riders]), hueAreaId, dx, dy, base);
      };
      // Keyed per object, so a held arrow is one undo step and one save while
      // moving a second object starts a step of its own.
      apply(nudged, {
        gesture: `nudge:${selectedId}`,
        continued: e.repeat,
      });
    },
    [selectedId, hueAreaId, roomFor, apply, isLocked],
  );

  const handleUpdatePosition = useCallback(
    (id: string, x: number, y: number, options?: ApplyOptions) => {
      apply((_cfg, base) => placedAt(roomFor(base, id), id, x, y, { hueAreaId }) ?? {}, options);
    },
    [hueAreaId, roomFor, apply],
  );

  const handleRename = useCallback(
    (id: string, label: string) => {
      const ref = parseObjectId(id);
      const rename = ref ? roomObjectAdapter(ref).rename : null;
      if (ref && rename) apply(rename(config, ref, label, { hueAreaId }));
    },
    [config, hueAreaId, apply],
  );

  return {
    handleAddTv,
    handleAddScreen,
    handleAddFurniture,
    handleAddPieces,
    handleAddMonitor,
    handleFollowMonitor,
    handleAddHouseLamp,
    handleAddWallItem,
    handleAddUsb,
    isLocked,
    deleteById,
    handleDelete,
    handleRotate,
    handleDuplicate,
    handleArrowNudge,
    handleUpdatePosition,
    handleRename,
  };
}
