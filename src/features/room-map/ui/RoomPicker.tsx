import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ROOM_LAYOUTS_MAX, ROOM_NAME_MAX } from "@/shared/contracts/roomLayouts";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconCheck, IconChevronDown, IconPencil, IconPlus, IconTrash } from "@/shared/ui/icons";
import { Popover } from "@/shared/ui/Popover/Popover";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { useLeavingItems } from "@/shared/ui/Reveal/useLeavingItems";
import { RowNote } from "@/shared/ui/SettingRow/SettingRow";
import { SpinSwap } from "@/shared/ui/SpinSwap/SpinSwap";

import styles from "./RoomPicker.module.css";

const ARMED_MS = 3000;

export interface RoomPickerEntry {
  id: string;
  /** As shown: the typed name, or the one the room has without. */
  name: string;
  /** What the user typed; an unnamed room's field opens empty. */
  typed?: string;
}

export interface RoomPickerProps {
  rooms: readonly RoomPickerEntry[];
  activeId: string;
  /** A switch or a write in flight: the list still opens, a press waits. */
  busy: boolean;
  /** The last change of rooms did not reach the file. */
  failed: boolean;
  /** What just happened, read out once. */
  announce: string;
  onSwitch: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onCopy: () => void;
  /** Opens the templates over the trigger, to lay a new room out from one. */
  onFromTemplate: () => void;
  /** The list came up or went away: what holds the button keeps it until then. */
  onOpenChange?: (open: boolean) => void;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
}

export function RoomPicker({ rooms, activeId, busy, failed, announce, onSwitch, onRename, onDelete, onCopy, onFromTemplate, onOpenChange, triggerRef }: RoomPickerProps) {
  const { t } = useTranslation();
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };
  const ownRef = useRef<HTMLButtonElement | null>(null);
  const anchorRef = triggerRef ?? ownRef;
  const listRef = useRef<HTMLDivElement | null>(null);
  const popoverId = useId();
  const active = rooms.find((room) => room.id === activeId) ?? rooms[0];
  const full = rooms.length >= ROOM_LAYOUTS_MAX;

  useEffect(() => {
    if (open) focusCurrent(listRef.current);
  }, [open]);
  // A deleted room's row takes the button pressed with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list getting shorter is the trigger.
  useEffect(() => {
    const at = document.activeElement;
    if (open && (!at || at === document.body || at.closest("[inert]"))) focusCurrent(listRef.current);
  }, [rooms.length]);

  const close = () => {
    setOpen(false);
    anchorRef.current?.focus();
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={styles.trigger}
        aria-label={t("roomMap:rooms.trigger", { name: active?.name ?? "" })}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-busy={busy || undefined}
        title={active?.name}
        onClick={() => setOpen(!open)}
        data-testid="room-picker"
      >
        <span className={styles.value}>{active?.name}</span>
        <span className={styles.chevron} data-open={open || undefined} aria-hidden>
          <IconChevronDown />
        </span>
      </button>
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="below" width={280} id={popoverId} label={t("roomMap:rooms.label")} role="dialog">
        <div ref={listRef} className={styles.panel} data-testid="room-picker-list">
          <RoomList
            rooms={rooms}
            activeId={activeId}
            busy={busy}
            onSwitch={(id) => {
              if (busy) return;
              if (id !== activeId) onSwitch(id);
              close();
            }}
            onRename={onRename}
            onDelete={onDelete}
          />
          <div className={styles.footer}>
            <button
              type="button"
              className={styles.add}
              disabled={full || busy}
              onClick={() => {
                onCopy();
                close();
              }}
              data-testid="room-copy"
            >
              <IconPlus />
              {t("roomMap:rooms.copy")}
            </button>
            <button
              type="button"
              className={styles.add}
              disabled={full || busy}
              onClick={() => {
                setOpen(false);
                onFromTemplate();
              }}
              data-testid="room-from-template"
            >
              <IconPlus />
              {t("roomMap:rooms.fromTemplate")}
            </button>
          </div>
          <Reveal open={full}>
            <RowNote tone="status" testId="room-picker-full">
              {t("roomMap:rooms.full", { max: ROOM_LAYOUTS_MAX })}
            </RowNote>
          </Reveal>
          <Reveal open={failed}>
            <RowNote tone="error" testId="room-picker-failed">
              {t("roomMap:rooms.changeFailed")}
            </RowNote>
          </Reveal>
        </div>
      </Popover>
    </>
  );
}

function focusCurrent(list: HTMLElement | null) {
  list?.querySelector<HTMLElement>("[aria-current='true']")?.focus({ preventScroll: true });
}

/** Its own component so the rows it opens with are in place: one only grows in while the list is up. */
function RoomList({
  rooms,
  activeId,
  busy,
  onSwitch,
  onRename,
  onDelete,
}: Pick<RoomPickerProps, "rooms" | "activeId" | "busy" | "onSwitch" | "onRename" | "onDelete">) {
  // A deleted room closes where it stood instead of the rows under it jumping onto the pointer.
  const rows = useLeavingItems(rooms, (room) => room.id);
  return (
    <ul className={styles.list}>
      {rows.map(({ key, item: room, leaving, arrived }) => (
        <li key={key}>
          <Reveal open={!leaving} appear={arrived}>
            <RoomRow
              room={room}
              active={room.id === activeId}
              last={rooms.length <= 1}
              busy={busy}
              onSwitch={() => onSwitch(room.id)}
              onRename={(name) => onRename(room.id, name)}
              onDelete={() => onDelete(room.id)}
            />
          </Reveal>
        </li>
      ))}
    </ul>
  );
}

function RoomRow({
  room,
  active,
  last,
  busy,
  onSwitch,
  onRename,
  onDelete,
}: {
  room: RoomPickerEntry;
  active: boolean;
  last: boolean;
  busy: boolean;
  onSwitch: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [armed, setArmed] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pencilRef = useRef<HTMLButtonElement | null>(null);
  const cancelled = useRef(false);
  const hintId = useId();

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARMED_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const finish = (keep: boolean) => {
    const byKey = document.activeElement === inputRef.current;
    setEditing(false);
    if (byKey) requestAnimationFrame(() => pencilRef.current?.focus());
    if (keep && draft.trim() !== (room.typed ?? "")) onRename(draft);
  };

  return (
    <div className={styles.row} data-active={active || undefined} data-testid={`room-row-${room.id}`}>
      <span className={styles.mark} aria-hidden>
        {active ? <IconCheck /> : null}
      </span>
      {editing ? (
        <input
          ref={inputRef}
          className={styles.input}
          value={draft}
          placeholder={room.name}
          maxLength={ROOM_NAME_MAX * 2}
          aria-label={t("roomMap:rooms.rename", { name: room.name })}
          aria-describedby={hintId}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              finish(true);
            } else if (event.key === "Escape") {
              // The popover closes on Escape too: this one only puts the name back.
              event.preventDefault();
              event.stopPropagation();
              cancelled.current = true;
              finish(false);
            }
          }}
          onBlur={() => {
            if (!cancelled.current) finish(true);
          }}
          data-testid={`room-name-input-${room.id}`}
        />
      ) : (
        <button
          type="button"
          className={styles.name}
          aria-current={active || undefined}
          aria-disabled={busy || undefined}
          title={room.name}
          onClick={onSwitch}
          data-testid={`room-switch-${room.id}`}
        >
          {room.name}
          {active ? <span className="sr-only">{` · ${t("roomMap:rooms.current")}`}</span> : null}
        </button>
      )}
      <span id={hintId} className="sr-only">
        {t("roomMap:rooms.renameHint")}
      </span>
      <span className={styles.actions} data-armed={armed || undefined}>
        {editing ? null : (
          <IconButton
            ref={pencilRef}
            className={styles.action}
            label={t("roomMap:rooms.rename", { name: room.name })}
            icon={<IconPencil />}
            onClick={() => {
              cancelled.current = false;
              setDraft(room.typed ?? "");
              setEditing(true);
            }}
            data-testid={`room-rename-${room.id}`}
          />
        )}
        <IconButton
          className={styles.action}
          label={
            last
              ? t("roomMap:rooms.removeLast")
              : armed
                ? t("roomMap:rooms.removeConfirm", { name: room.name })
                : t("roomMap:rooms.remove", { name: room.name })
          }
          aria-disabled={last || busy || undefined}
          icon={
            <SpinSwap
              value={armed ? "armed" : "rest"}
              turn={(value) => (value === "armed" ? "cw" : "ccw")}
              render={(value) => (value === "armed" ? <IconCheck /> : <IconTrash />)}
            />
          }
          data-danger={armed || undefined}
          onClick={() => {
            if (last || busy) return;
            if (armed) onDelete();
            else setArmed(true);
          }}
          onBlur={() => setArmed(false)}
          onMouseLeave={() => setArmed(false)}
          data-testid={`room-remove-${room.id}`}
        />
      </span>
      <span className="sr-only" aria-live="polite">
        {armed ? t("roomMap:rooms.removeConfirm", { name: room.name }) : ""}
      </span>
    </div>
  );
}
