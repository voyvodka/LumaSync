import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { UseRoomMapStateReturn } from "./useRoomMapState";

export interface RoomNoticeLine {
  text: string;
  action?: { label: string; onPress: () => void };
  /** What Undo does while the line is up, when the map's own history does not reach that far back. */
  undo?: () => void;
}

export interface RoomNoticeControls {
  line: RoomNoticeLine | null;
  /** In place of the one on show, if any. */
  show: (line: RoomNoticeLine) => void;
  clear: () => void;
}

/**
 * The one line over the dock about what just happened. It stays until the user does something else: its
 * press, an edit, an undo or a redo, a pick. Never on a timer, which a slow reader misses, and not for
 * the bridge's lights, which land a moment after a room opens and are nothing the user did.
 */
export function useRoomNotice({ editSeq, selectedId, activeHueZoneId }: Pick<UseRoomMapStateReturn, "editSeq" | "selectedId" | "activeHueZoneId">): RoomNoticeControls {
  const [line, setLine] = useState<RoomNoticeLine | null>(null);
  const picked = selectedId ?? activeHueZoneId;
  const seen = useRef<{ line: RoomNoticeLine; editSeq: number; picked: string | null } | null>(null);
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = line && { line, editSeq, picked };
    // The edit the line is about lands with it.
    if (line === null || before?.line !== line) return;
    if (before.editSeq === editSeq && (before.picked === picked || picked === null)) return;
    // A newer line shown in this same commit stays.
    setLine((now) => (now === line ? null : now));
  }, [line, editSeq, picked]);

  const clear = useCallback(() => setLine(null), []);
  return useMemo(() => ({ line, show: setLine, clear }), [line, clear]);
}
