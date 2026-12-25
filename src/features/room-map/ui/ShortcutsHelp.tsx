import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconInfoAlt } from "@/shared/ui/icons";
import { Popover } from "@/shared/ui/Popover/Popover";
import { ShortcutList, type ShortcutItem } from "@/shared/ui/ShortcutList/ShortcutList";

import { IS_MAC } from "./keyCaps";

// The plan's own gestures, which the 3D stage's camera takes instead.
const PLAN_ONLY = new Set(["pan", "boxSelect"]);
const ROOM_ONLY = new Set(["raise", "raisePoint"]);

/** Wide enough that no line wraps: fifteen then fit the smallest window without a scroll. */
const LIST_WIDTH = 392;

/** The editor's keys, behind one button; in the 3D room, only those that work there. */
export function ShortcutsHelp({ buttonClassName, room = false }: { buttonClassName?: string; room?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const id = useId();

  const mod = IS_MAC ? "⌘" : "Ctrl";
  const shift = IS_MAC ? "⇧" : "Shift";
  const alt = IS_MAC ? "⌥" : "Alt";
  const arrows = t("roomMap:shortcuts.keys.arrows");
  const drag = t("roomMap:shortcuts.keys.drag");
  const shortcuts: ShortcutItem[] = [
    { id: "undo", keys: [mod, "Z"], label: t("roomMap:shortcuts.undo") },
    { id: "redo", keys: [mod, shift, "Z"], label: t("roomMap:shortcuts.redo") },
    { id: "duplicate", keys: [mod, "D"], label: t("roomMap:shortcuts.duplicate") },
    { id: "fit", keys: [mod, "0"], label: room ? t("roomMap:view.resetCamera") : t("roomMap:shortcuts.fitToView") },
    { id: "delete", keys: [t("roomMap:shortcuts.keys.delete")], label: t("roomMap:shortcuts.delete") },
    // One row for both: a sixteenth made the list scroll in the smallest window.
    { id: "rotate", keys: ["R"], label: t("roomMap:shortcuts.rotate", { shift }) },
    { id: "deselect", keys: [t("roomMap:shortcuts.keys.escape")], label: t("roomMap:shortcuts.deselect") },
    { id: "nextPoint", keys: [t("roomMap:shortcuts.keys.enter")], label: t("roomMap:shortcuts.nextPoint") },
    { id: "nudge", keys: [arrows], label: t("roomMap:shortcuts.nudge", { shift }) },
    { id: "raisePoint", keys: [t("roomMap:shortcuts.keys.pageUp"), t("roomMap:shortcuts.keys.pageDown")], label: t("roomMap:shortcuts.raisePoint", { shift }) },
    { id: "panKeyboard", keys: [arrows], label: room ? t("roomMap:shortcuts.turnKeyboard") : t("roomMap:shortcuts.panKeyboard") },
    { id: "pan", keys: [t("roomMap:shortcuts.keys.space"), drag], label: t("roomMap:shortcuts.pan") },
    { id: "zoom", keys: [t("roomMap:shortcuts.scrollWheel")], label: t("roomMap:shortcuts.zoom") },
    { id: "addToSelection", keys: [shift, t("roomMap:shortcuts.keys.click")], label: t("roomMap:shortcuts.addToSelection", { keys: `${shift}${IS_MAC ? "" : "+"}${t("roomMap:shortcuts.keys.enter")}` }) },
    { id: "boxSelect", keys: [t("roomMap:shortcuts.keys.floorDrag")], label: t("roomMap:shortcuts.boxSelect") },
    { id: "freeDrag", keys: [alt, drag], label: t("roomMap:shortcuts.freeDrag") },
    { id: "raise", keys: [shift, drag], label: t("roomMap:shortcuts.raise") },
  ].filter((s) => (room ? !PLAN_ONLY.has(s.id) : !ROOM_ONLY.has(s.id)));

  return (
    <>
      <IconButton
        ref={anchorRef}
        className={buttonClassName}
        label={t("roomMap:shortcuts.title")}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        icon={<IconInfoAlt />}
        onClick={() => setOpen((was) => !was)}
      />
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="below" width={LIST_WIDTH} id={id} label={t("roomMap:shortcuts.title")} role="dialog">
        <ShortcutList items={shortcuts} />
      </Popover>
    </>
  );
}
