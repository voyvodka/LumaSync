import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { useTranslation } from "react-i18next";

import { usePreference } from "@/features/persistence/preferences";
import { autoScreenKind, baseOf, type FurnitureModel, modelTop, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { hexCss, stripStops } from "@/features/room-view/model/roomMood";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import { screenHold } from "@/features/room-view/model/screenHold";
import { hueFacings } from "../model/hueFacing";
import { hueOverhead } from "../model/hueHang";
import { seatMovedLight } from "../model/lightSeat";
import { RoomView3DHost } from "@/features/room-view/ui/RoomView3DHost";
import type { GroupMembers, RoomDropTarget } from "@/features/room-view/ui/RoomView3D";
import type {
  FurniturePlacement,
  HueChannelPlacement,
  HueZone,
  RoomDimensions,
  RoomMapConfig,
  TvAnchorPlacement,
  UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import {
  replaceHueChannel,
  resolveRoomFootprint,
  resolveStripWrap,
  ROOM_MAP_BACKGROUND_ERROR,
  ROOM_MAP_BACKGROUND_MAX_MB,
} from "@/shared/contracts/roomMap";
import { isEditableTarget, leaveFieldIn } from "@/shared/lib/editableTarget";
import { pressedLetter } from "@/shared/lib/pressedLetter";
import { usePresence } from "@/shared/lib/usePresence";
import { Callout } from "@/shared/ui/Callout/Callout";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconCloseSmall } from "@/shared/ui/icons";
import { Reveal } from "@/shared/ui/Reveal/Reveal";

import { decorLightNames, driveDecorWithHue, listDecorLights, setDecorLightHeight, updateDecorLight } from "../model/decorLight";
import { deriveHueAreaState } from "../model/hueAreaState";
import { zonesOnShow } from "../model/hueChannelScope";
import { planMetresToHue, setHueChannelWorldZ } from "../model/hueChannelPosition";
import { movedLights } from "../model/movedLights";
import {
  decorLightObjectId,
  furnitureObjectId,
  hueChannelObjectId,
  imageLayerObjectId,
  parseObjectId,
  TV_ANCHOR_OBJECT_ID,
  usbStripObjectId,
  windowObjectId,
} from "../model/objectId";
import { outsidePieces } from "../model/outsidePieces";
import { newlyOverlapping } from "../model/overlappingPieces";
import type { RoomAwareStatus } from "../model/roomAware";
import { applyRoomTemplate } from "../model/roomTemplate";
import { type Arrow, arrowOnPlan } from "../model/cameraArrows";
import { carryHint } from "../model/carryHint";
import { buildObjectList } from "../model/objectList";
import { dropZones, zoneDrop } from "../model/zoneDrop";
import { zoneMarks } from "../model/zoneMarks";
import { clampZoneCenter, ZONE_CENTER_KEY_STEP, ZONE_CENTER_KEY_STEP_LARGE } from "../model/zoneCube";
import { zoneToken } from "../model/zoneColor";
import { rectToZone, type ZoneRect } from "../model/zoneRect";
import { roomObjectAdapter, worldStep } from "../model/roomObjectKinds";
import { updateWallItem, wallItemNames, wallItemObjectId, wallItems, windowAt } from "../model/wallItems";
import { useFurnitureModels } from "../state/useFurnitureModels";
import { useHoverChip } from "../state/useHoverChip";
import { useLandCarried } from "../state/useLandCarried";
import { useLibraryDrop } from "../state/useLibraryDrop";
import type { RoomMapDocument } from "../state/useRoomMapDocument";
import { useRoomMapGridSettings } from "../state/useRoomMapGridSettings";
import { useRoomMood } from "../state/useRoomMood";
import { PlanDropGhost, type PlanDropGhostHandle } from "./drop/PlanDropGhost";
import { DecorLightObject } from "./objects/DecorLightObject";
import { StructurePlan } from "./objects/StructurePlan";
import { WallItemObject } from "./objects/WallItemObject";
import { useUsbStripStatus } from "../state/useUsbStripStatus";
import { FootprintWalls } from "./objects/FootprintWalls";
import {
  buildFootprint,
  describeFootprint,
  type FootprintShape,
  footprintMinimumSize,
  outsideOutline,
  type FootprintSide,
} from "../model/roomFootprint";
import { backlightOf, liesBehind, tvEdited } from "../model/backlight";
import { planBacklight } from "../model/planBacklight";
import { keepStripInside, roomBoxOf, snapToStep } from "../model/pieceGeometry";
import { removeStripCorner } from "../model/stripCorners";
import { refitRetapedStrip } from "../model/stripFit";
import { deskEdited, furnitureEdited } from "../model/deskEdit";
import { lastPoint, raisePointBy, stepPoint, stripStartHeight } from "../model/stripPath";
import { stripPoles, woundAt } from "../model/stripWrap";
import { wallOpenings } from "../model/roomStructures";
import { gridStepMetres } from "../model/gridStep";
import { carryGroup } from "../model/groupMove";
import { removeGroup } from "../model/groupRemove";
import { reshaped, resizeRoom, resizeRoomFromSide, shiftedContents } from "../model/roomResize";
import { fieldGesture } from "../state/fieldGesture";
import { useCameraCommand } from "../state/useCameraCommand";
import { useHueIdentify } from "../state/useHueIdentify";
import { useGroupSelection } from "../state/useGroupSelection";
import type { HueZoneRefusal } from "../model/hueZoneRules";
import { roomBeforeSizes, type RoomMapPatch } from "../state/roomMapReducer";
import { useRoomMapHueZones } from "../state/useRoomMapHueZones";
import type { ApplyOptions } from "../state/useRoomMapState";
import { useRoomMapImageLayers } from "../state/useRoomMapImageLayers";
import { ARROW_DIRECTIONS, QUARTER_TURN_DEG, TURN_DEG, useRoomMapObjects } from "../state/useRoomMapObjects";
import { ROOM_MAP_PX_PER_METER, ROOM_MAP_VIEWPORT_ATTR, useRoomMapViewport } from "../state/useRoomMapViewport";
import { useSnapGuides } from "../state/useSnapGuides";
import { useStandingSpot } from "../state/useStandingSpot";
import { HoverChip } from "./view/HoverChip";
import { type BlinkTarget, hueBlink } from "./view/hueBlink";
import { CarryHint } from "./CarryHint";
import { ContextMenu, type ContextMenuAction } from "./ContextMenu";
import { CornerControls, EDIT_STAGES, type EditStage } from "./CornerControls";
import { ROOM_MAP_FIT_INSETS, ROOM_MAP_PREVIEW_INSETS } from "./dock/dockGeometry";
import type { CardActions } from "./dock/DockCard";
import type { GroupSelection } from "./dock/GroupCard";
import { RoomDock } from "./dock/RoomDock";
import { HueChannelOverlay } from "./HueChannelOverlay";
import { IS_MAC } from "./keyCaps";
import { FurnitureObject } from "./objects/FurnitureObject";
import { TvAnchorObject } from "./objects/TvAnchorObject";
import { UsbStripObject } from "./objects/UsbStripObject";
import { OriginMarker } from "./OriginMarker";
import { RoomMapCanvas } from "./RoomMapCanvas";
import styles from "./RoomMapEditor.module.css";
import { RoomNotice } from "./RoomNotice";
import { SnapGuideOverlay } from "./SnapGuideOverlay";
import { ZoneDrawLayer } from "./ZoneDrawLayer";

const NO_FAMILIES: ReadonlyMap<number, LampFamily> = new Map();
const NO_ZONES: readonly HueZone[] = [];
/** Past the object menu's exit. */
const MENU_EXIT_MS = 200;

export interface RoomMapEditorProps {
  /** The map, its history and its Hue area, owned by the surface so they outlive this face. */
  doc: RoomMapDocument;
  /** Opens Devices, where a bridge is paired, an area picked and a strip managed. */
  onNavigateToDevices?: () => void;
  onNavigateToHue?: () => void;
  /** Opens LED Setup on a saved strip. */
  onOpenLedSetup?: (stripId: string) => void;
  /** App-level Hue reachability; `undefined` (an embed with no source of truth) shows no state. */
  hueReachable?: boolean;
  /** The room-aware chip's state; `null` hides it. */
  roomAware?: RoomAwareStatus | null;
  /** Take the keys on mount: the face opened from a control the switch just took away. */
  focusOnMount?: boolean;
  /** Each Hue channel's fixture as the bridge names it, for the inspector's model choice. */
  lampFamilies?: ReadonlyMap<number, LampFamily>;
  /** Whether the room can be edited in 3D: false once it could not be drawn, which `onRoomFail` reports. */
  room3d?: boolean;
  onRoomFail?: (error: unknown) => void;
  /** Said over the plan while the 3D room could not be drawn; null once dismissed or before any failure. */
  roomFailure?: RoomFailure | null;
}

export interface RoomFailure {
  onRetry: () => void;
  onDismiss: () => void;
}

// What the editor drew the room as last, for the session: Edit opens on it again. Not stored —
// opening on the room the first time is the point.
let lastStage: EditStage = EDIT_STAGES.ROOM;

/** Test seam — the next editor opens on the 3D room again. */
export function __resetEditStage(): void {
  lastStage = EDIT_STAGES.ROOM;
}

const BOX_MODEL: FurnitureModel = { kind: "box" };

// Literal keys, not `\`…${code}\``, so the orphan ratchet can see each one.
const HUE_ZONE_REFUSAL_KEYS = {
  HUE_ZONE_DUPLICATE_ID: "roomMap:hueZones.rejected.generic",
  HUE_ZONE_NOT_FOUND: "roomMap:hueZones.rejected.notFound",
  HUE_ZONE_CHANNEL_OUT_OF_BOUNDS: "roomMap:hueZones.rejected.outOfBounds",
  HUE_ZONE_LIMIT_REACHED: "roomMap:hueZones.rejected.limitReached",
  HUE_ZONE_CHANNEL_NOT_IN_AREA: "roomMap:hueZones.rejected.notInArea",
  HUE_ZONE_OVERSIZED: "roomMap:hueZones.rejected.oversized",
} as const satisfies Record<HueZoneRefusal, string>;

function isCanvasKey(e: React.KeyboardEvent<HTMLElement>): boolean {
  if (e.target === e.currentTarget) return true;
  return e.target instanceof Element && e.target.closest(`[${ROOM_MAP_VIEWPORT_ATTR}]`) !== null;
}

export function RoomMapEditor({
  doc,
  onNavigateToDevices,
  onNavigateToHue,
  onOpenLedSetup,
  hueReachable,
  roomAware = null,
  focusOnMount = false,
  lampFamilies = NO_FAMILIES,
  room3d = false,
  onRoomFail,
  roomFailure = null,
}: RoomMapEditorProps) {
  const { t } = useTranslation();
  const {
    config: docConfig,
    selectedId: docSelectedId,
    activeHueZoneId,
    apply,
    undo,
    redo,
    select,
    selectHueZone,
    clearSelection,
    canUndo,
    canRedo,
    error,
    retrySave,
    hueAreaId,
    hueBridgeConfigured,
    visibleHueChannels,
    scopedConfig: docScopedConfig,
    roomSeq,
    lightsSeq,
    notice,
    rooms,
  } = doc;
  // A template the drawer rests on is shown in place of the room; nothing of it is saved until applied.
  const [template, setTemplate] = useState<RoomMapConfig | null>(null);
  // Each change to or from a template is one the 3D room plays out piece by piece.
  const [morphKey, setMorphKey] = useState(0);
  const [seenRoom, setSeenRoom] = useState(roomSeq);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; targetId: string } | null>(null);
  // Another room opened: a template previewed over the last one, or a menu on its piece, goes with it.
  if (seenRoom !== roomSeq) {
    setSeenRoom(roomSeq);
    setTemplate(null);
    setContextMenu(null);
  }
  // A menu opened on a light would act on the one that has its number now.
  const [seenLights, setSeenLights] = useState(lightsSeq);
  if (seenLights !== lightsSeq) {
    setSeenLights(lightsSeq);
    setContextMenu(null);
  }
  // The last room laid out, so a pick hands on the very one on show: another with the same in it would
  // be built again by the 3D room, and cut the morph into it short.
  const laid = useRef<{ over: RoomMapConfig; template: RoomMapConfig; room: RoomMapConfig } | null>(null);
  const layOut = useCallback((over: RoomMapConfig, from: RoomMapConfig) => {
    const last = laid.current;
    if (last?.over === over && last.template === from) return last.room;
    const room = applyRoomTemplate(over, from);
    laid.current = { over, template: from, room };
    return room;
  }, []);
  const preview = useMemo(() => template && layOut(docConfig, template), [template, docConfig, layOut]);
  const config = preview ?? docConfig;
  const scopedConfig = useMemo(
    () => (preview ? { ...preview, hueChannels: docScopedConfig.hueChannels } : docScopedConfig),
    [preview, docScopedConfig],
  );
  // A selection may name a piece the template does not have.
  const selectedId = preview ? null : docSelectedId;
  const { areaChannels, channelsStatus, isLoadingChannels, liveChannelIds, refreshChannels } = doc.hue;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [stage, setStageState] = useState<EditStage>(room3d ? lastStage : EDIT_STAGES.PLAN);
  // The stage the editor opens on is there at once; only a switch fades one in.
  const [stageSwitched, setStageSwitched] = useState(false);
  const setStage = useCallback((next: EditStage) => {
    lastStage = next;
    setStageState(next);
    setStageSwitched(true);
  }, []);
  const inRoom = room3d && stage === EDIT_STAGES.ROOM;
  const snapOn = usePreference("roomMapSnapToObjects");
  // An image layer is drawn on the plan alone: a card for one opens the plan with it.
  const planFor = useCallback(
    (objectId: string | null) => {
      if (room3d && objectId !== null && parseObjectId(objectId)?.kind === "image") setStage(EDIT_STAGES.PLAN);
    },
    [room3d, setStage],
  );
  const selectShowingPlan = useCallback(
    (objectId: string | null) => {
      planFor(objectId);
      select(objectId);
    },
    [planFor, select],
  );
  const [drawingZone, setDrawingZone] = useState(false);
  // Anything picked or changed meanwhile ends the draw: the layer would put a zone on top of it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each is a trigger, not a value read.
  useEffect(() => setDrawingZone(false), [docSelectedId, activeHueZoneId, docConfig, template]);
  // The other way, the card of something the room does not draw closes with the plan.
  const changeStage = useCallback(
    (next: EditStage) => {
      setDrawingZone(false);
      notice.clear();
      if (next === EDIT_STAGES.ROOM) {
        if (selectedId !== null && parseObjectId(selectedId)?.kind === "image") select(null);
      }
      setStage(next);
    },
    [selectedId, select, setStage, notice.clear],
  );
  const [cameraCommand, sendCamera] = useCameraCommand();
  const mood = useRoomMood();
  const glow = useMemo(() => (mood.level > 0 ? { colour: hexCss(mood.lamp), level: mood.brightness } : null), [mood]);

  const { showGrid, setShowGrid, gridStrokeWidth, setGridStrokeWidth, showHueZones, setShowHueZones } = useRoomMapGridSettings();

  const {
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
  } = useRoomMapHueZones({
    config: docConfig,
    apply,
    activeHueZoneId,
    selectHueZone,
    hueAreaId,
  });
  // Memoised: the overlay is, and a fresh map each render redrew every dot through a pan.
  const facings = useMemo(
    () => hueFacings(visibleHueChannels, config, lampFamilies),
    [visibleHueChannels, config, lampFamilies],
  );
  const overhead = useMemo(() => hueOverhead(visibleHueChannels, config, lampFamilies), [visibleHueChannels, config, lampFamilies]);
  // The zones a light of the shown area can join: another area's zone holds another area's lights.
  const areaZones = useMemo(
    () => zonesOnShow(hueZones, hueAreaId, hueBridgeConfigured),
    [hueZones, hueAreaId, hueBridgeConfigured],
  );
  const dropIntoZone = useCallback(
    (channel: HueChannelPlacement) => {
      const into = zoneDrop(channel, dropZones(areaZones, activeHueZoneId, showHueZones));
      return into && handleAssignChannelToZone(channel.channelIndex, into.zoneId, { channel, at: into.at });
    },
    [areaZones, showHueZones, activeHueZoneId, handleAssignChannelToZone],
  );
  const landCarriedPiece = useLandCarried(doc, dropIntoZone);
  const roomZones = useMemo(
    () => (inRoom && !preview ? zoneMarks(scopedConfig, areaZones.map((zone) => zone.id), activeHueZoneId, selectedId, showHueZones) : null),
    [inRoom, preview, scopedConfig, areaZones, activeHueZoneId, selectedId, showHueZones],
  );

  const furnitureModels = useFurnitureModels(config);
  const hold = useMemo(() => screenHold(config, furnitureModels), [config, furnitureModels]);
  const backlightId = useMemo(() => backlightOf(config)?.strip.stripId, [config]);
  const behind = useMemo(() => (inRoom ? null : planBacklight(config, doc.savedStrips)), [inRoom, config, doc.savedStrips]);
  const stops = useMemo(() => stripStops(mood), [mood]);
  const poles = useMemo(() => stripPoles(config), [config]);
  // Drawn lowest first, as seen from above: a rug stays under the sofa on it, whatever was added last.
  const furnitureByHeight = useMemo(() => {
    const top = (f: (typeof config.furniture)[number]) => {
      const model = furnitureModels.get(f.id) ?? BOX_MODEL;
      // Drawn over the desk it stands beneath, or the plan had no way to it.
      if (model.kind === "computer" && model.under) return Number.MAX_VALUE;
      return baseOf(model) + (f.topMeters ?? modelTop(model));
    };
    return config.furniture
      .map((f, index) => ({ f, index, top: top(f) }))
      .sort((a, b) => a.top - b.top || a.index - b.index)
      .map(({ f }) => f);
  }, [config.furniture, furnitureModels]);

  const { setCanvasContainer, canvasSize, zoom, setZoom, panOffset, setPanOffset, spaceHeld, fitToView, handleArrowPan } =
    useRoomMapViewport(config.dimensions, preview ? ROOM_MAP_PREVIEW_INSETS : ROOM_MAP_FIT_INSETS);
  const { guides: snapGuides, dragging: pieceDragging, onDragMove: snapDragMove, onDragEnd: snapDragEnd } = useSnapGuides(scopedConfig, 1 / (ROOM_MAP_PX_PER_METER * zoom));
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageNode = useCallback(
    (node: HTMLDivElement | null) => {
      stageRef.current = node;
      setCanvasContainer(node);
    },
    [setCanvasContainer],
  );
  const hover = useHoverChip(stageRef);
  // A piece is only named; a light the bridge lost is off whatever the room is doing.
  const hoveredLight = useMemo(() => {
    const ref = hover.hoveredId ? parseObjectId(hover.hoveredId) : null;
    if (ref?.kind !== "hue") return null;
    const ch = visibleHueChannels.find((c) => c.channelIndex === ref.channelIndex);
    const lost = liveChannelIds != null && ch?.channelId != null && !liveChannelIds.has(ch.channelId);
    return glow && !lost ? "lit" : "off";
  }, [hover.hoveredId, visibleHueChannels, liveChannelIds, glow]);
  const hoveredName = useMemo(
    () => (inRoom && !preview && hover.hoveredId ? (buildObjectList(scopedConfig, t).find((row) => row.id === hover.hoveredId)?.label ?? null) : null),
    [inRoom, preview, hover.hoveredId, scopedConfig, t],
  );

  // The plan fits a previewed template, goes back to where it was left, and fits an applied one.
  const planView = useRef<{ zoom: number; pan: { x: number; y: number } } | null>(null);
  const followTemplate = useRef(false);
  const dockTemplates = useMemo(
    () => ({
      onPreview: (next: RoomMapConfig | null) => {
        // A drawer closed without a preview changes nothing, or the plan would fit the next resize.
        if (next === template) return;
        if (next && !planView.current) planView.current = { zoom, pan: panOffset };
        followTemplate.current = true;
        setTemplate(next);
        setMorphKey((key) => key + 1);
      },
      onApply: (next: RoomMapConfig) => {
        const done = rooms.onPick(next, { shown: layOut(docConfig, next) });
        followTemplate.current = true;
        // On show until it is known whether it opens beside this room and that is written, or the room being
        // left flashed up in between. The room that opens takes it down; a failure leaves this one as it was.
        if (next !== template) {
          planView.current ??= { zoom, pan: panOffset };
          setTemplate(next);
          setMorphKey((key) => key + 1);
        }
        void done.then((result) => {
          if (result === "opened") return;
          if (result === "replaced") planView.current = null;
          followTemplate.current = true;
          setTemplate(null);
          setMorphKey((key) => key + 1);
        });
      },
      full: rooms.noSpace,
    }),
    [zoom, panOffset, template, docConfig, rooms.onPick, rooms.noSpace, layOut],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the room's size and the preview are the triggers
  useEffect(() => {
    if (!followTemplate.current) return;
    const kept = planView.current;
    if (!preview) followTemplate.current = false;
    if (!preview && kept) {
      planView.current = null;
      setZoom(kept.zoom);
      setPanOffset(kept.pan);
      return;
    }
    fitToView(24);
  }, [preview, config.dimensions.widthMeters, config.dimensions.depthMeters]);

  // The plan was left where the last room was looked at.
  const fittedRoom = useRef(roomSeq);
  useEffect(() => {
    if (fittedRoom.current === roomSeq) return;
    fittedRoom.current = roomSeq;
    planView.current = null;
    followTemplate.current = false;
    fitToView(24);
    // About a zone of the room left.
    dismissHueZoneRejection();
  }, [roomSeq, fitToView, dismissHueZoneRejection]);

  const { stripStatus, hueBridgeStatus } = useUsbStripStatus(hueReachable);

  const {
    addedId,
    handleAddTv,
    handleAddScreen,
    handleAddFurniture,
    handleAddPieces,
    handleAddPicture,
    handleAddUsb,
    deleteById,
    handleDelete,
    handleRotate,
    handleDuplicate,
    handleArrowNudge,
    handleUpdatePosition,
    handleRename,
  } = useRoomMapObjects({ config: docConfig, hueAreaId, apply, selectedId: docSelectedId, select });

  const { handleAddImage, imageError, imageErrorCode } = useRoomMapImageLayers({ apply, select: selectShowingPlan });

  const { widthMeters, depthMeters, heightMeters } = config.dimensions;
  // One object per size, so the memoised TV and strips do not redraw on every editor render.
  const roomBox = useMemo(() => ({ width: widthMeters, depth: depthMeters }), [widthMeters, depthMeters]);
  const decorNames = useMemo(() => decorLightNames(config, t), [config, t]);
  const wallNames = useMemo(() => wallItemNames(config, t), [config, t]);

  const pxPerMeter = ROOM_MAP_PX_PER_METER;
  const gridStepM = gridStepMetres(widthMeters);
  const gridStepPx = gridStepM * pxPerMeter;

  const focusEditor = useCallback(() => rootRef.current?.focus({ preventScroll: true }), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: on mount only
  useEffect(() => {
    if (focusOnMount) focusEditor();
  }, []);
  const { groupSet, grouped, pick, shiftHeld, nudgeGroup, handleMarquee, handleGroupDragMove, handleGroupDragEnd, handleDeleteSelection } =
    useGroupSelection({ config, docConfig, docSelectedId, selectedId, visibleHueChannels, hueAreaId, apply, select, handleDelete, rootRef, pxPerMeter });
  // A pick from the list leaves the zone: a zone kept active dims every light outside it.
  const selectFromList = useCallback(
    (id: string, additive = false) => {
      planFor(id);
      pick(id, additive);
      selectHueZone(null);
    },
    [planFor, pick, selectHueZone],
  );
  /** The group as the 3D room marks and carries it; none over a template's preview, which has none of them. */
  const roomGroup = useMemo<GroupMembers | null>(() => {
    if (!grouped || selectedId === null) return null;
    const moves = (id: string) => {
      const ref = parseObjectId(id);
      const adapter = ref && roomObjectAdapter(ref);
      return adapter?.nudge != null && !adapter.isLocked(docConfig, ref!, { hueAreaId });
    };
    return new Map([...groupSet].map((id) => [id, moves(id)]));
  }, [grouped, groupSet, selectedId, docConfig, hueAreaId]);
  const handleRoomGroupMove = useCallback(
    (dx: number, dy: number, riders: readonly string[]) => {
      apply((cfg) => carryGroup(cfg, new Set([...groupSet, ...riders]), hueAreaId, dx, dy));
      return true;
    },
    [apply, groupSet, hueAreaId],
  );
  // Its keys are the one piece's: a group is neither turned nor raised.
  const pieceHint = grouped ? null : carryHint(docConfig, docSelectedId, { hueAreaId });
  const [pickedPoint, setPickedPoint] = useState<{ stripId: string; point: number; of: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another pick, a group, and this one again later, start on the strip
  useEffect(() => setPickedPoint(null), [selectedId, grouped]);
  // Never on the strip behind the screen, drawn there as its tape, nor on one round a pole. A strip whose corners changed since
  // numbers its points anew. In a group the keys are the group's.
  const shapedStrip = config.usbStrips.find((s) => selectedId === usbStripObjectId(s.stripId) && s.stripId !== backlightId && !resolveStripWrap(s));
  const pointStrip = pickedPoint && shapedStrip?.stripId === pickedPoint.stripId ? shapedStrip : undefined;
  const stripPoint = !grouped && pickedPoint && pointStrip && lastPoint(pointStrip) === pickedPoint.of ? pickedPoint.point : null;
  const pickStripPoint = useCallback((stripId: string, point: number, of: number) => setPickedPoint({ stripId, point, of }), []);
  const shapedId = grouped || shapedStrip?.locked ? undefined : shapedStrip?.stripId;
  const shapedInRoom = useMemo(() => (shapedId === undefined ? null : { stripId: shapedId, point: stripPoint }), [shapedId, stripPoint]);
  /** Into the strip and along its points, `by` 1 or -1; Escape is the way back out. */
  const stepStripPoint = useCallback(
    (by: 1 | -1) => {
      if (!shapedStrip || shapedStrip.locked) return;
      const last = lastPoint(shapedStrip);
      const from = stripPoint ?? (by > 0 ? last : 0);
      pickStripPoint(shapedStrip.stripId, (from + by + last + 1) % (last + 1), last);
    },
    [shapedStrip, stripPoint, pickStripPoint],
  );
  // One step back: a strip's point to the strip, an object to the zone it was picked over, a zone to the palette.
  const popSelection = useCallback(() => {
    if (stripPoint !== null) setPickedPoint(null);
    else if (selectedId !== null) select(null);
    else if (activeHueZoneId !== null) selectHueZone(null);
  }, [stripPoint, selectedId, activeHueZoneId, select, selectHueZone]);

  // Canvas objects are memoised, so every callback they receive has to be
  // stable: an inline closure would re-render all of them on a pan commit.
  // Empty ground lets go of both: `select(null)` alone left a zone selected under the palette.
  const handleCanvasClick = clearSelection;
  // A pick in the 3D room is a pick from the list; OrbitControls takes the press, so the root is
  // focused here for the editor's keys (Delete, ⌘Z, the arrows) to reach it.
  const handleRoomPick = useCallback(
    (objectId: string | null, additive?: boolean) => {
      if (objectId) selectFromList(objectId, additive);
      else clearSelection();
      focusEditor();
    },
    [selectFromList, clearSelection, focusEditor],
  );
  const handleRoomZonePick = useCallback(
    (zoneId: string) => {
      select(null);
      selectHueZone(zoneId);
      focusEditor();
    },
    [select, selectHueZone, focusEditor],
  );
  // Carried or raised, only its middle is written: its size stays as stored, not re-read from a rectangle clamped to the room.
  const handleRoomZoneChange = useCallback(
    (zoneId: string, rect: ZoneRect, resized: boolean, centerZ: number) => {
      if (resized) return handleHueZoneResize(zoneId, { ...rectToZone(rect, widthMeters, depthMeters, heightMeters), centerZ });
      const centre = planMetresToHue((rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2, widthMeters, depthMeters);
      return handleHueZoneCenterChange(zoneId, centre.x, centre.y, false, centerZ);
    },
    [handleHueZoneResize, handleHueZoneCenterChange, widthMeters, depthMeters, heightMeters],
  );
  const screenPlaced = config.tvAnchor;
  const tapeId = behind?.stripId;
  const handleUsbStripChange = useCallback(
    (updated: UsbStripPlacement) => {
      // Put down still behind the screen, its tape is drawn where it was: stored, the place was an undo step that showed nothing.
      if (updated.stripId === tapeId && screenPlaced && liesBehind(updated, screenPlaced)) return;
      // As it was put down, which is in the room: slid inside here as well, one point dragged of a strip
      // longer than the room took the others along.
      const put = (cfg: RoomMapConfig, s: UsbStripPlacement) => (resolveStripWrap(s) ? woundAt(cfg, s, { x: updated.startX, y: updated.startY }) : updated);
      apply((cfg) => ({ usbStrips: cfg.usbStrips.map((s) => (s.stripId === updated.stripId ? put(cfg, s) : s)) }));
    },
    [apply, tapeId, screenPlaced],
  );
  const handleRoomStripChange = useCallback(
    (updated: UsbStripPlacement) => {
      handleUsbStripChange(updated);
      return true;
    },
    [handleUsbStripChange],
  );
  const handleRoomPointPick = useCallback(
    (stripId: string, point: number, of: number) => {
      pickStripPoint(stripId, point, of);
      focusEditor();
    },
    [pickStripPoint, focusEditor],
  );
  const selectedRef = selectedId === null ? null : parseObjectId(selectedId);
  const selectedLocked = selectedRef !== null && roomObjectAdapter(selectedRef).isLocked(config, selectedRef, { hueAreaId });
  const handleFurnitureSelect = useCallback(
    (id: string, additive = false) => pick(furnitureObjectId(id), additive || shiftHeld.current),
    [pick, shiftHeld],
  );
  // From the piece as the gesture found it: held to the walls on the way, a drag across a size came back elsewhere.
  const editFurniture = useCallback(
    (id: string, patch: Partial<FurniturePlacement>, options?: ApplyOptions) =>
      apply((_cfg, base) => furnitureEdited(base, id, patch), options),
    [apply],
  );
  // Its place alone: a gesture on the plan changes nothing else.
  const handleFurnitureChange = useCallback(
    ({ id, x, y, width, height, rotation }: FurniturePlacement) => editFurniture(id, { x, y, width, height, rotation }),
    [editFurniture],
  );
  const handleUsbStripSelect = useCallback(
    (id: string) => {
      setPickedPoint(null);
      pick(usbStripObjectId(id), shiftHeld.current);
    },
    [pick, shiftHeld],
  );
  /** With a point picked the key is about it: a corner goes, an end stays. */
  const deletePicked = useCallback(() => {
    if (stripPoint === null || !pointStrip) return handleDeleteSelection();
    if (pointStrip.locked || stripPoint === 0 || stripPoint === lastPoint(pointStrip)) return;
    handleUsbStripChange(removeStripCorner(pointStrip, stripPoint - 1));
  }, [stripPoint, pointStrip, handleDeleteSelection, handleUsbStripChange]);
  const roomDropRef = useRef<RoomDropTarget | null>(null);
  // In 3D an arrow means what it means on screen, which turns with the camera.
  const asSeen = useCallback((arrow: Arrow) => (inRoom && roomDropRef.current ? arrowOnPlan(arrow, roomDropRef.current.azimuth()) : arrow), [inRoom]);
  /** Moves the picked point as an arrow says, or up (1) and down (-1). */
  const nudgePoint = useCallback(
    (way: Arrow | 1 | -1, coarse: boolean, held: boolean) => {
      if (stripPoint === null || !pointStrip || pointStrip.locked) return;
      const { stripId } = pointStrip;
      const rises = typeof way === "number";
      const { dx, dy } = worldStep({ ...(rises ? { x: 0, y: way } : asSeen(way)), coarse });
      apply(
        (cfg) => ({
          usbStrips: cfg.usbStrips.map((s) => (s.stripId !== stripId ? s : rises ? raisePointBy(cfg, s, stripPoint, dy) : stepPoint(s, stripPoint, dx, dy, cfg))),
        }),
        { gesture: `${rises ? "raise" : "nudge"}:${stripId}:${stripPoint}`, continued: held },
      );
    },
    [stripPoint, pointStrip, apply, asSeen],
  );
  const handleTvSelect = useCallback(() => pick(TV_ANCHOR_OBJECT_ID, shiftHeld.current), [pick, shiftHeld]);
  const handleDecorSelect = useCallback((objectId: string, additive: boolean) => pick(objectId, additive || shiftHeld.current), [pick, shiftHeld]);
  const handleTvChange = useCallback((updated: TvAnchorPlacement) => apply((cfg) => tvEdited(cfg, updated)), [apply]);
  const handleHueChannelSelect = useCallback(
    (channelIndex: number) => pick(hueChannelObjectId(channelIndex), shiftHeld.current),
    [pick, shiftHeld],
  );
  const handleHueChannelChange = useCallback(
    (updated: HueChannelPlacement, before: HueChannelPlacement) => {
      // Before the zone is asked, which takes a light only at a height its cube holds.
      const seated = seatMovedLight(before, updated, docConfig);
      if (dropIntoZone(seated) === null) apply((cfg) => ({ hueChannels: replaceHueChannel(cfg.hueChannels, seated) }));
    },
    [apply, dropIntoZone, docConfig],
  );
  const handleImageLayerSelect = useCallback((id: string) => select(imageLayerObjectId(id)), [select]);
  const handleImageLayerTransformChange = useCallback(
    (id: string, offsetX: number, offsetY: number, scale: number, scaleX?: number, scaleY?: number, continuous?: boolean) => {
      apply(
        (cfg) => ({
          imageLayers: cfg.imageLayers.map((l) =>
            l.id === id
              ? {
                  ...l,
                  offsetX,
                  offsetY,
                  scale,
                  ...(scaleX != null ? { scaleX } : {}),
                  ...(scaleY != null ? { scaleY } : {}),
                }
              : l,
          ),
        }),
        continuous ? fieldGesture(`image:${id}`, { scale }) : undefined,
      );
    },
    [apply],
  );

  // The 3D stage's own arrows; the plan's zone marker and viewport take theirs.
  const handleRoomArrow = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const arrow = ARROW_DIRECTIONS[e.key];
      if (!arrow) return;
      e.preventDefault();
      if (!activeHueZone) {
        sendCamera(arrow.x > 0 ? "right" : arrow.x < 0 ? "left" : arrow.y < 0 ? "up" : "down");
        return;
      }
      const { x, y } = asSeen(arrow);
      const step = e.shiftKey ? ZONE_CENTER_KEY_STEP_LARGE : ZONE_CENTER_KEY_STEP;
      const next = clampZoneCenter(activeHueZone, activeHueZone.centerX + x * step, activeHueZone.centerY - y * step, config.dimensions);
      if (next.x === activeHueZone.centerX && next.y === activeHueZone.centerY) return;
      // Shown at once: the room is built again only when the steps rest, and the new one draws the zone there itself.
      roomDropRef.current?.holdZone(activeHueZone.id, { ...activeHueZone, centerX: next.x, centerY: next.y });
      if (!handleHueZoneCenterChange(activeHueZone.id, next.x, next.y, true)) roomDropRef.current?.holdZone(activeHueZone.id, null);
    },
    [activeHueZone, asSeen, config.dimensions, handleHueZoneCenterChange, sendCamera],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      // A field's keys are the field's: Backspace in the LED count deleted the
      // strip, and Cmd+Z replaced the field's own undo with the editor's.
      if (isEditableTarget(e.target)) return;
      // From a drawer card through its portal: an undo there would change a room hidden behind the preview.
      if (preview) return;
      const letter = pressedLetter(e);
      // Undo: Cmd+Z (Mac) / Ctrl+Z (Win/Linux)
      if ((e.metaKey || e.ctrlKey) && letter === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      // Redo: Cmd+Shift+Z (Mac) / Ctrl+Shift+Z (Win/Linux)
      if ((e.metaKey || e.ctrlKey) && letter === "z" && e.shiftKey) {
        e.preventDefault();
        redo();
        return;
      }
      // Fit to view: Cmd+0 (Mac) / Ctrl+0 (Win/Linux)
      if ((e.metaKey || e.ctrlKey) && (e.code === "Digit0" || e.code === "Numpad0")) {
        e.preventDefault();
        if (inRoom) sendCamera("reset");
        else fitToView(16);
        return;
      }
      // Duplicate: Cmd+D (Mac) / Ctrl+D (Win/Linux)
      if ((e.metaKey || e.ctrlKey) && letter === "d") {
        e.preventDefault();
        if (selectedId) handleDuplicate(selectedId);
        return;
      }
      // Bare keys are the canvas's. On a dock tile, a segmented control or a menu
      // item an arrow moved the selection along with the control, and Delete
      // removed the selected object.
      if (!isCanvasKey(e)) return;
      if (e.key === "Escape") {
        popSelection();
        setContextMenu(null);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        // Held, it went on from the corner it took out to the whole strip.
        if (!e.repeat) deletePicked();
      } else if (e.key === "Enter" && shapedStrip && !grouped) {
        e.preventDefault();
        stepStripPoint(e.shiftKey ? -1 : 1);
      } else if (stripPoint !== null && ARROW_DIRECTIONS[e.key]) {
        e.preventDefault();
        nudgePoint(ARROW_DIRECTIONS[e.key]!, e.shiftKey, e.repeat);
      } else if (stripPoint !== null && (e.key === "PageUp" || e.key === "PageDown")) {
        e.preventDefault();
        nudgePoint(e.key === "PageUp" ? 1 : -1, e.shiftKey, e.repeat);
      } else if (letter === "r" && !e.metaKey && !e.ctrlKey) {
        handleRotate(e.shiftKey ? QUARTER_TURN_DEG : TURN_DEG, e.repeat);
      } else if (grouped && ARROW_DIRECTIONS[e.key]) {
        e.preventDefault();
        nudgeGroup(asSeen(ARROW_DIRECTIONS[e.key]!), e.shiftKey, e.repeat);
      } else if (selectedId) {
        handleArrowNudge(e, asSeen);
      } else if (inRoom) {
        handleRoomArrow(e);
      } else {
        // Arrows were a dead key with nothing selected, which left keyboard-only
        // users no way to move the viewport at all.
        handleArrowPan(e);
      }
    },
    [deletePicked, shapedStrip, grouped, stepStripPoint, stripPoint, nudgePoint, handleRotate, nudgeGroup, handleArrowNudge, asSeen, handleRoomArrow, handleArrowPan, handleDuplicate, undo, redo, popSelection, selectedId, fitToView, inRoom, preview, sendCamera],
  );

  const wallDragStart = useRef<{ config: typeof config; pan: { x: number; y: number } } | null>(null);
  const handleWallDragStart = useCallback(() => {
    wallDragStart.current = { config, pan: panOffset };
  }, [config, panOffset]);
  // An outer wall dragged: the opposite wall and everything in the room stay where they are on screen.
  const handleWallResize = useCallback(
    (side: FootprintSide, delta: number, gesture: string) => {
      const start = wallDragStart.current;
      if (!start) return;
      const next = resizeRoomFromSide(start.config.dimensions, start.config.footprint, side, snapToStep(delta, 0.05));
      if (!next) return;
      setPanOffset({
        x: start.pan.x - next.shift.x * pxPerMeter * zoom,
        y: start.pan.y - next.shift.y * pxPerMeter * zoom,
      });
      apply(
        { dimensions: next.dimensions, footprint: next.footprint, ...shiftedContents(start.config, next.shift.x, next.shift.y, next, pxPerMeter) },
        { gesture, continued: true, keepsLaidOut: true },
      );
    },
    [apply, zoom, setPanOffset],
  );

  const sizeTyped = useRef(false);
  // On the saved room, as the dock that calls these shows it: a preview's furniture is no one's yet.
  const handleDimensionsChange = useCallback(
    (d: RoomDimensions, held?: boolean) => {
      const { widthMeters: savedWidth, depthMeters: savedDepth } = docConfig.dimensions;
      // The room's middle stays where it is on screen.
      const half = (pxPerMeter * zoom) / 2;
      setPanOffset({ x: panOffset.x + (savedWidth - d.widthMeters) * half, y: panOffset.y + (savedDepth - d.depthMeters) * half });

      // A height moves nothing, so it has nothing to say.
      sizeTyped.current = d.widthMeters !== savedWidth || d.depthMeters !== savedDepth;
      apply((_cfg, base) => ({ footprint: base.footprint, ...resizeRoom(base, d, pxPerMeter) }), { gesture: "room-size", continued: held, keepsLaidOut: true, fromFirstSize: true });
    },
    [apply, docConfig, panOffset, zoom, setPanOffset],
  );

  const outline = useMemo(
    () => resolveRoomFootprint({ dimensions: config.dimensions, footprint: config.footprint }),
    [config.dimensions, config.footprint],
  );
  const { structures, dimensions, footprint } = config;
  const openings = useMemo(() => wallOpenings({ structures, dimensions, footprint }), [structures, dimensions, footprint]);
  const planGhostRef = useRef<PlanDropGhostHandle | null>(null);
  const libraryDrop = useLibraryDrop({
    rootRef,
    inRoom,
    config,
    outline,
    pxPerMeter,
    zoom,
    panOffset,
    roomDropRef,
    ghostRef: planGhostRef,
    onAddFurniture: handleAddFurniture,
    onAddPieces: handleAddPieces,
    onAddTv: handleAddTv,
    onLanded: focusEditor,
  });
  const roomShape = useMemo(() => describeFootprint(config.footprint, config.dimensions), [config.footprint, config.dimensions]);
  const savedShape = useMemo(
    () => (preview ? describeFootprint(docConfig.footprint, docConfig.dimensions) : roomShape),
    [preview, docConfig.footprint, docConfig.dimensions, roomShape],
  );
  const minimumSize = useMemo(() => footprintMinimumSize(docConfig.footprint, docConfig.dimensions), [docConfig.footprint, docConfig.dimensions]);
  // A shape cut under pieces leaves them where they stand, past the new walls: said, or a sofa in the
  // dark outside went unseen. So is what a smaller size had no room for, and a light the bridge now has elsewhere.
  const shapeEdited = useRef(false);
  const applyShape = useCallback(
    (patch: RoomMapPatch, options?: ApplyOptions) => {
      shapeEdited.current = true;
      apply(patch, options);
    },
    [apply],
  );
  const shownFootprint = useRef(docConfig.footprint);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the changed room is the trigger.
  useLayoutEffect(() => {
    const edited = shapeEdited.current && shownFootprint.current !== docConfig.footprint;
    const before = sizeTyped.current ? roomBeforeSizes(docConfig) : undefined;
    shapeEdited.current = false;
    sizeTyped.current = false;
    shownFootprint.current = docConfig.footprint;
    const outside = edited || before ? outsidePieces(docConfig) : [];
    const [first, ...others] = before && outside.length === 0 ? newlyOverlapping(before, docConfig) : outside;
    const lights = before ? movedLights(before, { hueChannels: visibleHueChannels, zones: docConfig.zones }) : 0;
    const said = [
      ...(first ? [t(outside.length > 0 ? "roomMap:notice.outside" : "roomMap:notice.overlap", { count: others.length + 1 })] : []),
      ...(lights > 0 ? [t("roomMap:notice.lights", { count: lights })] : []),
    ];
    if (said.length === 0) return;
    const toDevices = onNavigateToDevices && { label: t("roomMap:notice.openDevices"), onPress: onNavigateToDevices };
    notice.show({ text: said.join(". "), action: first ? { label: t("roomMap:notice.show"), onPress: () => handleRoomPick(first) } : toDevices });
  }, [docConfig]);
  const handleShapeChange = useCallback(
    (shape: FootprintShape, held?: boolean) =>
      applyShape((_cfg, base) => reshaped(base, buildFootprint(shape, base.dimensions)), held === undefined ? undefined : { gesture: "room-shape", continued: held }),
    [applyShape],
  );

  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      // A right-click in a popover reaches here through the React tree from its portal; only the
      // plan has a menu.
      if (!(e.target instanceof Element) || e.target.closest(`[${ROOM_MAP_VIEWPORT_ATTR}]`) === null) return;
      e.preventDefault();
      const hit = e.target.closest("[data-object-id]")?.getAttribute("data-object-id");
      // Empty ground has no menu; a strip's grips sit outside its tagged line, so anything else is the selection's.
      const onFloor = e.target.matches(`[${ROOM_MAP_VIEWPORT_ATTR}], [data-room-map-object-layer]`);
      const targetId = hit ?? (onFloor ? null : selectedId);
      if (!targetId) return;
      setContextMenu({ x: e.clientX, y: e.clientY, targetId });
    },
    [selectedId],
  );

  // Selected first, as a press on the plan selects: the menu's R turns the selection.
  const handleRoomMenu = useCallback(
    (objectId: string, x: number, y: number) => {
      handleRoomPick(objectId);
      setContextMenu({ x, y, targetId: objectId });
    },
    [handleRoomPick],
  );

  // The menu as last opened: it settles out with its items after a pick or a press elsewhere.
  const lastMenu = useRef(contextMenu);
  if (contextMenu !== null) lastMenu.current = contextMenu;
  const menuPresence = usePresence(contextMenu !== null, MENU_EXIT_MS);

  const contextMenuActions = (id: string): ContextMenuAction[] => {
    const actions: ContextMenuAction[] = [];

    const parsed = parseObjectId(id);
    const adapter = parsed ? roomObjectAdapter(parsed) : null;
    const many = grouped && groupSet.has(id);
    if (adapter?.duplicate) {
      actions.push({
        label: t("roomMap:contextMenu.duplicate"),
        shortcut: IS_MAC ? "⌘D" : "Ctrl+D",
        onClick: () => handleDuplicate(id),
      });
    }

    if (adapter?.rotateBy) {
      const turn = (label: string, shortcut: string, degrees: number) => ({
        label,
        shortcut,
        onClick: () => {
          select(id);
          handleRotate(degrees);
        },
      });
      actions.push(
        turn(t("roomMap:contextMenu.rotate"), "R", TURN_DEG),
        turn(t("roomMap:contextMenu.rotateQuarter"), IS_MAC ? "⇧R" : "Shift+R", QUARTER_TURN_DEG),
      );
    }

    if (adapter?.remove) {
      actions.push({
        label: many ? t("roomMap:dock.deleteAll") : t("roomMap:contextMenu.delete"),
        shortcut: IS_MAC ? "⌫" : t("roomMap:shortcuts.keys.del"),
        danger: true,
        // The shortcut beside it takes the whole selection, so this does too.
        onClick: () => (many ? handleDeleteSelection() : deleteById(id)),
      });
    }

    return actions;
  };

  const identify = useHueIdentify(doc.hueBridgeIp);
  const { report: reportSpot, follow: followSpot } = useStandingSpot();
  const blinkOf = (target: BlinkTarget) => hueBlink(identify, target, hueBridgeConfigured && doc.hueBridgeIp !== null, t);
  // Its sentence says what to do and is longer than the card has room for, so it goes over the dock,
  // and leaves with the light it is about.
  const blinkFailure = docSelectedId !== null && identify.failure?.id === docSelectedId ? blinkOf({ id: docSelectedId, lightIds: [], ghost: false, unread: false }).failure : null;
  const groupSelection = (): GroupSelection | null => {
    if (!grouped) return null;
    const rows = buildObjectList(docScopedConfig, t);
    return {
      ids: groupSet,
      names: [...groupSet].map((id) => rows.find((row) => row.id === id)?.label ?? id),
      removable: Object.keys(removeGroup(docConfig, groupSet, { hueAreaId })).length > 0,
      holdsHue: [...groupSet].some((id) => parseObjectId(id)?.kind === "hue"),
      movesTogether: [...(roomGroup?.values() ?? [])].some(Boolean),
      onDelete: handleDeleteSelection,
    };
  };

  // Inline closures: the dock is not memoised, and each reads the saved room now, never a preview.
  const inspectorActions: CardActions = {
    // A chip or swatch group selects on every arrow key; the gesture keeps a run of them one
    // undo step and one save, as the zone inspector's fields do.
    onUpdateTvAnchor: (patch, held) => {
      apply((_cfg, base) => tvEdited(base, patch), fieldGesture("tv", patch, held));
    },
    onUpdateFurniture: (id, patch, held) => editFurniture(id, patch, fieldGesture(`furniture:${id}`, patch, held)),
    onUpdateDesk: (id, patch, beside) => apply((cfg) => deskEdited(cfg, id, patch, beside)),
    onUpdateUsbStrip: (stripId, patch, held) => {
      // A scrubbed LED count, density or pole goes from the strip as the scrub found it: run out to the wall
      // and back, its start had moved.
      const retape = "ledCount" in patch || "ledsPerMeter" in patch || "wrap" in patch;
      apply(
        (cfg, base) => ({
          usbStrips: cfg.usbStrips.map((s) => {
            if (s.stripId !== stripId) return s;
            const from = (retape && base.usbStrips.find((b) => b.stripId === stripId)) || s;
            const edited = { ...from, ...patch };
            const fitted = refitRetapedStrip(from, edited, cfg);
            // One already longer than the room is left where its points were put, unless it is a new length.
            const box = roomBoxOf(cfg);
            return fitted === edited && keepStripInside(from, box) !== from ? edited : keepStripInside(fitted, box);
          }),
        }),
        fieldGesture(`usb:${stripId}`, patch, held),
      );
    },
    onUpdateImageLayer: (id, patch, held) => {
      apply(
        { imageLayers: docConfig.imageLayers.map((l) => (l.id === id ? { ...l, ...patch } : l)) },
        fieldGesture(`image:${id}`, patch, held),
      );
    },
    // A held arrow in X or Y steps many times; the gesture keeps it one undo step and one save.
    onMoveObject: (id, x, y, held) => handleUpdatePosition(id, x, y, { gesture: `move:${id}`, continued: held }),
    onUpdateHueChannel: (channelIndex, patch, worldZ, held) => {
      // The shown area's channel: the same index names another light in every other area.
      const target = visibleHueChannels.find((ch) => ch.channelIndex === channelIndex);
      if (!target) return;
      const next = { ...target, ...patch };
      apply(
        { hueChannels: replaceHueChannel(docConfig.hueChannels, worldZ === undefined ? next : setHueChannelWorldZ(next, docConfig.zones, worldZ)) },
        fieldGesture(`hue:${channelIndex}`, patch, held),
      );
    },
    onUpdateDecorLight: (structureId, patch) => {
      const next = updateDecorLight(docConfig, structureId, patch);
      if (next) apply(next, fieldGesture(`decor:${structureId}`, patch));
    },
    onUpdateWallItem: (item, patch, held) => {
      const next = updateWallItem(docConfig, item, patch);
      if (next) apply(next, fieldGesture(`wall:${item.id}`, patch, held));
    },
    onDecorLightHeightChange: (structureId, height, held) => {
      const next =
        height === undefined ? updateDecorLight(docConfig, structureId, { dropMeters: undefined }) : setDecorLightHeight(docConfig, structureId, height);
      if (next) apply(next, { gesture: `decor-height:${structureId}`, continued: held });
    },
    onDriveDecorWithHue: (structureId, channelIndex) => {
      const channel = visibleHueChannels.find((ch) => ch.channelIndex === channelIndex);
      const next = channel ? driveDecorWithHue(docConfig, structureId, channel) : null;
      if (!next) return;
      apply(next);
      select(hueChannelObjectId(channelIndex));
    },
    onHueChannelHeightChange: (channelIndex, worldZ, held) => {
      const target = visibleHueChannels.find((ch) => ch.channelIndex === channelIndex);
      if (!target) return;
      // A slider, like the opacity one.
      apply(
        { hueChannels: replaceHueChannel(docConfig.hueChannels, setHueChannelWorldZ(target, docConfig.zones, worldZ)) },
        { gesture: `hue-height:${channelIndex}`, continued: held },
      );
    },
    onRename: handleRename,
    onToggleLock: (id) => {
      const ref = parseObjectId(id);
      const patch = ref ? roomObjectAdapter(ref).toggleLock(docConfig, ref, visibleHueChannels) : null;
      if (patch) apply(patch);
    },
    onDuplicate: handleDuplicate,
    onDelete: deleteById,
    onRotate: () => handleRotate(),
    onUpdateHueZone: handleHueZoneUpdate,
    onPreviewHueZone: (zoneId, zone) => {
      const view = roomDropRef.current;
      view?.holdZone(zoneId, zone);
      return view !== null;
    },
    onPreviewHueChannel: (channelIndex, channel) => {
      const view = roomDropRef.current;
      view?.holdLight(channelIndex, channel);
      return view !== null;
    },
    onPreviewLightRise: (objectId, rise) => {
      const view = roomDropRef.current;
      view?.raiseLight(objectId, rise);
      return view !== null;
    },
    onRenameHueZone: handleRenameHueZone,
    onDeleteHueZone: handleDeleteHueZone,
    onAssignChannelToZone: handleAssignChannelToZone,
    // Deep-links to Devices: no window may call `disconnect_serial_port` until the Devices page
    // carries a strip's Disconnect.
    onManageUsb: onNavigateToDevices,
    onPickStripPoint: pickStripPoint,
    onOpenLedSetup,
  };

  // The dock shows the room as it is: a preview is the stage's alone.
  const screenShown = docConfig.tvAnchor ? screenKindOf(docConfig) : null;
  const hasHue = hueBridgeConfigured || hueAreaId !== null || visibleHueChannels.length > 0 || hueZones.length > 0;
  const freeHeight = Math.max(0, canvasSize.h - ROOM_MAP_FIT_INSETS.top - ROOM_MAP_FIT_INSETS.bottom);

  return (
    <div
      ref={rootRef}
      className="lm-room-editor relative h-full"
      data-drawing-zone={drawingZone || undefined}
      onKeyDown={handleKeyDown}
      // Not :focus-visible, which WebKit sets on focus an action hands back; Tab's keyup lands here.
      onKeyUp={(event) => {
        if (event.key === "Tab" && event.target === event.currentTarget) event.currentTarget.dataset.tabbed = "";
      }}
      onBlur={(event) => {
        if (event.target === event.currentTarget) delete event.currentTarget.dataset.tabbed;
      }}
      onContextMenu={handleContextMenu}
      tabIndex={0}
    >
      <div
        className={styles.stage}
        ref={stageNode}
        data-testid="room-map-stage"
        data-stage={inRoom ? EDIT_STAGES.ROOM : EDIT_STAGES.PLAN}
        data-switched={stageSwitched || undefined}
        data-previewing={preview ? "" : undefined}
        // A piece is selected on the press, which takes the card and its field away.
        onPointerDownCapture={(event) => {
          if (event.target instanceof Element && event.target.closest(`[${ROOM_MAP_VIEWPORT_ATTR}]`)) leaveFieldIn(rootRef.current);
        }}
      >
        {inRoom ? (
          <RoomView3DHost
            config={scopedConfig}
            lampFamilies={lampFamilies}
            strips={doc.savedStrips}
            label={t("roomMap:face.editLabel")}
            selectedId={selectedId}
            group={roomGroup}
            zones={roomZones}
            bottomInset={(preview ? ROOM_MAP_PREVIEW_INSETS : ROOM_MAP_FIT_INSETS).bottom}
            topInset={ROOM_MAP_FIT_INSETS.top}
            cameraCommand={cameraCommand}
            mood={mood}
            onPick={handleRoomPick}
            onHover={hover.onHover}
            onMovePiece={landCarriedPiece}
            onMoveGroup={handleRoomGroupMove}
            selectedLocked={selectedLocked}
            onMenu={handleRoomMenu}
            onPickZone={handleRoomZonePick}
            onChangeZone={handleRoomZoneChange}
            shaped={shapedInRoom}
            onChangeStrip={handleRoomStripChange}
            onPickPoint={handleRoomPointPick}
            onFail={(failure) => onRoomFail?.(failure)}
            dropRef={roomDropRef}
            onSpot={reportSpot}
            // Both only grow, so the sum moves when either does.
            morphKey={morphKey + roomSeq}
          />
        ) : (
          <RoomMapCanvas
            config={config}
            pxPerMeter={pxPerMeter}
            canvasSize={canvasSize}
            showGrid={showGrid}
            gridStrokeWidth={gridStrokeWidth}
            selectedId={selectedId}
            onCanvasClick={handleCanvasClick}
            onImageLayerTransformChange={handleImageLayerTransformChange}
            onImageLayerSelect={handleImageLayerSelect}
            zoom={zoom}
            panOffset={panOffset}
            onZoomChange={setZoom}
            onPanChange={setPanOffset}
            panMode={spaceHeld}
            dragging={pieceDragging}
            onMarquee={handleMarquee}
          >
            <FootprintWalls
              corners={outline}
              dimensions={config.dimensions}
              pxPerMeter={pxPerMeter}
              zoom={zoom}
              panMode={spaceHeld}
              shape={roomShape}
              onMove={(footprint, gesture) => applyShape(reshaped(wallDragStart.current?.config ?? config, footprint), { gesture, continued: true })}
              onNotch={(footprint) => applyShape({ footprint })}
              onDragStart={handleWallDragStart}
              onResize={handleWallResize}
              onShapeChange={(shape, gesture) =>
                applyShape(reshaped((gesture && wallDragStart.current?.config) || config, buildFootprint(shape, config.dimensions)), gesture ? { gesture, continued: true } : undefined)
              }
              onPress={(at) => {
                const under = windowAt(config, at.x, at.y);
                if (under) select(windowObjectId(under.id));
              }}
            />

            <StructurePlan config={config} pxPerMeter={pxPerMeter} />
            {listDecorLights(config).map((light) => (
              <DecorLightObject
                key={light.id}
                light={light}
                name={decorNames.get(light.id) ?? light.id}
                pxPerMeter={pxPerMeter}
                zoom={zoom}
                roomWidth={widthMeters}
                roomDepth={depthMeters}
                selected={selectedId === decorLightObjectId(light.id)}
                panMode={spaceHeld}
                onSelect={handleDecorSelect}
                onMove={handleUpdatePosition}
              />
            ))}

            {wallItems(config).map((item) => (
              <WallItemObject
                key={item.id}
                item={item}
                config={config}
                name={wallNames.get(item.id) ?? item.id}
                pxPerMeter={pxPerMeter}
                zoom={zoom}
                selected={selectedId === wallItemObjectId(item)}
                panMode={spaceHeld}
                onSelect={pick}
                onMove={handleUpdatePosition}
              />
            ))}

            {/* Origin crosshair marker — always centered, extends to edges */}
            <OriginMarker widthM={widthMeters} depthM={depthMeters} pxPerMeter={pxPerMeter} />

            {config.usbStrips.map((strip) => (
              <UsbStripObject
                key={strip.stripId}
                placement={strip}
                pxPerMeter={pxPerMeter}
                selected={selectedId === usbStripObjectId(strip.stripId)}
                added={addedId === usbStripObjectId(strip.stripId)}
                zoom={zoom}
                panMode={spaceHeld}
                connectionStatus={stripStatus(strip).status}
                awayWord={stripStatus(strip).word}
                room={roomBox}
                openings={openings}
                bendable={strip.stripId !== backlightId}
                pole={poles.get(strip.stripId)}
                behind={strip.stripId === behind?.stripId ? behind : null}
                stops={stops}
                startHeight={stripStartHeight(config, strip)}
                point={strip === pointStrip ? stripPoint : null}
                onSelect={handleUsbStripSelect}
                onChange={handleUsbStripChange}
                onPickPoint={strip.stripId === backlightId ? undefined : pickStripPoint}
              />
            ))}

            {furnitureByHeight.map((f) => (
              <FurnitureObject
                key={f.id}
                placement={f}
                model={furnitureModels.get(f.id) ?? BOX_MODEL}
                pxPerMeter={pxPerMeter}
                selected={selectedId === furnitureObjectId(f.id)}
                added={addedId === furnitureObjectId(f.id)}
                grouped={grouped && groupSet.has(furnitureObjectId(f.id))}
                onGroupDragMove={
                  grouped && groupSet.has(furnitureObjectId(f.id))
                    ? (dx, dy) => handleGroupDragMove(furnitureObjectId(f.id), dx, dy)
                    : undefined
                }
                onGroupDragEnd={
                  grouped && groupSet.has(furnitureObjectId(f.id))
                    ? (dx, dy) => handleGroupDragEnd(furnitureObjectId(f.id), dx, dy)
                    : undefined
                }
                outside={outsideOutline(f.x + f.width / 2, f.y + f.height / 2, outline)}
                roomWidth={widthMeters}
                roomDepth={depthMeters}
                gridStepPx={gridStepPx}
                snapEnabled={showGrid}
                zoom={zoom}
                panMode={spaceHeld}
                onSelect={handleFurnitureSelect}
                onChange={handleFurnitureChange}
                onSnapDragMove={snapDragMove}
                onSnapDragEnd={snapDragEnd}
              />
            ))}

            {config.tvAnchor && (
              <TvAnchorObject
                placement={config.tvAnchor}
                autoKind={autoScreenKind(config)}
                hold={hold}
                pxPerMeter={pxPerMeter}
                selected={selectedId === TV_ANCHOR_OBJECT_ID}
                added={addedId === TV_ANCHOR_OBJECT_ID}
                gridStepPx={gridStepPx}
                snapEnabled={showGrid}
                zoom={zoom}
                panMode={spaceHeld}
                room={roomBox}
                onSelect={handleTvSelect}
                onChange={handleTvChange}
                onSnapDragMove={snapDragMove}
                onSnapDragEnd={snapDragEnd}
                grouped={grouped && groupSet.has(TV_ANCHOR_OBJECT_ID)}
                onGroupDragMove={
                  grouped && groupSet.has(TV_ANCHOR_OBJECT_ID) ? (dx, dy) => handleGroupDragMove(TV_ANCHOR_OBJECT_ID, dx, dy) : undefined
                }
                onGroupDragEnd={
                  grouped && groupSet.has(TV_ANCHOR_OBJECT_ID) ? (dx, dy) => handleGroupDragEnd(TV_ANCHOR_OBJECT_ID, dx, dy) : undefined
                }
              />
            )}

            {/* Hue channel dots + zone bounds — bug #53: bounds box must
                render even when no channels exist yet so the user can
                author a zone before the area is paired. Also
                mount whenever the user has at least one Hue zone AND
                the visibility toggle is on, so passive zones paint
                without needing an active selection. */}
            {(visibleHueChannels.length > 0 || activeHueZone !== null || (showHueZones && areaZones.length > 0)) && (
              <HueChannelOverlay
                channels={visibleHueChannels}
                liveChannelIds={liveChannelIds}
                pxPerMeter={pxPerMeter}
                roomWidthM={widthMeters}
                roomDepthM={depthMeters}
                roomHeightM={heightMeters}
                zoom={zoom}
                selectedId={selectedId}
                onSelect={handleHueChannelSelect}
                onChange={handleHueChannelChange}
                panMode={spaceHeld}
                activeHueZone={activeHueZone}
                onHueZoneCenterChange={handleHueZoneCenterChange}
                onHueZoneResize={handleHueZoneResize}
                onSnapDragMove={snapDragMove}
                onSnapDragEnd={snapDragEnd}
                glow={glow}
                allHueZones={hueZones}
                outlinedZones={showHueZones ? areaZones : NO_ZONES}
                facings={facings}
                overhead={overhead}
              />
            )}

            {drawingZone && (
              <ZoneDrawLayer
                widthM={widthMeters}
                depthM={depthMeters}
                heightM={heightMeters}
                pxPerMeter={pxPerMeter}
                zoom={zoom}
                panMode={spaceHeld}
                colour={zoneToken(hueZones.length)}
                onDraw={(rect) => {
                  setDrawingZone(false);
                  handleAddHueZone(rectToZone(rect, widthMeters, depthMeters, heightMeters));
                }}
                onCancel={() => setDrawingZone(false)}
              />
            )}

            <SnapGuideOverlay guides={snapGuides} pxPerMeter={pxPerMeter} canvasWidth={canvasSize.w} canvasHeight={canvasSize.h} zoom={zoom} />
          </RoomMapCanvas>
        )}
        {!inRoom && <PlanDropGhost ref={planGhostRef} />}
        <CarryHint
          // One line at a time over the dock: what happened outranks the keys.
          hint={notice.line ? null : inRoom ? (preview ? null : roomZones?.held ? "rise" : pieceHint) : drawingZone ? "draw" : null}
          free={inRoom && !preview && !roomZones?.held && pieceHint !== null && snapOn}
        />
        {hoveredName && (
          <HoverChip
            chipRef={hover.chipRef}
            name={hoveredName}
            lit={hoveredLight === "lit"}
            level={hoveredLight === null ? undefined : hoveredLight === "lit" ? (glow?.level ?? 0) : 0}
          />
        )}

        <CornerControls
          roomAware={roomAware}
          daylight={inRoom}
          stage={room3d ? { value: inRoom ? EDIT_STAGES.ROOM : EDIT_STAGES.PLAN, onChange: changeStage } : undefined}
          view={
            inRoom
              ? {
                  onZoomIn: () => sendCamera("in"),
                  onZoomOut: () => sendCamera("out"),
                  onReset: () => sendCamera("reset"),
                  carries: true,
                }
              : undefined
          }
          history={inRoom ? { canUndo, canRedo, onUndo: undo, onRedo: redo } : undefined}
          edit={inRoom ? undefined : {
            canUndo,
            canRedo,
            onUndo: undo,
            onRedo: redo,
            zoom,
            canvasSize,
            panOffset,
            anchor: { x: canvasSize.w / 2, y: ROOM_MAP_FIT_INSETS.top + freeHeight / 2 },
            onZoomChange: setZoom,
            onPanChange: setPanOffset,
            onFitToView: () => fitToView(16),
          }}
        />

        <RoomNotice notice={notice} hidden={preview !== null} onLeave={focusEditor}>
          <Reveal open={Boolean(error || imageError || hueZoneRejection || blinkFailure || roomFailure)} className={styles.alerts}>
            {error || imageError || hueZoneRejection || blinkFailure || roomFailure ? (
              <div className={styles.alertList}>
                {roomFailure && (
                  <div className={styles.dismissable}>
                    <Callout
                      tone="warning"
                      action={{
                        label: t("roomMap:persistRetry"),
                        onClick: () => {
                          focusEditor();
                          roomFailure.onRetry();
                        },
                      }}
                    >
                      {t("roomMap:face.viewFailed")}
                    </Callout>
                    <IconButton
                      label={t("roomMap:hueZones.rejected.dismiss")}
                      icon={<IconCloseSmall />}
                      onClick={() => {
                        focusEditor();
                        roomFailure.onDismiss();
                      }}
                    />
                  </div>
                )}
                {error && (
                  <Callout tone="error" action={{ label: t("roomMap:persistRetry"), onClick: retrySave }}>
                    {t("roomMap:persistError")}
                  </Callout>
                )}
                {imageError && (
                  <Callout tone="error">
                    {imageErrorCode === ROOM_MAP_BACKGROUND_ERROR.TOO_LARGE
                      ? t("roomMap:imageTooLarge", { maxMb: ROOM_MAP_BACKGROUND_MAX_MB })
                      : t("roomMap:imageImportError")}
                  </Callout>
                )}
                {blinkFailure && <Callout tone="warning">{blinkFailure}</Callout>}
                {hueZoneRejection && (
                  <Callout tone="error" action={{ label: t("roomMap:hueZones.rejected.dismiss"), onClick: dismissHueZoneRejection }}>
                    {t(HUE_ZONE_REFUSAL_KEYS[hueZoneRejection])}
                  </Callout>
                )}
              </div>
            ) : null}
          </Reveal>
        </RoomNotice>

        <RoomDock
          config={docScopedConfig}
          zones={areaZones}
          selectedId={docSelectedId}
          activeHueZoneId={activeHueZoneId}
          group={groupSelection()}
          followSpot={inRoom && !preview ? followSpot : null}
          blinkOf={blinkOf}
          channels={visibleHueChannels}
          areaChannels={areaChannels}
          liveChannelIds={liveChannelIds}
          stripStatus={stripStatus}
          hueBridgeStatus={hueBridgeStatus}
          savedStrips={doc.savedStrips}
          stripPoint={stripPoint}
          lampFamilies={lampFamilies}
          actions={inspectorActions}
          add={{
            screen: screenShown,
            onAddFurniture: handleAddFurniture,
            onAddPieces: handleAddPieces,
            onAddPicture: handleAddPicture,
            onAddTv: handleAddTv,
            onAddScreen: handleAddScreen,
            onSelectTv: handleTvSelect,
            onAddStrip: handleAddUsb,
            onAddImage: () => void handleAddImage(),
            onAddZone: (keyboard) => {
              if (inRoom || keyboard) return handleAddHueZone();
              notice.clear();
              setDrawingZone(true);
            },
            drop: libraryDrop,
          }}
          hue={
            hasHue
              ? {
                  state: deriveHueAreaState(hueBridgeConfigured, hueAreaId),
                  zoneCount: areaZones.length,
                  lightCount: visibleHueChannels.length,
                  channelsStatus,
                  refreshing: isLoadingChannels,
                  onRefresh: refreshChannels,
                  onNavigateToHue,
                }
              : null
          }
          room={{
            dimensions: docConfig.dimensions,
            onDimensionsChange: handleDimensionsChange,
            shape: savedShape,
            onShapeChange: handleShapeChange,
            minimumSize,
            previewing: preview !== null,
            showGrid,
            onShowGridChange: setShowGrid,
            gridStrokeWidth,
            onGridStrokeWidthChange: setGridStrokeWidth,
            showHueZones,
            onShowHueZonesChange: setShowHueZones,
            onPlan: !inRoom,
            // Spread over what is stored, so a value from a newer build survives a pick of the other.
            onCopy: rooms.onCopy,
            copyFull: rooms.full,
            surfaces: {
              value: config.surfaces,
              onChange: (patch) =>
                apply(
                  (cfg) => ({
                    // A hand-edited file may hold anything here; only an object is spread.
                    surfaces: { ...(typeof cfg.surfaces === "object" && cfg.surfaces !== null ? cfg.surfaces : {}), ...patch },
                  }),
                  { gesture: "room-surfaces", keepsLaidOut: true },
                ),
            },
          }}
          templates={dockTemplates}
          onSelect={selectFromList}
          onSelectZone={selectHueZone}
          onPopSelection={popSelection}
          onFocusEditor={focusEditor}
        />
      </div>

      {menuPresence.mounted && lastMenu.current && (
        <ContextMenu
          x={lastMenu.current.x}
          y={lastMenu.current.y}
          actions={contextMenuActions(lastMenu.current.targetId)}
          onClose={closeContextMenu}
          leaving={menuPresence.leaving}
        />
      )}
    </div>
  );
}
