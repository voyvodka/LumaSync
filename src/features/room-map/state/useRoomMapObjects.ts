import { useCallback, useEffect, useRef, useState } from "react";
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { autoScreenKind } from "@/features/room-view/model/furnitureModel";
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
import { modelSize, type NewPiece } from "../model/furnitureKinds";
import { SCREEN_FOOTPRINT } from "../model/libraryDrop";
import { freeSpotFor } from "../model/pieceGeometry";
import { outsideOutline } from "../model/roomFootprint";
import { furnitureObjectId, parseObjectId, pictureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../model/objectId";
import type { PlacedScreen } from "../model/placeAtWall";
import { roomObjectAdapter } from "../model/roomObjectKinds";
import type { NewPicture } from "../model/wallItems";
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
  apply: (patch: RoomMapPatch, options?: ApplyOptions) => void;
  selectedId: string | null;
  select: (objectId: string | null) => void;
}

export interface UseRoomMapObjectsReturn {
  /**
   * The object a press just added or duplicated, for the one commit that draws it: a load, an undo
   * or a stage switch that draws it again later finds `null`. A dropped card is not one: it was
   * already on the floor under the pointer.
   */
  addedId: string | null;
  /** `at` is the top-left a drop names; absent, the default place. */
  handleAddTv: (at?: { x: number; y: number }, kind?: ScreenKind) => void;
  /** A screen already placed, with the desk it comes on, or the one there is made another kind: one step. */
  handleAddScreen: (placed: PlacedScreen) => void;
  handleAddFurniture: (type: FurniturePlacement["type"], at?: { x: number; y: number }, variant?: FurnitureVariant) => void;
  /** Pieces already placed, as one step; the last is selected. `dropped`: put down by hand. */
  handleAddPieces: (pieces: readonly NewPiece[], dropped?: boolean) => void;
  handleAddPicture: (picture: NewPicture) => void;
  handleAddUsb: () => void;
  isLocked: (id: string) => boolean;
  deleteById: (id: string) => void;
  handleDelete: () => void;
  /** `held`: the key repeats, so its turns are one undo step. */
  handleRotate: (degrees?: number, held?: boolean) => void;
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
  apply,
  selectedId,
  select,
}: UseRoomMapObjectsArgs): UseRoomMapObjectsReturn {
  const { widthMeters, depthMeters } = config.dimensions;
  const [addedId, setAddedId] = useState<string | null>(null);
  useEffect(() => {
    if (addedId !== null) setAddedId(null);
  }, [addedId]);

  const handleAddTv = useCallback(
    (at?: { x: number; y: number }, kind: ScreenKind = SCREEN_KINDS.TV) => {
      const { width, depth } = SCREEN_FOOTPRINT[kind];
      const newTv: TvAnchorPlacement = { x: at?.x ?? widthMeters / 2 - width / 2, y: at?.y ?? 0.3, width, height: depth };
      // Said only where it would read as the other: over a desk a TV was drawn as a monitor.
      const read = autoScreenKind({ ...config, tvAnchor: newTv });
      apply({ tvAnchor: read === kind ? newTv : { ...newTv, screenKind: kind } });
      if (!at) setAddedId(TV_ANCHOR_OBJECT_ID);
      select(TV_ANCHOR_OBJECT_ID);
    },
    [widthMeters, config, apply, select],
  );

  const handleAddScreen = useCallback(
    ({ screen, desk }: PlacedScreen) => {
      apply({ tvAnchor: screen, ...(desk && { furniture: [...config.furniture, { ...desk, id: `furniture-${crypto.randomUUID()}` }] }) });
      if (!config.tvAnchor) setAddedId(TV_ANCHOR_OBJECT_ID);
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
      const outline = resolveRoomFootprint(config);
      // A drop names its own place; overlap is the user's to judge, as a carry's is.
      const spot = at ?? freeSpotFor(size.width, size.depth, { width: widthMeters, depth: depthMeters }, around, (px, py) => !outsideOutline(px, py, outline));
      let x = spot?.x ?? widthMeters / 2 - size.width / 2;
      let y = spot?.y ?? depthMeters / 2 - size.depth / 2;
      // A full room: the middle, stepped 30 cm down-right past every piece already sitting there, so
      // a second one added does not land exactly on the first and hide it.
      for (let tries = 0; !spot && tries < 8 && config.furniture.some((f) => Math.abs(f.x - x) < 0.05 && Math.abs(f.y - y) < 0.05); tries++) {
        x = Math.min(x + 0.3, Math.max(0, widthMeters - size.width));
        y = Math.min(y + 0.3, Math.max(0, depthMeters - size.depth));
      }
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
      if (!at) setAddedId(furnitureObjectId(id));
      select(furnitureObjectId(id));
    },
    [widthMeters, depthMeters, config, apply, select],
  );

  const handleAddPieces = useCallback(
    (pieces: readonly NewPiece[], dropped = false) => {
      const added = pieces.map((piece): FurniturePlacement => ({ ...piece, id: `furniture-${crypto.randomUUID()}` }));
      const last = added[added.length - 1];
      if (!last) return;
      apply({ furniture: [...config.furniture, ...added] });
      if (!dropped) setAddedId(furnitureObjectId(last.id));
      select(furnitureObjectId(last.id));
    },
    [config.furniture, apply, select],
  );

  const handleAddPicture = useCallback(
    (picture: NewPicture) => {
      const id = crypto.randomUUID();
      apply({ structures: [...(Array.isArray(config.structures) ? config.structures : []), { ...picture, id }] });
      setAddedId(pictureObjectId(id));
      select(pictureObjectId(id));
    },
    [config.structures, apply, select],
  );

  const handleAddUsb = useCallback(() => {
    const stripId = `usb-${crypto.randomUUID()}`;
    // A metre off each wall, or a third of the way in where the room has no room for that.
    const startX = Math.min(1, widthMeters / 3);
    const newStrip: UsbStripPlacement = {
      stripId,
      startX,
      startY: 1,
      endX: widthMeters - startX,
      endY: 1,
      ledCount: 60,
    };
    apply({ usbStrips: [...config.usbStrips, newStrip] });
    setAddedId(usbStripObjectId(stripId));
    select(usbStripObjectId(stripId));
  }, [widthMeters, config.usbStrips, apply, select]);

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
      if (ref && remove) apply(remove(config, ref));
      select(null);
    },
    [config, apply, isLocked, select],
  );

  const handleDelete = useCallback(() => {
    if (!selectedId) return;
    deleteById(selectedId);
  }, [selectedId, deleteById]);

  const turnPress = useRef(0);
  const handleRotate = useCallback(
    (degrees: number = TURN_DEG, held = false) => {
      if (selectedId && isLocked(selectedId)) return;
      const ref = selectedId ? parseObjectId(selectedId) : null;
      const rotateBy = ref ? roomObjectAdapter(ref).rotateBy : null;
      if (!ref || !rotateBy) return;
      // Its own key each press: two quick ones stay two undo steps.
      if (!held) turnPress.current += 1;
      apply((cfg) => rotateBy(cfg, ref, degrees), { gesture: `turn:${selectedId}:${turnPress.current}`, continued: held });
    },
    [selectedId, apply, isLocked],
  );

  const handleDuplicate = useCallback(
    (id: string) => {
      const ref = parseObjectId(id);
      const duplicate = ref ? roomObjectAdapter(ref).duplicate : null;
      const result = ref && duplicate ? duplicate(config, ref, 0.2) : null;
      if (!result) return;
      apply(result.patch);
      setAddedId(result.objectId);
      select(result.objectId);
    },
    [config, apply, select],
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
      // Keyed per object, so a held arrow is one undo step and one save while
      // moving a second object starts a step of its own.
      apply((cfg, base) => nudge(cfg, ref, { ...direction, coarse: e.shiftKey }, { hueAreaId }, base), {
        gesture: `nudge:${selectedId}`,
        continued: e.repeat,
      });
    },
    [selectedId, hueAreaId, apply, isLocked],
  );

  const handleUpdatePosition = useCallback(
    (id: string, x: number, y: number, options?: ApplyOptions) => {
      const ref = parseObjectId(id);
      if (ref) apply((_cfg, base) => roomObjectAdapter(ref).moveTo(base, ref, x, y, { hueAreaId }) ?? {}, options);
    },
    [hueAreaId, apply],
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
    addedId,
    handleAddTv,
    handleAddScreen,
    handleAddFurniture,
    handleAddPieces,
    handleAddPicture,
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
