import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { copyGroup } from "../model/groupCopy";
import { turnGroup } from "../model/groupTurn";
import { parseObjectId } from "../model/objectId";
import { roomObjectAdapter } from "../model/roomObjectKinds";
import { withRiders } from "./useGroupSelection";
import { useHeldTurn } from "./useHeldTurn";
import type { RoomMapDocument } from "./useRoomMapDocument";
import { TURN_DEG } from "./useRoomMapObjects";

/** Whether a copy of it can be made: the one screen, a Hue light, a house lamp and a floor plan have none. */
export function canCopy(objectId: string): boolean {
  const ref = parseObjectId(objectId);
  return ref !== null && roomObjectAdapter(ref).duplicate !== null;
}

/** R and ⌘D, on the group when there is one and on the selected piece when not. A key that can do nothing says so in
 *  the line over the dock. */
export function useGroupKeys({
  docConfig,
  selectedId,
  groupSet,
  grouped,
  hueAreaId,
  apply,
  pickAll,
  notice,
  rotateOne,
  duplicateOne,
}: {
  docConfig: RoomMapConfig;
  selectedId: string | null;
  groupSet: ReadonlySet<string>;
  grouped: boolean;
  hueAreaId: RoomMapDocument["hueAreaId"];
  apply: RoomMapDocument["apply"];
  /** Makes these the group, the last of them the selected one. */
  pickAll: (ids: readonly string[]) => void;
  notice: Pick<RoomMapDocument["notice"], "show">;
  rotateOne: (degrees?: number, held?: boolean, byKey?: boolean) => void;
  duplicateOne: (objectId: string) => void;
}) {
  const { t } = useTranslation();
  const { show } = notice;
  const stepTurn = useHeldTurn();
  const rotate = useCallback(
    (degrees: number = TURN_DEG, held = false, byKey = false) => {
      if (!grouped) {
        rotateOne(degrees, held, byKey);
        return;
      }
      const { from, degrees: all, press, patch } = stepTurn(docConfig, degrees, held);
      const turned = (map: RoomMapConfig, by: number, base: RoomMapConfig) => turnGroup(map, groupSet, withRiders(base, groupSet), hueAreaId, by, base);
      // Held on, it comes out past an angle the room has no place for.
      if (all % 360 !== 0 && turned(from, all, from) === null) {
        show({ text: t("roomMap:notice.noRoomToTurn") });
        return;
      }
      apply(patch(turned), { gesture: `turn:${[...groupSet].sort().join()}:${press}`, continued: held });
    },
    [grouped, groupSet, hueAreaId, docConfig, apply, show, t, rotateOne, stepTurn],
  );
  const copiesGroup = useRef(false);
  const duplicate = useCallback((held = false) => {
    // Asked of the press, not of what is picked now: one copy alone is no group, and held the copies filled the room.
    if (!held) copiesGroup.current = grouped;
    else if (copiesGroup.current) return;
    const picked = grouped ? [...groupSet] : selectedId === null ? [] : [selectedId];
    if (picked.length === 0) return;
    if (!picked.some(canCopy)) {
      show({ text: t("roomMap:notice.noCopy", { count: picked.length }) });
      return;
    }
    if (!grouped) {
      duplicateOne(picked[0]!);
      return;
    }
    const copy = copyGroup(docConfig, picked, hueAreaId);
    if (typeof copy === "string") {
      show({ text: t("roomMap:notice.noRoomForCopies") });
      return;
    }
    apply(copy.patch);
    pickAll(copy.ids);
  }, [grouped, groupSet, selectedId, docConfig, hueAreaId, apply, pickAll, show, t, duplicateOne]);
  return { rotate, duplicate };
}
