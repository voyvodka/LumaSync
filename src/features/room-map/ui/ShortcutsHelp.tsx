import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconInfo } from "@/shared/ui/icons";
import { Popover } from "@/shared/ui/Popover/Popover";
import { ShortcutList, type ShortcutItem } from "@/shared/ui/ShortcutList/ShortcutList";

import { EDIT_STAGES, type EditStage } from "../model/editStage";
import { IS_MAC } from "./keyCaps";

/** The keys that are not each view's: looked down on, a drag of the floor is a box and nothing turns or rises; from its
 *  corner a drag there turns the room. T has nowhere to go from a flat picture that is all there is. */
const NOT_FROM: Record<EditStage, ReadonlySet<string>> = {
  room: new Set(["pan", "boxSelect"]),
  above: new Set(["raise", "turn"]),
  flat: new Set(["raise", "turn", "above"]),
};

/** Wide enough that no line wraps: fifteen then fit the smallest window without a scroll. */
const LIST_WIDTH = 428;

/** The room only looked at: its camera by the pointer, and Esc. */
export const LOOKING = "looking";

/** The keys and drags, behind one button: those that work as the room is shown now. */
export function ShortcutsHelp({ buttonClassName, from = EDIT_STAGES.ROOM }: { buttonClassName?: string; from?: EditStage | typeof LOOKING }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const id = useId();

  const mod = IS_MAC ? "⌘" : t("common:keys.ctrl");
  const shift = IS_MAC ? "⇧" : t("common:keys.shift");
  const alt = IS_MAC ? "⌥" : "Alt";
  const arrows = t("roomMap:shortcuts.keys.arrows");
  const drag = t("roomMap:shortcuts.keys.drag");
  const zoom: ShortcutItem = { id: "zoom", keys: [t("roomMap:shortcuts.scrollWheel")], label: t(from === EDIT_STAGES.ROOM || from === LOOKING ? "roomMap:shortcuts.zoomOrCloser" : "roomMap:shortcuts.zoom") };
  const looking: ShortcutItem[] = [
    { id: "turn", keys: [drag], label: t("roomMap:shortcuts.turn") },
    zoom,
    { id: "letGo", keys: [t("roomMap:shortcuts.keys.escape")], label: t("roomMap:shortcuts.letGo") },
  ];
  const editing: ShortcutItem[] = [
    // One row for both, as for `rotate`: a sixteenth made the list scroll in the smallest window.
    { id: "undo", keys: [mod, "Z"], label: t("roomMap:shortcuts.undo", { shift }) },
    { id: "duplicate", keys: [mod, "D"], label: t("roomMap:shortcuts.duplicate") },
    { id: "fit", keys: [mod, "0"], label: t("roomMap:view.resetCamera") },
    { id: "above", keys: ["T"], label: t("roomMap:shortcuts.above") },
    { id: "delete", keys: [t("roomMap:shortcuts.keys.delete")], label: t("roomMap:shortcuts.delete") },
    { id: "rotate", keys: ["R"], label: t("roomMap:shortcuts.rotate", { shift }) },
    { id: "deselect", keys: [t("roomMap:shortcuts.keys.escape")], label: t("roomMap:shortcuts.deselect") },
    { id: "nextPoint", keys: [t("roomMap:shortcuts.keys.enter")], label: t("roomMap:shortcuts.nextPoint") },
    { id: "nudge", keys: [arrows], label: t("roomMap:shortcuts.nudge", { shift }) },
    { id: "raisePoint", keys: [t("roomMap:shortcuts.keys.pageUp"), t("roomMap:shortcuts.keys.pageDown")], label: t("roomMap:shortcuts.raisePoint", { shift }) },
    { id: "turn", keys: [t("roomMap:shortcuts.keys.dragOrArrows")], label: t("roomMap:shortcuts.turn") },
    { id: "pan", keys: [t("roomMap:shortcuts.keys.space"), drag], label: t("roomMap:shortcuts.pan") },
    zoom,
    { id: "addToSelection", keys: [shift, t("roomMap:shortcuts.keys.click")], label: t("roomMap:shortcuts.addToSelection", { keys: `${shift}${IS_MAC ? "" : "+"}${t("roomMap:shortcuts.keys.enter")}` }) },
    { id: "boxSelect", keys: [t("roomMap:shortcuts.keys.floorDrag")], label: t("roomMap:shortcuts.boxSelect") },
    { id: "freeDrag", keys: [alt, drag], label: t("roomMap:shortcuts.freeDrag") },
    { id: "raise", keys: [shift, drag], label: t("roomMap:shortcuts.raise") },
  ];
  const shortcuts = from === LOOKING ? looking : editing.filter((s) => !NOT_FROM[from].has(s.id));

  return (
    <>
      <IconButton
        ref={anchorRef}
        className={buttonClassName}
        label={t("roomMap:shortcuts.title")}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        icon={<IconInfo />}
        onClick={() => setOpen((was) => !was)}
      />
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="below" width={LIST_WIDTH} id={id} label={t("roomMap:shortcuts.title")} role="dialog">
        <ShortcutList items={shortcuts} />
      </Popover>
    </>
  );
}
