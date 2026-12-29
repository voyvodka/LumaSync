import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { useTranslation } from "react-i18next";

import { shortPortName } from "@/features/device/model/deviceRail";
import { placementStrip } from "@/features/strips/model/placementStrip";
import { usePreference } from "@/features/persistence/preferences";
import { screenKindOf } from "@/features/room-view/model/furnitureModel";
import { isDevice } from "@/features/room-view/model/deviceLooks";
import { outlineCorners } from "@/features/room-view/model/roomOutline";
import { hexCss, stripStops } from "@/features/room-view/model/roomMood";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import { screenHold } from "@/features/room-view/model/screenHold";
import { hueOverhead } from "../model/hueHang";
import { inLamps, storedRoom, turnAngle } from "../model/hueLamps";
import { broughtTogether } from "../model/lampTogether";
import type { AboveHeld } from "@/features/room-view/ui/aboveView";
import { editTools } from "@/features/room-view/ui/editTools";
import { RoomView3DHost } from "@/features/room-view/ui/RoomView3DHost";
import type { CardTarget, GroupMembers, RoomDropTarget } from "@/features/room-view/ui/RoomView3D";
import type { LightId } from "@/shared/contracts/lights";
import type {
  FurniturePlacement,
  HueChannelPlacement,
  HueFixture,
  RoomCorner,
  RoomDimensions,
  RoomMapConfig,
  TvAnchorPlacement,
  UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import {
  replaceHueChannel,
  resolveHueFixture,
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
import { cx } from "@/shared/lib/cx";
import { useForcedColors } from "@/shared/lib/useForcedColors";

import { driveDecorWithHue, setDecorLightHeight, updateDecorLight } from "../model/decorLight";
import { deriveHueAreaState } from "../model/hueAreaState";
import { roomOnShow, zonesOnShow } from "../model/hueChannelScope";
import { planMetresToHue, setHueChannelWorldZ } from "../model/hueChannelPosition";
import { onPlan, planPatch, type PlanRect } from "../model/floorPlan";
import { movedLights } from "../model/movedLights";
import {
  hueChannelObjectId,
  imageLayerObjectId,
  parseObjectId,
  TV_ANCHOR_OBJECT_ID,
  usbStripObjectId,
} from "../model/objectId";
import { outsidePieces } from "../model/outsidePieces";
import { newlyOverlapping } from "../model/overlappingPieces";
import type { RoomAwareStatus } from "../model/roomAware";
import { applyRoomTemplate } from "../model/roomTemplate";
import { type Arrow, arrowOnPlan } from "../model/cameraArrows";
import { aboveMarks, aimAt, stripMark } from "../model/aboveMarks";
import { EDIT_STAGES, type EditStage } from "../model/editStage";
import { type CarryHint as Hint, carryHint } from "../model/carryHint";
import { movesFlat } from "../model/flatRoom";
import { buildObjectList } from "../model/objectList";
import { dropZones, zoneDrop } from "../model/zoneDrop";
import { zoneMarks } from "../model/zoneMarks";
import { clampZoneCenter, ZONE_CENTER_KEY_STEP, ZONE_CENTER_KEY_STEP_LARGE } from "../model/zoneCube";
import { getZoneColor, zoneToken } from "../model/zoneColor";
import { rectToZone, type ZoneRect } from "../model/zoneRect";
import { canRemove, roomObjectAdapter, worldStep } from "../model/roomObjectKinds";
import { wallItemEdited, wallItemOf } from "../model/wallItems";
import { useFurnitureModels } from "../state/useFurnitureModels";
import { useHoverChip } from "../state/useHoverChip";
import { useLightNames } from "../state/useLightNames";
import { useLandCarried } from "../state/useLandCarried";
import { useLibraryDrop } from "../state/useLibraryDrop";
import type { RoomMapDocument } from "../state/useRoomMapDocument";
import { useRoomMapGridSettings } from "../state/useRoomMapGridSettings";
import { useRoomMood } from "../state/useRoomMood";
import { awayWordOf, unlitStrips, useUsbStripStatus } from "../state/useUsbStripStatus";
import {
  buildFootprint,
  describeFootprint,
  type FootprintShape,
  footprintMinimumSize,
} from "../model/roomFootprint";
import { backlightOf } from "../model/backlight";
import { brandOf } from "../model/brandLamps";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { setLook } from "@/features/looks/state/setLook";
import { lampTurnedTo, screenEdited } from "../model/carryLanding";
import { hangsAsTv, staysOnKey } from "../model/screenTurned";
import { keepStripInside, roomBoxOf } from "../model/pieceGeometry";
import { removeStripCorner } from "../model/stripCorners";
import { refitRetapedStrip } from "../model/stripFit";
import { deskEdited, furnitureEdited } from "../model/deskEdit";
import { pressIsFor } from "../model/pressUnder";
import { lastPoint, raisePointBy, stepPoint } from "../model/stripPath";
import { woundAt } from "../model/stripWrap";
import { gridStepMetres } from "../model/gridStep";
import { carryGroup } from "../model/groupMove";
import { removeGroup } from "../model/groupRemove";
import { reshaped, type RoomSideResize, withLightsInside } from "../model/roomResize";
import { fieldGesture } from "../state/fieldGesture";
import { useAboveFeed } from "../state/useAboveFrame";
import { useAboveGround } from "../state/useAboveGround";
import { useCameraCommand } from "../state/useCameraCommand";
import { useLampOnScreen } from "../state/useLampOnScreen";
import { useHueIdentify } from "../state/useHueIdentify";
import { canCopy, useGroupKeys } from "../state/useGroupKeys";
import { useGroupSelection } from "../state/useGroupSelection";
import type { HueZoneRefusal } from "../model/hueZoneRules";
import { roomBeforeSizes, type RoomMapPatch } from "../state/roomMapReducer";
import { useFloorPlans } from "../state/useFloorPlans";
import { useRoomMapHueZones } from "../state/useRoomMapHueZones";
import type { ApplyOptions } from "../state/useRoomMapState";
import { useRoomMapImageLayers } from "../state/useRoomMapImageLayers";
import { ARROW_DIRECTIONS, QUARTER_TURN_DEG, TURN_DEG, useRoomMapObjects } from "../state/useRoomMapObjects";
import { usePlaceLight, useUnplacedLights } from "../state/useLightPlacing";
import { useRoomSizes } from "../state/useRoomSizes";
import { useSpaceHeld } from "../state/useSpaceHeld";
import { useStripBlink } from "../state/useStripBlink";
import { useStandingSpot } from "../state/useStandingSpot";
import { AboveLayer, type AboveMarksProps, AboveOverlay } from "./above/AboveOverlay";
import { AboveNotch } from "./above/AboveNotch";
import { AbovePicked } from "./above/AbovePicked";
import { AbovePlan } from "./above/AbovePlan";
import { AboveSketch } from "./above/AboveSketch";
import { HoverChip } from "./view/HoverChip";
import { type BlinkTarget, hueBlink, lightBlink } from "./view/hueBlink";
import { CarryHint } from "./CarryHint";
import { ContextMenu, type ContextMenuAction } from "./ContextMenu";
import { CornerControls } from "./CornerControls";
import { type DrawerBox, insetsBeside, ROOM_MAP_FIT_INSETS } from "./dock/dockGeometry";
import type { CardActions } from "./dock/DockCard";
import type { GroupSelection } from "./dock/GroupCard";
import { RoomDock } from "./dock/RoomDock";
import { FLAT_ROOM_ATTR, FlatRoom } from "./flat/FlatRoom";
import { IS_MAC } from "./keyCaps";
import { useEscapeCancels } from "./objects/dragIntent";
import styles from "./RoomMapEditor.module.css";
import { NotSaved, RoomNotice } from "./RoomNotice";
import noticeStyles from "./RoomNotice.module.css";

const NO_FAMILIES: ReadonlyMap<number, LampFamily> = new Map();
const NO_NAMES: ReadonlyMap<number, string> = new Map();
/** Past the object menu's exit. */
const MENU_EXIT_MS = 200;

export interface RoomMapEditorProps {
  /** The map, its history and its Hue area, owned by the surface so they outlive this face. */
  doc: RoomMapDocument;
  /** Opens Devices, where a bridge is paired, an area picked and a strip managed. */
  onNavigateToDevices?: () => void;
  onNavigateToHue?: () => void;
  /** Opens LED Setup on a saved strip, or with none named on the first. */
  onOpenLedSetup?: (stripId: string | null) => void;
  /** App-level Hue reachability; `undefined` (an embed with no source of truth) shows no state. */
  hueReachable?: boolean;
  /** The room-aware chip's state; `null` hides it. */
  roomAware?: RoomAwareStatus | null;
  /** Take the keys on mount: the face opened from a control the switch just took away. */
  focusOnMount?: boolean;
  /** Each Hue channel's fixture as the bridge names it, for the inspector's model choice. */
  lampFamilies?: ReadonlyMap<number, LampFamily>;
  /** What the bridge calls each, by its channel index. */
  lampNames?: ReadonlyMap<number, string>;
  /** Whether the room can be edited in 3D: false once it could not be drawn, which `onRoomFail` reports. */
  room3d?: boolean;
  onRoomFail?: (error: unknown) => void;
  /** Said over the flat picture while the 3D room could not be drawn; null once dismissed or before any failure. */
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
  return e.target instanceof Element && e.target.closest(`[${FLAT_ROOM_ATTR}]`) !== null;
}

/** Raising by a drag is the 3D room's: looked down on, up and down is a line seen end on. */
const seenHint = (hint: Hint | null, down: boolean): Hint | null => (down && hint === "rise" ? "move" : hint);

/** A letter there looks an entry up. */
const inList = (target: EventTarget) => target instanceof Element && target.closest('[role="menu"], [role="listbox"], [role="dialog"]') !== null;

export function RoomMapEditor({
  doc,
  onNavigateToDevices,
  onNavigateToHue,
  onOpenLedSetup,
  hueReachable,
  roomAware = null,
  focusOnMount = false,
  lampFamilies = NO_FAMILIES,
  lampNames = NO_NAMES,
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
  /** What it keeps clear of while it does. */
  const [clearOfDrawer, setClearOfDrawer] = useState(ROOM_MAP_FIT_INSETS);
  /** What was on show before it. */
  const templateBefore = useRef<RoomMapConfig | null>(null);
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
    const room = inLamps(applyRoomTemplate(storedRoom(over), from));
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
  const focusEditor = useCallback(() => rootRef.current?.focus({ preventScroll: true }), []);
  const [picked, setStageState] = useState<EditStage>(lastStage);
  // The stage the editor opens on is there at once; only a switch fades one in.
  const [stageSwitched, setStageSwitched] = useState(false);
  const setStage = useCallback((next: EditStage) => {
    lastStage = next;
    setStageState(next);
    setStageSwitched(true);
  }, []);
  // The flat picture is all there is where no 3D can be drawn, and one more way to work in high contrast colours.
  const contrast = useForcedColors();
  const stage: EditStage = !room3d ? EDIT_STAGES.FLAT : picked === EDIT_STAGES.FLAT && !contrast ? EDIT_STAGES.ROOM : picked;
  const flat = stage === EDIT_STAGES.FLAT;
  // From straight above, with marks over it.
  const above = stage === EDIT_STAGES.ABOVE;
  const snapOn = usePreference("roomMapSnapToObjects");
  // A floor plan lies under the room from above alone: a card for one opens that view with it.
  const showPlanOf = useCallback(
    (objectId: string | null) => {
      if (room3d && objectId !== null && parseObjectId(objectId)?.kind === "image") setStage(EDIT_STAGES.ABOVE);
    },
    [room3d, setStage],
  );
  const selectImage = useCallback(
    (objectId: string | null) => {
      showPlanOf(objectId);
      select(objectId);
    },
    [showPlanOf, select],
  );
  const [drawingZone, setDrawingZone] = useState(false);
  // Anything picked or changed meanwhile ends the draw: the layer would put a zone on top of it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each is a trigger, not a value read.
  useEffect(() => setDrawingZone(false), [docSelectedId, activeHueZoneId, docConfig, template]);
  // The other way, the card of something 3D does not draw closes with the view that does.
  const changeStage = useCallback(
    (next: EditStage, pressed = false) => {
      setDrawingZone(false);
      notice.clear();
      // R and the arrows are the room's: left on the button a pointer pressed, they did nothing.
      if (pressed) focusEditor();
      if (next !== EDIT_STAGES.ABOVE) {
        if (selectedId !== null && parseObjectId(selectedId)?.kind === "image") select(null);
      }
      setStage(next);
    },
    [selectedId, select, setStage, notice.clear, focusEditor],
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
    () => (!preview ? zoneMarks(scopedConfig, areaZones.map((zone) => zone.id), activeHueZoneId, selectedId, showHueZones) : null),
    [preview, scopedConfig, areaZones, activeHueZoneId, selectedId, showHueZones],
  );

  const furnitureModels = useFurnitureModels(config);
  const hold = useMemo(() => screenHold(config, furnitureModels), [config, furnitureModels]);
  const backlightId = useMemo(() => backlightOf(config)?.strip.stripId, [config]);
  const marks = useMemo(() => aboveMarks(scopedConfig, { models: furnitureModels, overhead, screen: hold }), [scopedConfig, furnitureModels, overhead, hold]);
  const aim = useCallback((at: { x: number; y: number }, pxPerMetre: number) => aimAt(marks, at, pxPerMetre), [marks]);
  const aboveFeed = useAboveFeed();
  const stops = useMemo(() => stripStops(mood), [mood]);
  const spaceHeld = useSpaceHeld();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const hover = useHoverChip(stageRef);
  // A piece is only named; a light the bridge lost is off whatever the room is doing.
  const hoveredLight = useMemo(() => {
    const ref = hover.hoveredId ? parseObjectId(hover.hoveredId) : null;
    if (ref?.kind !== "hue") return null;
    const ch = visibleHueChannels.find((c) => c.channelIndex === ref.channelIndex);
    const lost = liveChannelIds != null && ch?.channelId != null && !liveChannelIds.has(ch.channelId);
    return glow && !lost ? "lit" : "off";
  }, [hover.hoveredId, visibleHueChannels, liveChannelIds, glow]);
  const names = useLightNames(lampNames);
  const rowNames = useMemo(() => new Map(buildObjectList(scopedConfig, names, t).map((row) => [row.id, row.label])), [scopedConfig, names, t]);
  const nameOf = useCallback((objectId: string) => rowNames.get(objectId) ?? "", [rowNames]);
  // The picked one says its name beside itself.
  const hoveredName = !preview && hover.hoveredId && !((above || flat) && hover.hoveredId === selectedId) ? (rowNames.get(hover.hoveredId) ?? null) : null;
  const lostLights = useMemo(
    () => new Set(visibleHueChannels.filter((ch) => liveChannelIds != null && ch.channelId != null && !liveChannelIds.has(ch.channelId)).map((ch) => hueChannelObjectId(ch.channelIndex))),
    [visibleHueChannels, liveChannelIds],
  );

  const dockTemplates = useMemo(
    () => ({
      onPreview: (next: RoomMapConfig | null, drawer?: DrawerBox) => {
        if (next === template) return;
        if (drawer && stageRef.current) setClearOfDrawer(insetsBeside(stageRef.current.getBoundingClientRect(), drawer));
        templateBefore.current = template;
        setTemplate(next);
        setMorphKey((key) => key + 1);
      },
      onMoveOn: () => {
        if (roomDropRef.current?.giveUp()) setTemplate(templateBefore.current);
      },
      onApply: (next: RoomMapConfig) => {
        const done = rooms.onPick(next, { shown: layOut(docConfig, next) });
        // On show until it is known whether it opens beside this room and that is written, or the room being
        // left flashed up in between. The room that opens takes it down; a failure leaves this one as it was.
        if (next !== template) {
          setTemplate(next);
          setMorphKey((key) => key + 1);
        }
        void done.then((result) => {
          if (result === "opened") return;
          setTemplate(null);
          setMorphKey((key) => key + 1);
        });
      },
      full: rooms.noSpace,
    }),
    [template, docConfig, rooms.onPick, rooms.noSpace, layOut],
  );
  // What was refused was about a zone of the room left.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another room is the trigger.
  useEffect(() => dismissHueZoneRejection(), [roomSeq]);

  const { stripStatus, hueBridgeStatus, nowOf: lightNow } = useUsbStripStatus(hueReachable);
  const unplaced = useUnplacedLights(docScopedConfig, stripStatus);
  const placeLight = usePlaceLight(doc);
  /** The port a strip is on, as its own words over the room; null for anything else. */
  const portOf = useCallback(
    (objectId: string) => {
      const strip = scopedConfig.usbStrips.find((s) => usbStripObjectId(s.stripId) === objectId);
      if (!strip) return null;
      const { port } = stripStatus(strip);
      return port && shortPortName(port);
    },
    [scopedConfig.usbStrips, stripStatus],
  );
  const unlit = useMemo(() => unlitStrips(scopedConfig.usbStrips, stripStatus), [scopedConfig.usbStrips, stripStatus]);
  /** The strips that cannot be lit, each with the word Lights has for it. */
  const awayStrips = useMemo(
    () =>
      new Map(
        scopedConfig.usbStrips.flatMap((strip) => {
          const word = awayWordOf(stripStatus(strip));
          return word ? [[usbStripObjectId(strip.stripId), t(word)] as const] : [];
        }),
      ),
    [scopedConfig.usbStrips, stripStatus, t],
  );
  const hoveredAway = hover.hoveredId === null ? undefined : awayStrips.get(hover.hoveredId === TV_ANCHOR_OBJECT_ID && backlightId ? usbStripObjectId(backlightId) : hover.hoveredId);

  const { show: say } = notice;
  const sayNoWall = useCallback(() => say({ text: t("roomMap:notice.noRoomOnWall") }), [say, t]);
  const sayNoMonitorPlace = useCallback(() => say({ text: t("roomMap:notice.noRoomForMonitor") }), [say, t]);
  // Kept with the light and not in the room, so the room's undo knows nothing of it.
  const changeLook = (light: LightId, look: HueFixture | null) => {
    const was = lightsStore.store.get().snapshot?.lights.find(({ id }) => id === light)?.device?.look ?? null;
    if (was === look) return;
    const failed = () => say({ text: t("device:light.notSaved"), failed: true });
    const back = () => void setLook(light, was).then((isKept) => isKept || failed());
    void setLook(light, look).then((isKept) =>
      isKept ? say({ text: t("roomMap:notice.lookChanged"), action: { label: t("roomMap:rooms.undo"), onPress: back }, undo: back }) : failed(),
    );
  };
  const sayTookOver = useCallback(() => say({ text: t("roomMap:notice.monitorTookOver"), action: { label: t("roomMap:rooms.undo"), onPress: undo } }), [say, t, undo]);
  const {
    handleAddTv,
    handleAddScreen,
    handleAddFurniture,
    handleAddPieces,
    handleAddMonitor,
    handleFollowMonitor,
    handleAddWallItem,
    handleAddHouseLamp,
    handleAddUsb,
    deleteById,
    handleDelete,
    handleRotate,
    handleDuplicate,
    handleArrowNudge,
    handleUpdatePosition,
    handleRename,
  } = useRoomMapObjects({ config: docConfig, hueAreaId, hueBridgeConfigured, apply, selectedId: docSelectedId, select, onNoWall: sayNoWall, onNoMonitorPlace: sayNoMonitorPlace, onTookOver: sayTookOver });

  const { handleAddImage, imageError, imageErrorCode } = useRoomMapImageLayers({ apply, select: selectImage, roomSeq });

  const { widthMeters, depthMeters, heightMeters } = config.dimensions;
  const gridStepM = gridStepMetres(widthMeters);

  // biome-ignore lint/correctness/useExhaustiveDependencies: on mount only
  useEffect(() => {
    if (focusOnMount) focusEditor();
  }, []);
  const { groupSet, grouped, pick, pickAll, nudgeGroup, handleMarquee, handleDeleteSelection } =
    useGroupSelection({ config, docConfig, docSelectedId, selectedId, visibleHueChannels, hueAreaId, apply, select, handleDelete, onTookOver: sayTookOver });
  /** Whether a piece has an angle to turn; a light as its card says. */
  const turns = useCallback(
    (id: string) => {
      const ref = parseObjectId(id);
      if (!ref || ref.kind !== "hue") return ref !== null && roomObjectAdapter(ref).rotateBy !== null;
      const lamp = visibleHueChannels.find((ch) => ch.channelIndex === ref.channelIndex);
      const look = lamp && (resolveHueFixture(lamp) ?? lampFamilies.get(ref.channelIndex) ?? "bulb");
      return look !== undefined && (isDevice(look) || turnAngle(lamp!, look, docConfig) !== null);
    },
    [visibleHueChannels, lampFamilies, docConfig],
  );
  const rotateOne = useCallback<typeof handleRotate>((...step) => selectedId !== null && turns(selectedId) && handleRotate(...step), [selectedId, turns, handleRotate]);
  const { rotate, duplicate } = useGroupKeys({
    docConfig,
    selectedId,
    groupSet,
    grouped,
    hueAreaId,
    apply,
    pickAll,
    notice,
    rotateOne,
    duplicateOne: handleDuplicate,
  });
  // A pick from the list leaves the zone: a zone kept active dims every light outside it.
  const selectFromList = useCallback(
    (id: string, additive = false) => {
      showPlanOf(id);
      pick(id, additive);
      selectHueZone(null);
    },
    [showPlanOf, pick, selectHueZone],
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
  // Its keys are the one piece's: a group is neither turned nor raised. A strip stays where it is in the flat picture.
  const pieceHint = grouped || (flat && docSelectedId !== null && !movesFlat(docSelectedId)) ? null : carryHint(docConfig, docSelectedId, { hueAreaId });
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

  // Empty ground lets go of both: `select(null)` alone left a zone selected under the palette.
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
  const handleUsbStripChange = useCallback(
    (updated: UsbStripPlacement) => {
      // As it was put down, which is in the room: slid inside here as well, one point dragged of a strip
      // longer than the room took the others along.
      const put = (cfg: RoomMapConfig, s: UsbStripPlacement) => (resolveStripWrap(s) ? woundAt(cfg, s, { x: updated.startX, y: updated.startY }) : updated);
      apply((cfg) => ({ usbStrips: cfg.usbStrips.map((s) => (s.stripId === updated.stripId ? put(cfg, s) : s)) }));
    },
    [apply],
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
  // From the piece as the gesture found it: held to the walls on the way, a drag across a size came back elsewhere.
  const editFurniture = useCallback(
    (id: string, patch: Partial<FurniturePlacement>, options?: ApplyOptions) =>
      apply((_cfg, base) => furnitureEdited(base, id, patch), options),
    [apply],
  );
  // Its place and size alone: a gesture on it changes nothing else.
  const handleFurnitureChange = useCallback(
    ({ id, x, y, width, height, rotation }: FurniturePlacement) => editFurniture(id, { x, y, width, height, rotation }),
    [editFurniture],
  );
  /** With a point picked the key is about it: a corner goes, an end stays. */
  const deletePicked = useCallback(() => {
    if (stripPoint === null || !pointStrip) return handleDeleteSelection();
    if (pointStrip.locked || stripPoint === 0 || stripPoint === lastPoint(pointStrip)) return;
    handleUsbStripChange(removeStripCorner(pointStrip, stripPoint - 1));
  }, [stripPoint, pointStrip, handleDeleteSelection, handleUsbStripChange]);
  /** From above a press carries what it lands on, picked or not. */
  const canCarry = useCallback(
    (objectId: string) => {
      const ref = parseObjectId(objectId);
      return ref !== null && !roomObjectAdapter(ref).isLocked(config, ref, { hueAreaId });
    },
    [config, hueAreaId],
  );
  const drawZone = useCallback(
    (rect: ZoneRect) => {
      setDrawingZone(false);
      handleAddHueZone(rectToZone(rect, widthMeters, depthMeters, heightMeters));
    },
    [handleAddHueZone, widthMeters, depthMeters, heightMeters],
  );
  const roomDropRef = useRef<RoomDropTarget | null>(null);
  const underHandle = useCallback(
    (clientX: number, clientY: number) => {
      const id = roomDropRef.current?.pieceAt(clientX, clientY);
      return id && selectedId !== null && id !== selectedId ? { id, takes: pressIsFor(scopedConfig, selectedId, id) } : null;
    },
    [selectedId, scopedConfig],
  );
  // In 3D an arrow means what it means on screen, which turns with the camera.
  const asSeen = useCallback((arrow: Arrow) => (roomDropRef.current ? arrowOnPlan(arrow, roomDropRef.current.azimuth()) : arrow), []);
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
  const handleTvSelect = useCallback(() => pick(TV_ANCHOR_OBJECT_ID, false), [pick]);
  const handleTvChange = useCallback((updated: TvAnchorPlacement) => apply((cfg) => screenEdited(cfg, updated)), [apply]);
  // With nothing on the plan picked: the zone being edited, else the eye.
  const handleRoomArrow = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const arrow = ARROW_DIRECTIONS[e.key];
      if (!arrow) return;
      e.preventDefault();
      if (!activeHueZone) {
        sendCamera(arrow.x > 0 ? "right" : arrow.x < 0 ? "left" : arrow.y < 0 ? "up" : "down", e.shiftKey);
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
        sendCamera("reset");
        return;
      }
      // Duplicate: Cmd+D (Mac) / Ctrl+D (Win/Linux)
      if ((e.metaKey || e.ctrlKey) && letter === "d") {
        e.preventDefault();
        duplicate(e.repeat);
        return;
      }
      // Editor-wide, though a bare key: it changes how the room is seen and touches no piece.
      if (letter === "t" && room3d && !e.metaKey && !e.ctrlKey && !e.altKey && !inList(e.target)) {
        e.preventDefault();
        if (!e.repeat) changeStage(above ? EDIT_STAGES.ROOM : EDIT_STAGES.ABOVE);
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
        rotate(e.shiftKey ? QUARTER_TURN_DEG : TURN_DEG, e.repeat, true);
      } else if (grouped && ARROW_DIRECTIONS[e.key]) {
        e.preventDefault();
        nudgeGroup(asSeen(ARROW_DIRECTIONS[e.key]!), e.shiftKey, e.repeat);
      } else if (selectedId) {
        handleArrowNudge(e, asSeen);
      } else {
        handleRoomArrow(e);
      }
    },
    [deletePicked, shapedStrip, grouped, stepStripPoint, stripPoint, nudgePoint, rotate, nudgeGroup, handleArrowNudge, asSeen, handleRoomArrow, duplicate, undo, redo, popSelection, selectedId, room3d, above, changeStage, preview, sendCamera],
  );

  const { typeSize, landWall } = useRoomSizes(doc);
  const sizeTyped = useRef(false);
  // On the saved room, as the dock that calls these shows it: a preview's furniture is no one's yet.
  const handleDimensionsChange = useCallback(
    (d: RoomDimensions, held?: boolean) => {
      const { widthMeters: savedWidth, depthMeters: savedDepth } = docConfig.dimensions;
      // A height moves nothing, so it has nothing to say.
      sizeTyped.current = d.widthMeters !== savedWidth || d.depthMeters !== savedDepth;
      typeSize(d, held);
    },
    [typeSize, docConfig],
  );

  const outline = useMemo(
    () => resolveRoomFootprint({ dimensions: config.dimensions, footprint: config.footprint }),
    [config.dimensions, config.footprint],
  );
  const flatDropRef = useRef<CardTarget | null>(null);
  const libraryDrop = useLibraryDrop({
    rootRef,
    config,
    outline,
    targetRef: flat ? flatDropRef : roomDropRef,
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
  // One write as it is let go: everything else in the room stays where it is on screen.
  const handleWallLanded = useCallback(
    (room: RoomSideResize) => {
      roomDropRef.current?.stay(room.shift);
      landWall(room);
    },
    [landWall],
  );
  const handleReshape = useCallback((corners: RoomCorner[]) => applyShape((cfg) => withLightsInside(cfg, reshaped(cfg, corners))), [applyShape]);
  const floorPlans = useFloorPlans(config.imageLayers, above);
  const pickedLayer = selectedRef?.kind === "image" ? config.imageLayers.find((l) => l.id === selectedRef.layerId) : undefined;
  const pickedPlan = above && pickedLayer ? floorPlans.find((plan) => plan.id === pickedLayer.id) : undefined;
  const holdPlan = (at: PlanRect | null) => pickedPlan && roomDropRef.current?.holdPlan(pickedPlan.id, at);
  const landPlan = (to: PlanRect, sized: boolean) => {
    if (!pickedPlan) return;
    const { id, image } = pickedPlan;
    const patch = planPatch(to, { width: image.naturalWidth, height: image.naturalHeight }, sized);
    apply((cfg) => ({ imageLayers: cfg.imageLayers.map((l) => (l.id === id ? { ...l, ...patch } : l)) }));
  };
  // With something picked the first click on the floor lets go of it, as everywhere; the next one takes the plan there.
  const handleFloorClick = (at: RoomCorner): boolean => {
    if (pickedPlan) return onPlan(pickedPlan, at);
    if (selectedId !== null || activeHueZoneId !== null) return false;
    const under = floorPlans.filter((plan) => onPlan(plan, at)).pop();
    if (under) select(imageLayerObjectId(under.id));
    return under !== undefined;
  };
  useEscapeCancels(() => above && drawingZone, () => setDrawingZone(false));
  const { ground, sketch } = useAboveGround({
    config,
    drawing: drawingZone ? drawZone : null,
    onBox: handleMarquee,
    onResize: handleWallLanded,
    onReshape: handleReshape,
    plan: pickedPlan && !pickedLayer?.locked ? { rect: pickedPlan, onHold: holdPlan, onMove: (to) => landPlan(to, false) } : null,
    onFloor: handleFloorClick,
  });
  const shownFootprint = useRef(docConfig.footprint);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the changed room is the trigger.
  useLayoutEffect(() => {
    const edited = shapeEdited.current && shownFootprint.current !== docConfig.footprint;
    const sized = sizeTyped.current ? roomBeforeSizes(storedRoom(docConfig)) : undefined;
    const before = sized && inLamps(sized);
    shapeEdited.current = false;
    sizeTyped.current = false;
    shownFootprint.current = docConfig.footprint;
    const outside = edited || before ? outsidePieces(docConfig) : [];
    const [first, ...others] = before && outside.length === 0 ? newlyOverlapping(before, docConfig) : outside;
    const lights = before ? movedLights(before, docScopedConfig) : 0;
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
      applyShape((_cfg, base) => withLightsInside(base, reshaped(base, buildFootprint(shape, base.dimensions))), held === undefined ? undefined : { gesture: "room-shape", continued: held }),
    [applyShape],
  );

  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  // Selected first: the menu's R turns the selection.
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

  // A picture stays on its wall when the rest goes round.
  const groupTurns = [...(roomGroup ?? [])].some(([member, moves]) => moves && parseObjectId(member)?.kind !== "picture");
  const groupCopies = [...groupSet].some(canCopy);
  const contextMenuActions = (id: string): ContextMenuAction[] => {
    const actions: ContextMenuAction[] = [];

    const parsed = parseObjectId(id);
    const adapter = parsed ? roomObjectAdapter(parsed) : null;
    const many = grouped && groupSet.has(id);
    if (many ? groupCopies : adapter?.duplicate) {
      actions.push({
        label: t("roomMap:contextMenu.duplicate"),
        shortcut: IS_MAC ? "⌘D" : `${t("common:keys.ctrl")}+D`,
        onClick: () => (many ? duplicate() : handleDuplicate(id)),
      });
    }

    if (many ? groupTurns : turns(id)) {
      const turn = (label: string, shortcut: string | undefined, degrees: number) => ({
        label,
        shortcut,
        onClick: () => {
          select(id);
          rotate(degrees);
        },
      });
      if (!many && parsed?.kind === "tv" && hangsAsTv(scopedConfig)) actions.push(turn(t("roomMap:contextMenu.nextWall"), staysOnKey(scopedConfig) ? undefined : "R", TURN_DEG));
      else
        actions.push(
          turn(t("roomMap:contextMenu.rotate"), "R", TURN_DEG),
          turn(t("roomMap:contextMenu.rotateQuarter"), IS_MAC ? "⇧R" : `${t("common:keys.shift")}+R`, QUARTER_TURN_DEG),
        );
    }

    if (parsed && canRemove(docConfig, parsed)) {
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
  const lightBlinks = useStripBlink();
  const blinkOf = (target: BlinkTarget) => target.now ? lightBlink(lightBlinks, target.id, target.now, t) : hueBlink(identify, target, hueBridgeConfigured && doc.hueBridgeIp !== null, t);
  const setLampOnScreen = useLampOnScreen({ areaId: hueAreaId, areaChannels, placed: visibleHueChannels, families: lampFamilies, names });
  // Its sentence says what to do and is longer than the card has room for, so it goes over the dock,
  // and leaves with the light it is about.
  const blinkFailure = docSelectedId !== null && identify.failure?.id === docSelectedId ? blinkOf({ id: docSelectedId, lightIds: [], ghost: false, unread: false }).failure : null;
  const groupSelection = (): GroupSelection | null => {
    if (!grouped) return null;
    const rows = buildObjectList(docScopedConfig, names, t);
    return {
      ids: groupSet,
      names: [...groupSet].map((id) => rows.find((row) => row.id === id)?.label ?? id),
      removable: Object.keys(removeGroup(docConfig, groupSet, { hueAreaId })).length > 0,
      holdsHue: [...groupSet].some((id) => {
        const ref = parseObjectId(id);
        return ref?.kind === "hue" && !canRemove(docConfig, ref);
      }),
      movesTogether: [...(roomGroup?.values() ?? [])].some(Boolean),
      turns: groupTurns,
      copies: groupCopies,
      onRotate: () => rotate(),
      onDuplicate: () => duplicate(),
      onDelete: handleDeleteSelection,
    };
  };

  // Inline closures: the dock is not memoised, and each reads the saved room now, never a preview.
  const inspectorActions: CardActions = {
    // A chip or swatch group selects on every arrow key; the gesture keeps a run of them one
    // undo step and one save, as the zone inspector's fields do.
    onUpdateTvAnchor: (patch, held) => {
      apply((_cfg, base) => screenEdited(base, patch), fieldGesture("tv", patch, held));
    },
    onFollowMonitor: (id) => {
      const patch = handleFollowMonitor(id);
      if (!patch) return;
      // The room does not know which display its screen is, so the line says where that is chosen.
      const lit = (backlightOf({ ...docConfig, ...patch }) ?? backlightOf(docConfig))?.strip;
      const strip = (lit && placementStrip(lit, doc.savedStrips)?.id) ?? null;
      say({ text: t("roomMap:notice.followsMonitor"), action: onOpenLedSetup && doc.savedStrips.length > 0 ? { label: t("roomMap:inspector.usbLedSetup"), onPress: () => onOpenLedSetup(strip) } : undefined });
    },
    onUpdateFurniture: (id, patch, held) => editFurniture(id, patch, fieldGesture(`furniture:${id}`, patch, held)),
    onUpdateStands: (patch) => apply(patch),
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
    onTurnHueLamp: (channelIndex, angle, held) =>
      // From where the scrub began: stepped one from another, what a wall pushed it in by on the way stayed.
      apply((_cfg, base) => lampTurnedTo(base, channelIndex, angle, { hueAreaId }) ?? {}, fieldGesture(`hue:${channelIndex}`, { angle }, held)),
    onBringLampTogether: (channelIndex, family) => apply((cfg) => broughtTogether(cfg, channelIndex, family, hueAreaId) ?? {}),
    onUpdateHueChannel: (channelIndex, patch, worldZ, held) => {
      // The shown area's channel: the same index names another light in every other area.
      const target = visibleHueChannels.find((ch) => ch.channelIndex === channelIndex);
      if (!target) return;
      const light = "fixture" in patch ? brandOf(target)?.lightId : undefined;
      // What a light of another brand is, is said of the light and not of its place, which follows it (`settledLights`).
      if (light !== undefined) changeLook(light, patch.fixture ?? null);
      const next = light === undefined ? { ...target, ...patch } : target;
      if (next === target && worldZ === undefined) return;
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
      const shown = (map: RoomMapConfig) => roomOnShow(map, hueAreaId, hueBridgeConfigured);
      apply((cfg, base) => wallItemEdited(shown(cfg), item, patch, shown(base)) ?? {}, fieldGesture(`wall:${item.id}`, patch, held));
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
    onRotate: () => rotateOne(),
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
    onManageUsb: onNavigateToDevices,
    onPickStripPoint: pickStripPoint,
    onOpenLedSetup,
  };

  const pickedMarks = useMemo(() => (selectedId === null ? new Set<string>() : grouped ? groupSet : new Set([selectedId])), [selectedId, grouped, groupSet]);

  // The dock shows the room as it is: a preview is the stage's alone.
  const screenShown = docConfig.tvAnchor ? screenKindOf(docConfig) : null;
  const hasHue = hueBridgeConfigured || hueAreaId !== null || visibleHueChannels.some((light) => !brandOf(light)) || hueZones.length > 0;
  const insets = preview ? clearOfDrawer : ROOM_MAP_FIT_INSETS;
  const marksOver: Omit<AboveMarksProps, "children"> = {
    config: scopedConfig,
    corners: outline,
    marks,
    markStrip: (strip) => stripMark(scopedConfig, strip, false),
    stops,
    picked: pickedMarks,
    zone: activeHueZone && !preview ? { id: activeHueZone.id, colour: getZoneColor(activeHueZone, areaZones.indexOf(activeHueZone)) } : null,
    lost: lostLights,
    away: awayStrips,
    grid: showGrid ? { step: gridStepM, stroke: gridStrokeWidth } : null,
  };
  const pickedOver = (scale: number, held: AboveHeld | null, shaping: boolean) =>
    selectedId !== null && !grouped ? (
      <AbovePicked
        config={scopedConfig}
        selectedId={selectedId}
        nameOf={nameOf}
        noteOf={portOf}
        models={furnitureModels}
        hold={hold}
        marks={marks}
        scale={scale}
        held={held}
        shaping={shaping}
        onHold={(objectId, to) => roomDropRef.current?.holdPiece(objectId, to)}
        onFurnitureChange={handleFurnitureChange}
        onTvChange={handleTvChange}
        onMove={(objectId, x, y, scrubbed) => handleUpdatePosition(objectId, x, y, { gesture: `move:${objectId}`, continued: scrubbed })}
        plain={flat}
      />
    ) : null;

  return (
    <div
      ref={rootRef}
      className={cx("lm-room-editor", styles.editor)}
      onKeyDown={handleKeyDown}
      // A button pressed by the pointer gives the keys back to the room: it kept them, and Space pressed it again. One
      // that opens something keeps them, and so does any pressed by a key, which clicks with no count.
      onClick={(event) => {
        const button = event.target instanceof Element ? event.target.closest("button") : null;
        if (event.detail > 0 && button && document.activeElement === button && !button.matches("[role], [aria-expanded], [aria-haspopup], [role=dialog] *")) focusEditor();
      }}
      // Not :focus-visible, which WebKit sets on focus an action hands back; Tab's keyup lands here.
      onKeyUp={(event) => {
        if (event.key === "Tab" && event.target === event.currentTarget) event.currentTarget.dataset.tabbed = "";
      }}
      onBlur={(event) => {
        if (event.target === event.currentTarget) delete event.currentTarget.dataset.tabbed;
      }}
      tabIndex={0}
    >
      <div
        className={styles.stage}
        ref={stageRef}
        data-testid="room-map-stage"
        data-stage={stage}
        data-switched={stageSwitched || undefined}
        data-previewing={preview ? "" : undefined}
        // A piece is selected on the press, which takes the card and its field away.
        onPointerDownCapture={(event) => {
          if (event.target instanceof Element && event.target.closest(`[${FLAT_ROOM_ATTR}]`)) leaveFieldIn(rootRef.current);
        }}
      >
        {!flat ? (
          <RoomView3DHost
            config={scopedConfig}
            lampFamilies={lampFamilies}
            strips={doc.savedStrips}
            label={t(above ? "roomMap:face.aboveLabel" : "roomMap:face.editLabel")}
            selectedId={selectedId}
            group={roomGroup}
            zones={roomZones}
            bottomInset={insets.bottom}
            topInset={insets.top}
            leftInset={insets.left}
            rightInset={insets.right}
            cameraCommand={cameraCommand}
            mood={mood}
            unlit={unlit}
            onPick={handleRoomPick}
            onHover={hover.onHover}
            tools={editTools}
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
            above={above}
            panning={spaceHeld}
            canCarry={canCarry}
            gridStep={showGrid ? gridStepM : 0}
            onFrame={aboveFeed.report}
            onAim={aim}
            ground={ground}
            floorPlans={floorPlans}
            fadedForPlan={pickedPlan !== undefined}
            // Both only grow, so the sum moves when either does.
            morphKey={morphKey + roomSeq}
            previewing={preview !== null}
          />
        ) : (
          <FlatRoom
            config={scopedConfig}
            corners={outline}
            models={furnitureModels}
            hold={hold}
            marks={marks}
            zones={roomZones}
            nameOf={nameOf}
            lost={lostLights}
            label={t("roomMap:face.flatLabel")}
            selectedId={selectedId}
            group={roomGroup}
            shaped={shapedInRoom}
            gridStep={showGrid ? gridStepM : 0}
            insets={insets}
            previewing={preview !== null}
            panning={spaceHeld}
            command={cameraCommand}
            canCarry={canCarry}
            onPick={handleRoomPick}
            onChoose={selectFromList}
            onPickZone={handleRoomZonePick}
            onHover={hover.onHover}
            onMenu={handleRoomMenu}
            onMovePiece={landCarriedPiece}
            onMoveGroup={handleRoomGroupMove}
            onBox={handleMarquee}
            onSpot={reportSpot}
            dropRef={flatDropRef}
          >
            {(frame) => (
              <AboveLayer frame={frame} {...marksOver}>
                {pickedOver}
              </AboveLayer>
            )}
          </FlatRoom>
        )}
        {above && (
          <AboveOverlay
            feed={aboveFeed}
            panning={spaceHeld}
            onMenu={(x, y) => selectedId !== null && handleRoomMenu(selectedId, x, y)}
            under={underHandle}
            onPassed={focusEditor}
            {...marksOver}
          >
            {(scale, held, shaping) => (
              <>
                {pickedPlan && (
                  <AbovePlan
                    plan={pickedPlan}
                    scale={scale}
                    locked={pickedLayer?.locked === true}
                    keepsRatio={pickedLayer?.aspectLocked !== false}
                    book={sketch}
                    onHold={holdPlan}
                    onChange={landPlan}
                  />
                )}
                <AboveNotch shape={roomShape} dimensions={config.dimensions} scale={scale} book={sketch} onChange={handleShapeChange} />
                <AboveSketch book={sketch} scale={scale} zoneColour={zoneToken(hueZones.length)} />
                {pickedOver(scale, held, shaping)}
              </>
            )}
          </AboveOverlay>
        )}
        <CarryHint
          // One line at a time over the dock: what happened outranks the keys.
          hint={notice.line ? null : drawingZone ? "draw" : preview ? null : seenHint(flat && roomZones?.held ? null : roomZones?.held ? "rise" : pieceHint, above || flat)}
          // What is on a wall lies on that and is caught by nothing.
          free={!drawingZone && !preview && !roomZones?.held && pieceHint !== null && snapOn && wallItemOf(docConfig, docSelectedId ?? "") === null}
        />
        {hoveredName && (
          <HoverChip
            chipRef={hover.chipRef}
            name={hoveredName}
            lit={hoveredLight === "lit"}
            word={hoveredAway}
            level={hoveredLight === "lit" ? (glow?.level ?? 0) : hoveredLight === "off" || hoveredAway ? 0 : undefined}
          />
        )}

        <CornerControls
          roomAware={roomAware}
          // From above the room is always in full daylight.
          daylight={room3d && (stage === EDIT_STAGES.ROOM || "full")}
          stage={room3d ? { value: stage, onChange: changeStage, flat: contrast } : undefined}
          view={{
            onZoomIn: () => sendCamera("in"),
            onZoomOut: () => sendCamera("out"),
            onReset: () => sendCamera("reset"),
            carries: true,
            from: stage,
          }}
          history={{ canUndo, canRedo, onUndo: undo, onRedo: redo }}
        />

        <RoomNotice notice={notice} hidden={preview !== null} onLeave={focusEditor}>
          <Reveal open={Boolean(error || imageError || hueZoneRejection || blinkFailure || roomFailure)} className={noticeStyles.alerts}>
            {error || imageError || hueZoneRejection || blinkFailure || roomFailure ? (
              <div className={noticeStyles.alertList}>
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
                {error && <NotSaved onRetry={retrySave} />}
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
          followSpot={preview ? null : followSpot}
          blinkOf={blinkOf}
          onSetOnScreen={setLampOnScreen}
          channels={visibleHueChannels}
          areaChannels={areaChannels}
          liveChannelIds={liveChannelIds}
          stripStatus={stripStatus}
          hueBridgeStatus={hueBridgeStatus}
          nowOf={lightNow}
          savedStrips={doc.savedStrips}
          stripPoint={stripPoint}
          flat={flat}
          names={names}
          lampFamilies={lampFamilies}
          actions={inspectorActions}
          add={{
            screen: screenShown,
            onAddFurniture: handleAddFurniture,
            onAddPieces: handleAddPieces,
            onAddMonitor: handleAddMonitor,
            onAddWallItem: handleAddWallItem,
            onAddHouseLamp: handleAddHouseLamp,
            onAddTv: handleAddTv,
            onAddScreen: handleAddScreen,
            onSelectTv: handleTvSelect,
            onAddStrip: handleAddUsb,
            unplaced,
            onAddLight: placeLight,
            // Nothing would show it: the flat picture has none.
            onAddImage: room3d ? () => void handleAddImage() : undefined,
            onAddZone: (keyboard) => {
              if (!above || keyboard) return handleAddHueZone();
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
                  lightCount: visibleHueChannels.filter((light) => !brandOf(light)).length,
                  channelsStatus,
                  refreshing: isLoadingChannels,
                  onRefresh: refreshChannels,
                  onNavigateToHue,
                }
              : null
          }
          zoneBounds={{ shown: showHueZones, onChange: setShowHueZones }}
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
            gridDrawn: above || flat,
            wallsPulled: room3d,
            // Spread over what is stored, so a value from a newer build survives a pick of the other.
            surfaces: {
              value: config.surfaces,
              walls: outlineCorners(config.dimensions.widthMeters, config.dimensions.depthMeters, resolveRoomFootprint(config)),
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
