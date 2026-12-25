import { useTranslation } from "react-i18next";

import { ROOM_SIDE_MAX_M, ROOM_SIDE_MIN_M } from "../../model/roomResize";
import type { NumberField } from "./card";
import { Cell } from "./CardParts";
import styles from "./DockPalette.module.css";
import type { RoomSettings } from "./RoomPanel";
import { fieldWidth } from "./useFitting";

export type RoomSize = Pick<RoomSettings, "dimensions" | "onDimensionsChange" | "minimumSize" | "previewing">;

/** The room's width and depth, by name as a card's values are: with nothing selected the room is what is
 *  there to change, and its size is the first thing a template gets wrong. */
export function RoomSizeFields({ room }: { room: RoomSize }) {
  const { t } = useTranslation();
  const { dimensions, onDimensionsChange, minimumSize } = room;
  const side = (key: "widthMeters" | "depthMeters", names: Pick<NumberField, "label" | "caption" | "testId">): NumberField => ({
    ...names,
    key,
    kind: "number",
    span: 2,
    rank: 1,
    unit: "m",
    value: dimensions[key],
    min: Math.max(ROOM_SIDE_MIN_M, minimumSize[key]),
    max: ROOM_SIDE_MAX_M,
    step: 0.5,
    disabled: room.previewing,
    onCommit: (next, held) => next !== undefined && onDimensionsChange({ ...dimensions, [key]: next }, held),
  });
  const fields = [
    side("widthMeters", { label: t("roomMap:settings.roomWidth"), caption: t("roomMap:settings.width"), testId: "room-width" }),
    side("depthMeters", { label: t("roomMap:settings.roomDepth"), caption: t("roomMap:settings.depth"), testId: "room-depth" }),
  ];
  return (
    <div className={styles.size}>
      {fields.map((field) => (
        <Cell key={field.key} field={field} width={fieldWidth(field, "narrow")} />
      ))}
    </div>
  );
}
