import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { UseRoomMapStateReturn } from "./useRoomMapState";

export interface RoomNoticeLine {
  text: string;
  action?: { label: string; onPress: () => void };
  /** What Undo does while the line is up, its key wherever on the page the focus is. */
  undo?: () => void;
  /** It says that something did not reach the file. */
  failed?: true;
  /** The new room and the one it was made beside, whose names the line says. */
  opened?: { id: string; old: string };
}

/** A change to the list about one room that did not reach the file. */
export interface ListRetry {
  run: () => void;
  deletes?: boolean;
}

export interface RoomNoticeControls {
  line: RoomNoticeLine | null;
  /** In place of the one on show, but behind what can be tried again. */
  show: (next: RoomNoticeLine | null | ((now: RoomNoticeLine | null) => RoomNoticeLine | null)) => void;
  /** What is to be tried again about a room, from what was. */
  retry: (roomId: string, next: (was: ListRetry | undefined) => ListRetry | null | undefined) => void;
  /** The line's press: it goes, and one that waited behind it is on show. */
  press: () => void;
  clear: () => void;
}

const NONE: ReadonlyMap<string, ListRetry> = new Map();

/**
 * The one line over the dock about what just happened. It stays until the user does something else: its
 * press, an edit, an undo or a redo, a pick. Never on a timer, which a slow reader misses, and not for
 * the bridge's lights, which land a moment after a room opens and are nothing the user did. A change to
 * the list that failed goes first and is one line for all of them: a typed name is nowhere else, and the
 * line of a copy that got through after it once took its place.
 */
export function useRoomNotice({ editSeq, selectedId, activeHueZoneId }: Pick<UseRoomMapStateReturn, "editSeq" | "selectedId" | "activeHueZoneId">): RoomNoticeControls {
  const { t } = useTranslation();
  const [shown, show] = useState<RoomNoticeLine | null>(null);
  const [retries, setRetries] = useState(NONE);
  const picked = selectedId ?? activeHueZoneId;
  const seen = useRef({ shown, retries, editSeq, picked });
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = { shown, retries, editSeq, picked };
    if (before.editSeq === editSeq && (before.picked === picked || picked === null)) return;
    // The edit a line is about lands with it, and a newer one shown in this same commit stays.
    if (before.shown === shown) show((now) => (now === shown ? null : now));
    if (before.retries === retries) setRetries((now) => (now === retries ? NONE : now));
  }, [shown, retries, editSeq, picked]);

  const retry = useCallback<RoomNoticeControls["retry"]>((roomId, next) => {
    setRetries((now) => {
      const was = now.get(roomId);
      const is = next(was);
      if (is === was) return now;
      const rest = new Map(now);
      rest.delete(roomId);
      return is ? rest.set(roomId, is) : rest;
    });
  }, []);
  const clear = useCallback(() => {
    show(null);
    setRetries(NONE);
  }, []);

  return useMemo(() => {
    const again = () => {
      for (const { run } of retries.values()) run();
    };
    const line: RoomNoticeLine | null =
      retries.size > 0 ? { text: t("roomMap:rooms.changeFailed"), failed: true, action: { label: t("roomMap:persistRetry"), onPress: again } } : shown;
    const press = () => {
      if (retries.size > 0) setRetries(NONE);
      else show(null);
      line?.action?.onPress();
    };
    return { line, show, retry, press, clear };
  }, [shown, retries, retry, clear, t]);
}
