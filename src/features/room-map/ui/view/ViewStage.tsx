import { type KeyboardEvent, lazy, Suspense, useCallback, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { stripLedCount, withStripForPort } from "@/features/device/model/usbStripRoster";
import { lightsOf, type Light } from "@/features/lights/model/lights";
import { savedStripsOf } from "@/features/lights/model/stripRows";
import { lightsStore, sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import { useRunningLightingMode } from "@/features/mode/state/lightingControl";
import { RoomView3DHost } from "@/features/room-view/ui/RoomView3DHost";
import { hexCss } from "@/features/room-view/model/roomMood";
import { placementStrip } from "@/features/strips/model/placementStrip";
import type { LightRow } from "@/shared/contracts/lights";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";

import { backlightOf } from "../../model/backlight";
import { deriveHueAreaState } from "../../model/hueAreaState";
import { zonesOnShow } from "../../model/hueChannelScope";
import { driveDecorWithHue } from "../../model/decorLight";
import { listLights } from "../../model/lightList";
import { hueChannelObjectId, parseObjectId, usbStripObjectId } from "../../model/objectId";
import type { RoomAwareStatus } from "../../model/roomAware";
import { stripFaces } from "../../model/stripFaces";
import { buildViewLights, resolveViewSelection } from "../../model/viewLights";
import { useCameraCommand } from "../../state/useCameraCommand";
import { useHoverChip } from "../../state/useHoverChip";
import { useHueIdentify } from "../../state/useHueIdentify";
import type { HueLamps } from "../../state/useHueLampFamilies";
import { useLampOnScreen } from "../../state/useLampOnScreen";
import { useLightNames } from "../../state/useLightNames";
import { useLightPick } from "../../state/useLightPick";
import { useLiveRoom } from "../../state/useLiveRoom";
import { useRoomMood } from "../../state/useRoomMood";
import { useStripBlink } from "../../state/useStripBlink";
import type { RoomMapDocument } from "../../state/useRoomMapDocument";
import { useUsbStripStatus } from "../../state/useUsbStripStatus";
import { CornerControls } from "../CornerControls";
import { LIGHTS_PANEL_INSET_PX, ROOM_MAP_FIT_INSETS } from "../dock/dockGeometry";
import { RoomNotice } from "../RoomNotice";
import { HoverChip } from "./HoverChip";
import { createRoomSight } from "./roomSight";
import { RoomViewDock } from "./RoomViewDock";
import { onScreenPress, useLightControls } from "./useLightControls";
import { useLightPaint } from "./useLightPaint";

// Read as its button is reached: most visits only look at the room.
const loadPanel = () => import("./RoomLightsPanel");
const RoomLightsPanel = lazy(() => loadPanel().then((m) => ({ default: m.RoomLightsPanel })));

const StripBand = lazy(() => import("./StripBand").then((m) => ({ default: m.StripBand })));
const LightBar = lazy(() => import("./LightBar").then((m) => ({ default: m.LightBar })));

/** Kept for the session, and closed again at the next start. */
let listWasOpen = false;

/** Test seam. */
export function __closeLightList(): void {
  listWasOpen = false;
}

const isStrip = ({ kind }: Light) => kind === "usb" || kind === "wled";
const NO_LIGHTS: readonly Light[] = [];
const ownedLights = (rows: readonly LightRow[] | null): readonly Light[] => (rows === null ? NO_LIGHTS : lightsOf(rows));

export interface ViewStageProps {
  doc: RoomMapDocument;
  lamps: HueLamps;
  roomAware: RoomAwareStatus | null;
  hueReachable?: boolean;
  /** Opens the editor with what is selected. */
  onEdit: () => void;
  onNavigateToHue?: () => void;
  onFail: (error: unknown) => void;
}

/** The View face: the room in 3D, its lights in a list beside it, and the selection the editor shares. A
 *  light picked in the room or in the list is the same selection, so Edit opens on it. */
export function ViewStage({
  doc,
  lamps,
  roomAware,
  hueReachable,
  onEdit,
  onNavigateToHue,
  onFail,
}: ViewStageProps) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [cameraCommand, sendCamera] = useCameraCommand();
  const { scopedConfig, selectedId, select, selectHueZone, hue, hueAreaId, hueBridgeConfigured, hueBridgeIp } = doc;
  const { stripStatus, hueNow, nowOf } = useUsbStripStatus(hueReachable);
  const { live, unlit } = useLiveRoom(scopedConfig, stripStatus);
  const identify = useHueIdentify(hueBridgeIp);
  const blink = useStripBlink();
  const mood = useRoomMood();
  const running = useRunningLightingMode();
  const painted = running?.kind === LIGHTING_MODE_KIND.SOLID ? running.solid?.painted : null;
  // Of an effect one of its colours: their mean is a grey that read as off.
  const colour = mood.level > 0 ? hexCss(mood.palette?.[0] ?? mood.lamp) : null;

  const zones = useMemo(
    () => zonesOnShow(scopedConfig.zones, hueAreaId, hueBridgeConfigured),
    [scopedConfig.zones, hueAreaId, hueBridgeConfigured],
  );
  const names = useLightNames(lamps.names);
  const lights = useMemo(
    () =>
      buildViewLights(
        { config: scopedConfig, zones, areaChannels: hue.areaChannels, liveChannelIds: hue.liveChannelIds, families: lamps.families, names },
        t,
      ),
    [scopedConfig, zones, hue.areaChannels, hue.liveChannelIds, lamps.families, names, t],
  );
  const viewSelectedId = resolveViewSelection(scopedConfig, selectedId);
  const owned = useLightRows(ownedLights, sameRows);
  const listed = useMemo(
    () => listLights({ lights, strips: scopedConfig.usbStrips, stripStatus, hueNow, owned, nowOf }, t),
    [lights, scopedConfig.usbStrips, stripStatus, hueNow, owned, nowOf, t],
  );
  const [listOpen, setListOpen] = useState(listWasOpen);
  const { picked, pick, pickAll } = useLightPick({ listed, shownId: viewSelectedId, selectedId, select });
  const only = picked.length === 1 ? picked[0]! : null;
  const paints = useLightPaint(picked);
  // Its colours are chosen beside the room, so the bar and the band are there with the list.
  const along = listOpen ? paints.along : null;
  const banded = (along && only && scopedConfig.usbStrips.find(({ stripId }) => usbStripObjectId(stripId) === only.id)) || null;
  const [sight] = useState(createRoomSight);
  const inRoom = useMemo(() => picked.flatMap(({ id, group }) => (group === "apart" ? [] : [id])), [picked]);
  // Marked together, and nothing here carries them.
  const together = useMemo(() => (inRoom.length > 1 ? new Map(inRoom.map((id) => [id, false])) : null), [inRoom]);
  const setOnScreen = useLampOnScreen({ areaId: hueAreaId, areaChannels: hue.areaChannels, placed: doc.visibleHueChannels, families: lamps.families, names });
  const firstLamp = hue.areaChannels[0]?.channelId;
  const onScreenOfAll = setOnScreen && firstLamp !== undefined ? onScreenPress(hueNow, t, () => setOnScreen(firstLamp)) : null;
  const controlsOf = useLightControls({ identify, blink, canIdentify: hueBridgeConfigured && hueBridgeIp !== null, setOnScreen, channels: doc.visibleHueChannels });
  // A house light is picked in the room alone: the list has what LumaSync drives.
  const house = picked.length === 0 ? (lights.find((light) => light.id === viewSelectedId) ?? null) : null;
  const hasHue = hueBridgeConfigured || !!hueAreaId || scopedConfig.hueChannels.length > 0;

  const focusStage = useCallback(() => rootRef.current?.focus({ preventScroll: true }), []);

  const { hoveredId, onHover: handleHover, chipRef } = useHoverChip(rootRef);
  const backlight = backlightOf(scopedConfig)?.strip.stripId;
  // The screen is the strip behind it; one no strip lights is furniture.
  const lightAt = useCallback(
    (hit: string | null) => {
      const id = hit && parseObjectId(hit)?.kind === "tv" && backlight !== undefined ? usbStripObjectId(backlight) : hit;
      return lights.find((light) => light.id === id) ?? null;
    },
    [lights, backlight],
  );
  const hovered = lightAt(hoveredId);
  const hoveredRow = listed.find(({ id }) => id === hovered?.id);
  const hoveredNow = hoveredRow?.now ?? null;

  const [hintedId, setHintedId] = useState<string | null>(null);
  const listId = useId();
  const listButton = useRef<HTMLButtonElement | null>(null);
  const openedByKeys = useRef(false);
  const showList = useCallback((open: boolean) => {
    listWasOpen = open;
    setListOpen(open);
    setHintedId(null);
  }, []);
  const toggleList = (byKeys: boolean) => {
    openedByKeys.current = byKeys;
    showList(!listOpen);
  };
  // A light is picked over no zone: one left active from Edit would dim every light outside it there.
  const pickOne = useCallback(
    (id: string, additive = false) => {
      if (listed.some((one) => one.id === id)) pick(id, additive);
      // The house's own is picked alone: it has nothing in common with the others.
      else if (additive) return;
      else select(id);
      selectHueZone(null);
    },
    [listed, pick, select, selectHueZone],
  );

  // View looks and picks lights; pieces are moved in Edit, so a click on one keeps the light.
  const handlePick = useCallback(
    (hit: string | null, additive = false) => {
      const kind = hit && parseObjectId(hit)?.kind;
      const light = lightAt(hit);
      if (light) pickOne(light.id, additive);
      // What is on a wall is part of it here: a press on it is a press on nothing.
      else if (!additive && (!kind || kind === "window" || kind === "door" || kind === "picture") && (picked.length > 0 || selectedId !== null)) pickAll([]);
      // OrbitControls takes the press, so the root is focused here for Esc to reach it.
      focusStage();
    },
    [lightAt, pickOne, pickAll, picked, selectedId, focusStage],
  );

  const count = {
    all: listed.length,
    // A strip drawn for no light glows with the rest.
    on: listed.filter(({ word }) => word === null).length,
    hue: listed.filter(({ group }) => group === "hue").length,
    painted: painted ? listed.filter(({ paintKey }) => paintKey !== null && painted[paintKey]).length : 0,
  };
  /** The port of a strip that has no place in the room: what a place there is known by. */
  const port = only?.group === "apart" ? only.now.port : null;
  const place = () => {
    const lights = lightsStore.store.get().snapshot?.lights ?? [];
    const row = lights.find(({ id }) => id === only?.lightId);
    if (port === null || !row) return;
    const saved = savedStripsOf(lights);
    const { roomMap } = withStripForPort(doc.config, port, stripLedCount(row.layout ?? undefined, row.tape ?? undefined), () => `usb-${crypto.randomUUID()}`, owned.filter(isStrip).length === 1, saved);
    doc.apply({ usbStrips: roomMap.usbStrips });
    const placed = roomMap.usbStrips.find((strip) => placementStrip(strip, saved)?.id === row.id);
    if (placed) select(usbStripObjectId(placed.stripId));
    onEdit();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.target !== event.currentTarget || (picked.length === 0 && viewSelectedId === null)) return;
    event.preventDefault();
    // A stretch of a light goes before the light.
    if (along?.chosen) along.onChoose(null);
    else pickAll([]);
  };

  return (
    <div ref={rootRef} className="relative h-full outline-none" tabIndex={-1} onKeyDown={onKeyDown}>
      <RoomView3DHost
        config={scopedConfig}
        lampFamilies={lamps.families}
        strips={doc.savedStrips}
        label={t("roomMap:face.viewLabel")}
        selectedId={viewSelectedId}
        group={together}
        hintedId={hintedId}
        bottomInset={ROOM_MAP_FIT_INSETS.bottom}
        topInset={ROOM_MAP_FIT_INSETS.top}
        leftInset={listOpen ? LIGHTS_PANEL_INSET_PX : 0}
        cameraCommand={cameraCommand}
        mood={mood}
        unlit={unlit}
        live={live}
        onPick={handlePick}
        onHover={handleHover}
        onProject={sight.show}
        facesOf={(objectId) => (banded && objectId === only?.id ? stripFaces(scopedConfig, banded) : null)}
        onFail={onFail}
        morphKey={doc.roomSeq}
      />
      {banded && along && (
        <Suspense fallback={null}>
          <StripBand key={banded.stripId} config={scopedConfig} strips={doc.savedStrips} strip={banded} along={along} all={paints.everybody} sight={sight} />
        </Suspense>
      )}
      {hovered && (
        <HoverChip
          chipRef={chipRef}
          name={hovered.name}
          lit={mood.level > 0 && (hoveredNow === null || hoveredNow.lit)}
          word={mood.level > 0 && hoveredNow?.word ? t(hoveredNow.word) : null}
          level={hovered.kind === "decor" ? undefined : mood.brightness}
        />
      )}
      <RoomNotice notice={doc.notice} onLeave={focusStage} />
      <Suspense fallback={null}>
        {listOpen && (
          <RoomLightsPanel
            id={listId}
            listed={listed}
            picked={picked}
            isAll={picked.length === 0 && house === null}
            colour={colour}
            controlsOf={controlsOf}
            onScreenOfAll={onScreenOfAll}
            paints={paints}
            onPick={pickOne}
            onPickAll={(ids) => {
              pickAll(ids);
              selectHueZone(null);
            }}
            onHint={setHintedId}
            takesFocus={openedByKeys.current}
            onClose={() => {
              showList(false);
              listButton.current?.focus();
            }}
          />
        )}
      </Suspense>
      <RoomViewDock
        hue={
          hasHue
            ? {
                state: deriveHueAreaState(hueBridgeConfigured, hueAreaId),
                zoneCount: zones.length,
                lightCount: count.hue,
                channelsStatus: hue.channelsStatus,
                refreshing: hue.isLoadingChannels,
                onRefresh: hue.refreshChannels,
                onNavigateToHue,
              }
            : null
        }
        selected={only ? { light: only.light, now: only.now, controls: controlsOf(only) } : house && { light: house, controls: null }}
        several={picked.length > 1 ? picked.length : 0}
        count={count}
        level={mood.level > 0 ? mood.brightness : null}
        colour={colour}
        list={{ open: listOpen, id: listId, buttonRef: listButton, onReach: () => void loadPanel(), onToggle: toggleList }}
        channels={doc.visibleHueChannels}
        names={names}
        bar={along && only ? <Suspense fallback={null}><LightBar along={along} all={paints.all} background={paints.backgroundOf(only)?.css ?? null} /></Suspense> : null}
        onBack={() => pickAll([])}
        onEdit={only?.group === "apart" ? undefined : onEdit}
        onPlace={port === null ? undefined : place}
        onDrive={
          house
            ? (channelIndex) => {
                const ref = parseObjectId(house.id);
                const channel = doc.visibleHueChannels.find((ch) => ch.channelIndex === channelIndex);
                const next = ref?.kind === "decor" && channel ? driveDecorWithHue(doc.config, ref.structureId, channel) : null;
                if (!next) return;
                doc.apply(next);
                pickOne(hueChannelObjectId(channelIndex));
              }
            : undefined
        }
        onFocusStage={focusStage}
      />
      <CornerControls
        roomAware={roomAware}
        daylight
        lights
        view={{
          onZoomIn: () => sendCamera("in"),
          onZoomOut: () => sendCamera("out"),
          onReset: () => sendCamera("reset"),
        }}
      />
    </div>
  );
}
