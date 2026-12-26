import { useCallback, useMemo, useState } from "react";

import type { ListedLight } from "../model/lightList";

interface Held {
  ids: readonly string[];
  /** What the room had selected with them; another selection since, and they are not picked any more. */
  selected: string | null;
}

/**
 * What of the list is picked. One light of the room is the selection both faces share; several, and one with no place in
 * the room, are kept here beside it.
 */
export function useLightPick({
  listed,
  shownId,
  selectedId,
  select,
}: {
  listed: readonly ListedLight[];
  /** The light the room shows as selected. */
  shownId: string | null;
  /** The selection as it is stored. */
  selectedId: string | null;
  select: (id: string | null) => void;
}) {
  const [held, setHeld] = useState<Held | null>(null);
  const picked = useMemo(() => {
    const ids = held && held.selected === selectedId ? held.ids : shownId === null ? [] : [shownId];
    return ids.flatMap((id) => listed.find((one) => one.id === id) ?? []);
  }, [held, selectedId, shownId, listed]);

  const pickAll = useCallback(
    (ids: readonly string[]) => {
      const inRoom = ids.filter((id) => listed.some((one) => one.id === id && one.group !== "apart"));
      const last = inRoom[inRoom.length - 1] ?? null;
      setHeld(ids.length > 1 || (ids.length === 1 && last === null) ? { ids, selected: last } : null);
      select(last);
    },
    [listed, select],
  );
  /** `additive`: one more of them, or one less. */
  const pick = useCallback(
    (id: string, additive = false) => {
      const now = picked.map((one) => one.id);
      pickAll(!additive ? [id] : now.includes(id) ? now.filter((one) => one !== id) : [...now, id]);
    },
    [picked, pickAll],
  );
  return { picked, pick, pickAll };
}
