import { useCallback, useEffect, useState } from "react";
import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import type { HueAreaRead } from "../model/hueLightNumbers";
import type { RoomMapPatch } from "./roomMapReducer";
import { type ApplyOptions, createRoomMap, type RoomChange, type RoomChangeResult, type RoomListEdit } from "./roomWriter";

export type { ApplyOptions, RoomChange, RoomChangeResult, RoomListEdit };

export interface UseRoomMapStateReturn {
  /** The open room's id. */
  roomId: string;
  /** Bumped each time another room opens in this one's place. */
  roomSeq: number;
  /** Bumped when the bridge has numbered its lights anew. */
  lightsSeq: number;
  /** The rooms as stored, `null` while the file keeps only the one map. */
  layouts: StoredRoomLayouts | null;
  changeRoom: (change: RoomChange) => Promise<RoomChangeResult>;
  /** A change to the list that opens no room; false when it did not reach the file. */
  editLayouts: (edit: RoomListEdit) => Promise<boolean>;
  /** Another room is being opened. A change to the list alone holds nothing up: both go through the queue. */
  roomBusy: boolean;
  config: RoomMapConfig;
  selectedId: string | null;
  activeHueZoneId: string | null;
  /** A user edit: one undo entry (or joins the open gesture) and one save. */
  apply: (patch: RoomMapPatch, options?: ApplyOptions) => void;
  /** Puts what the bridge says of an area's lights into every room, on file in one write and then on
   *  screen, outside undo history. False when it did not reach the file; the screen is then left as it was. */
  takeLights: (read: HueAreaRead) => Promise<boolean>;
  /** What follows from what the lights are, outside undo history. */
  settle: (edit: (room: RoomMapConfig) => RoomMapConfig) => void;
  /** Bumped when a save lands after the file refused lights: whoever read them hands them over again. */
  takeAgain: number;
  replace: (full: RoomMapConfig) => void;
  undo: () => void;
  redo: () => void;
  select: (objectId: string | null) => void;
  selectHueZone: (hueZoneId: string | null) => void;
  /** Neither an object nor a zone: back to the palette. */
  clearSelection: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Bumped by an edit, an undo or a redo; not by what the bridge or another page writes. */
  editSeq: number;
  loading: boolean;
  error: string | null;
  /** The stored map could not be read: nothing may be written over it until a reload reads it. */
  loadFailed: boolean;
  reload: () => void;
  /** Writes the map as it is now again, after a save failed. */
  retrySave: () => void;
}

/** The map on screen while the caller is mounted; `roomWriter` holds it and saves it. */
export function useRoomMapState(): UseRoomMapStateReturn {
  const [writer] = useState(createRoomMap);
  // Not `useSyncExternalStore`, which renders ahead of the state set beside it: the line about a change of
  // rooms has to land in the render that opens the room.
  const [view, setView] = useState(writer.view);
  useEffect(() => writer.open(setView), [writer]);

  const { map } = view;
  const { roomId } = map;
  // Of the room they were made in: one that outlives it, an image still being copied, edits that room.
  const apply = useCallback((patch: RoomMapPatch, options?: ApplyOptions) => writer.apply(roomId, patch, options), [writer, roomId]);
  const select = useCallback((objectId: string | null) => writer.select(roomId, objectId), [writer, roomId]);

  return {
    roomId,
    roomSeq: map.roomSeq,
    lightsSeq: map.lightsSeq,
    layouts: view.layouts,
    changeRoom: writer.changeRoom,
    editLayouts: writer.editLayouts,
    roomBusy: view.changing,
    config: map.config,
    selectedId: map.selection.objectId,
    activeHueZoneId: map.selection.hueZoneId,
    apply,
    takeLights: writer.takeLights,
    settle: writer.settle,
    takeAgain: view.takeAgain,
    replace: writer.replace,
    undo: writer.undo,
    redo: writer.redo,
    select,
    selectHueZone: writer.selectHueZone,
    clearSelection: writer.clearSelection,
    canUndo: map.past.length > 0,
    canRedo: map.future.length > 0,
    editSeq: map.editSeq,
    loading: view.loading,
    error: view.error,
    loadFailed: view.loadFailed,
    reload: writer.reload,
    retrySave: writer.retrySave,
  };
}
