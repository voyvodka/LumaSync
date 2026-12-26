import { useCallback, useMemo, useState } from "react";

import type { HueChannelPlacement, RoomMapConfig } from "@/shared/contracts/roomMap";
import type { SavedStrip } from "@/features/strips/model/placementStrip";

import { lightsOnShow } from "../model/hueChannelScope";
import { inLamps, shownNumber, withSegments } from "../model/hueLamps";
import { hueChannelObjectId, parseObjectId } from "../model/objectId";
import { isAreaRead, type RoomMapHueArea } from "../model/roomHueArea";
import { useRoomMapHueArea } from "./useRoomMapHueArea";
import { type UseRoomMapHueChannelsReturn, useRoomMapHueChannels } from "./useRoomMapHueChannels";
import { type UseRoomMapStateReturn, useRoomMapState } from "./useRoomMapState";
import { type UseRoomsReturn, useRooms } from "./useRooms";
import { type RoomNoticeControls, useRoomNotice } from "./useRoomNotice";
import { useSavedStrips } from "./useSavedStrips";

/** The room map both faces read: one config, history, selection and save queue, and the Hue area
 *  it is bound to. The surface owns it, so moving between View and Edit keeps undo,
 *  the selection and a gesture still waiting to save, and the bridge's channels are seeded
 *  whichever face is open. `config` has one light for each Hue lamp, and `apply` takes changes of
 *  those: the file, the history and the rooms keep a record for each of its zones. */
export interface RoomMapDocument extends UseRoomMapStateReturn, RoomMapHueArea {
  hue: UseRoomMapHueChannelsReturn;
  /** The rooms kept beside the open one, and the ways to change them. */
  rooms: UseRoomsReturn;
  /** The line over the dock, in either face. */
  notice: RoomNoticeControls;
  /** The bound area's channels: the ones the faces draw and select. */
  visibleHueChannels: HueChannelPlacement[];
  /** `config` with only those channels — what the dock, its inspectors and the viewer read. */
  scopedConfig: RoomMapConfig;
  /** The saved strips: a placement draws the one on its port. */
  savedStrips: readonly SavedStrip[];
}

const NO_STRIPS: readonly SavedStrip[] = [];

export function useRoomMapDocument(): RoomMapDocument {
  const state = useRoomMapState();
  const config = useMemo(() => inLamps(state.config), [state.config]);
  const { apply: applyStored } = state;
  const apply = useCallback<UseRoomMapStateReturn["apply"]>(
    (patch, ...options) => {
      if (typeof patch === "function") applyStored((now, base) => withSegments(now, patch(inLamps(now), inLamps(base))), ...options);
      else applyStored(patch.hueChannels ? (now) => withSegments(now, patch) : patch, ...options);
    },
    [applyStored],
  );
  const area = useRoomMapHueArea();
  const [mapWasRead] = useState(state.loading);
  const strips = useSavedStrips();
  const hue = useRoomMapHueChannels({
    roomId: state.roomId,
    takeLights: state.takeLights,
    takeAgain: state.takeAgain,
    hueAreaId: area.hueAreaId,
    hueBridgeConfigured: area.hueBridgeConfigured,
    ready: !state.loading,
  });
  const notice = useRoomNotice(state);
  const rooms = useRooms(state, notice);
  // Undo keeps the line's word: right after a room opened there is nothing else for it to take back.
  const { undo: stepBack } = state;
  const { line, clear } = notice;
  const undo = useCallback(() => {
    if (!line?.undo) return stepBack();
    clear();
    line.undo();
  }, [line, clear, stepBack]);
  const canUndo = state.canUndo || line?.undo !== undefined;

  // The editor's object ids carry an index and no area, so it shows one area at
  // a time; placing several independently is P3 work and needs a wider id.
  const visibleHueChannels = useMemo(
    () => lightsOnShow(config.hueChannels, area.hueAreaId, area.hueBridgeConfigured),
    [config.hueChannels, area.hueAreaId, area.hueBridgeConfigured],
  );
  // What was picked elsewhere, or before the bridge joined them, may name one of a lamp's zones.
  const { selectedId } = state;
  const picked = useMemo(() => {
    const ref = selectedId === null ? null : parseObjectId(selectedId);
    return ref?.kind === "hue" ? hueChannelObjectId(shownNumber(visibleHueChannels, ref.channelIndex)) : selectedId;
  }, [selectedId, visibleHueChannels]);
  // What the dock and its inspectors read: the same one area the canvas
  // draws, or an object list and inspector keyed on `hue-<index>` would show,
  // and select, another area's same-numbered channel.
  const scopedConfig = useMemo<RoomMapConfig>(
    () =>
      visibleHueChannels === config.hueChannels
        ? config
        : { ...config, hueChannels: visibleHueChannels },
    [config, visibleHueChannels],
  );

  // Waited for with the map: read a moment later, each had the room built twice as it opened.
  const loading = state.loading || strips === null || (mapWasRead && !isAreaRead(area));
  return { ...state, ...area, config, apply, selectedId: picked, undo, canUndo, loading, hue, rooms, notice, visibleHueChannels, scopedConfig, savedStrips: strips ?? NO_STRIPS };
}
