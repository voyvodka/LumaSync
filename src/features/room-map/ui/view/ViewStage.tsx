import { type KeyboardEvent, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { LampFamily } from "@/features/room-view/model/lampFamily";
import { RoomView3DHost } from "@/features/room-view/ui/RoomView3DHost";
import { hexCss } from "@/features/room-view/model/roomMood";

import { backlightOf } from "../../model/backlight";
import { deriveHueAreaState } from "../../model/hueAreaState";
import { zonesOnShow } from "../../model/hueChannelScope";
import { driveDecorWithHue } from "../../model/decorLight";
import { hueChannelObjectId, parseObjectId } from "../../model/objectId";
import type { RoomAwareStatus } from "../../model/roomAware";
import { buildViewLights, resolveViewSelection } from "../../model/viewLights";
import { useCameraCommand } from "../../state/useCameraCommand";
import { useHoverChip } from "../../state/useHoverChip";
import { useHueIdentify } from "../../state/useHueIdentify";
import { useLiveRoom } from "../../state/useLiveRoom";
import { useRoomMood } from "../../state/useRoomMood";
import { useStripBlink } from "../../state/useStripBlink";
import type { RoomMapDocument } from "../../state/useRoomMapDocument";
import { useUsbStripStatus } from "../../state/useUsbStripStatus";
import { CornerControls } from "../CornerControls";
import { ROOM_MAP_FIT_INSETS } from "../dock/dockGeometry";
import { RoomNotice } from "../RoomNotice";
import { HoverChip } from "./HoverChip";
import { RoomViewDock } from "./RoomViewDock";

export interface ViewStageProps {
  doc: RoomMapDocument;
  lampFamilies: ReadonlyMap<number, LampFamily>;
  roomAware: RoomAwareStatus | null;
  hueReachable?: boolean;
  /** Opens the editor with what is selected. */
  onEdit: () => void;
  onNavigateToHue?: () => void;
  onFail: (error: unknown) => void;
}

/** The View face: the room in 3D, its lights in the dock, and the selection the editor shares. A
 *  light picked in the room or in the dock is the same selection, so Edit opens on it. */
export function ViewStage({
  doc,
  lampFamilies,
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
  const { stripStatus, hueNow } = useUsbStripStatus(hueReachable);
  const { live, unlit } = useLiveRoom(scopedConfig.usbStrips, stripStatus);
  const identify = useHueIdentify(hueBridgeIp);
  const blink = useStripBlink();
  const mood = useRoomMood();
  const lit = useMemo(() => {
    if (mood.level <= 0) return null;
    const stops = mood.palette?.map(hexCss);
    return stops?.[0]
      ? { colour: stops[0], brightness: mood.brightness, fill: `conic-gradient(${[...stops, stops[0]].join(", ")})` }
      : { colour: hexCss(mood.lamp), brightness: mood.brightness };
  }, [mood]);

  const zones = useMemo(
    () => zonesOnShow(scopedConfig.zones, hueAreaId, hueBridgeConfigured),
    [scopedConfig.zones, hueAreaId, hueBridgeConfigured],
  );
  const lights = useMemo(
    () =>
      buildViewLights(
        { config: scopedConfig, zones, areaChannels: hue.areaChannels, liveChannelIds: hue.liveChannelIds, families: lampFamilies },
        t,
      ),
    [scopedConfig, zones, hue.areaChannels, hue.liveChannelIds, lampFamilies, t],
  );
  const viewSelectedId = resolveViewSelection(scopedConfig, selectedId);
  const selected = lights.find((light) => light.id === viewSelectedId) ?? null;
  const hasHue = hueBridgeConfigured || !!hueAreaId || scopedConfig.hueChannels.length > 0;

  const focusStage = useCallback(() => rootRef.current?.focus({ preventScroll: true }), []);

  const { hoveredId, onHover: handleHover, chipRef } = useHoverChip(rootRef);
  const hovered = hoveredId ? lights.find((light) => light.id === hoveredId) ?? null : null;
  const backlight = backlightOf(scopedConfig)?.strip ?? null;
  const hoveredStrip = hovered?.kind === "tv" ? backlight : hovered?.kind === "usb" ? scopedConfig.usbStrips.find((s) => s.stripId === hovered.stripId) : null;
  const hoveredNow = hovered?.kind === "hue" ? hueNow : hoveredStrip ? stripStatus(hoveredStrip) : null;
  // A light is picked over no zone: one left active from Edit would dim every light outside it there.
  const selectLight = useCallback(
    (id: string) => {
      select(id);
      selectHueZone(null);
    },
    [select, selectHueZone],
  );

  // View looks and picks lights; pieces are moved in Edit, so a click on one keeps the light.
  const handlePick = useCallback(
    (hit: string | null) => {
      const ref = hit ? parseObjectId(hit) : null;
      // What is on a wall is part of it here: a press on it is a press on nothing.
      const objectId = ref?.kind === "window" || ref?.kind === "door" || ref?.kind === "picture" ? null : hit;
      const decor = ref?.kind === "decor" && lights.some((light) => light.id === objectId);
      if (objectId && ref && (ref.kind === "hue" || decor || ref.kind === "tv" || ref.kind === "usb")) selectLight(objectId);
      else if (objectId === null && (viewSelectedId !== null || selectedId !== null)) select(null);
      // OrbitControls takes the press, so the root is focused here for Esc to reach it.
      focusStage();
    },
    [select, selectLight, viewSelectedId, selectedId, focusStage, lights],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.target !== event.currentTarget || viewSelectedId === null) return;
    event.preventDefault();
    select(null);
  };

  return (
    <div ref={rootRef} className="relative h-full outline-none" tabIndex={-1} onKeyDown={onKeyDown}>
      <RoomView3DHost
        config={scopedConfig}
        lampFamilies={lampFamilies}
        strips={doc.savedStrips}
        label={t("roomMap:face.viewLabel")}
        selectedId={viewSelectedId}
        bottomInset={ROOM_MAP_FIT_INSETS.bottom}
        topInset={ROOM_MAP_FIT_INSETS.top}
        cameraCommand={cameraCommand}
        mood={mood}
        unlit={unlit}
        live={live}
        onPick={handlePick}
        onHover={handleHover}
        onFail={onFail}
        morphKey={doc.roomSeq}
      />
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
      <RoomViewDock
        lights={lights}
        hue={
          hasHue
            ? {
                state: deriveHueAreaState(hueBridgeConfigured, hueAreaId),
                zoneCount: zones.length,
                lightCount: lights.filter((light) => light.kind === "hue").length,
                channelsStatus: hue.channelsStatus,
                refreshing: hue.isLoadingChannels,
                onRefresh: hue.refreshChannels,
                onNavigateToHue,
              }
            : null
        }
        selected={selected}
        strips={scopedConfig.usbStrips}
        backlight={backlight}
        stripStatus={stripStatus}
        hueNow={hueNow}
        identify={identify}
        blink={blink}
        level={mood.level > 0 ? mood.brightness : null}
        canIdentify={hueBridgeConfigured && hueBridgeIp !== null}
        lit={lit}
        channels={doc.visibleHueChannels}
        onSelect={selectLight}
        onBack={() => select(null)}
        onEdit={(id) => {
          selectLight(id);
          onEdit();
        }}
        onDrive={(id, channelIndex) => {
          const ref = parseObjectId(id);
          const channel = doc.visibleHueChannels.find((ch) => ch.channelIndex === channelIndex);
          const next = ref?.kind === "decor" && channel ? driveDecorWithHue(doc.config, ref.structureId, channel) : null;
          if (!next) return;
          doc.apply(next);
          selectLight(hueChannelObjectId(channelIndex));
        }}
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
