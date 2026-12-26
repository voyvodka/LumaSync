import { memo, type PointerEvent, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ROOM_LAYOUTS_MAX } from "@/shared/contracts/roomLayouts";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { Popover } from "@/shared/ui/Popover/Popover";

import { ROOM_TEMPLATES } from "../../model/roomTemplates";
import { templateFacts } from "../../model/templateFacts";
import { usePaletteKeys } from "../../state/usePaletteKeys";
import { RoomPreview } from "../RoomPreview";
import type { DrawerBox } from "./dockGeometry";
import styles from "./TemplatesPopover.module.css";

// Once the pointer rests: a sweep across the cards on the way to one would build every room it crossed.
export const PREVIEW_INTENT_MS = 160;
/** A hand at rest still moves by this much. */
const REST_PX = 4;
const Preview = memo(RoomPreview);

export interface TemplatesPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  id: string;
  /** Above the dock, or below the rooms' name. */
  side?: "above" | "below";
  /** `drawer`: where the cards lie in the window, which the room on show stays clear of. */
  onPreview: (template: RoomMapConfig | null, drawer?: DrawerBox) => void;
  /** The pointer went on from what it asked for: a room not on show yet is no longer wanted. */
  onMoveOn?: () => void;
  onApply: (template: RoomMapConfig) => void;
  /** A pick would open one more room, and there is no space for it: said, and a press does nothing. */
  full?: boolean;
}

export function TemplatesPopover({ open, onClose, anchorRef, id, side = "above", onPreview, onMoveOn, onApply, full = false }: TemplatesPopoverProps) {
  const { t, i18n } = useTranslation();
  const language = i18n?.language;
  const templates = useMemo(
    () => ROOM_TEMPLATES.map((template) => {
      const built = template.config();
      return { ...template, built, facts: templateFacts(built, t, language) };
    }),
    [t, language],
  );
  const { tileProps } = usePaletteKeys([templates.map((template) => template.id)]);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const intent = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [previewed, setPreviewed] = useState<string | null>(null);
  // Opening is not a change: the focus the drawer lands on shows nothing until it moves.
  const landing = useRef(false);
  // Moves, not enters: a card opening under a still pointer, where Templates… was pressed, was entered.
  const hovered = useRef<{ id: string; x: number; y: number } | null>(null);
  // A pick hands the keys on before the drawer is drawn closed: that blur is no leaving, and must not
  // take the picked room off the stage while it is being written.
  const picked = useRef(false);
  const want = (id: string | null, template: RoomMapConfig | null) => {
    if (intent.current !== null) clearTimeout(intent.current);
    // The pointer leaves the cards as they animate out: a preview from then would outlive the drawer.
    if (!open) return;
    intent.current = setTimeout(() => {
      intent.current = null;
      setPreviewed(id);
      // As laid out, not as drawn: it may still be growing out of its button.
      const drawer = gridRef.current?.closest<HTMLElement>("[role=dialog]");
      if (template && drawer) onPreview(template, { top: drawer.offsetTop, left: drawer.offsetLeft, right: drawer.offsetLeft + drawer.offsetWidth });
      else onPreview(null);
    }, PREVIEW_INTENT_MS);
  };
  const follow = (id: string, template: RoomMapConfig, { clientX: x, clientY: y }: PointerEvent) => {
    if (!open || picked.current) return;
    const at = hovered.current;
    const same = at?.id === id;
    if (same && (intent.current === null || Math.hypot(x - at.x, y - at.y) < REST_PX)) return;
    if (!same) onMoveOn?.();
    hovered.current = { id, x, y };
    want(id, template);
  };
  useEffect(() => {
    hovered.current = null;
    if (open) {
      picked.current = false;
      landing.current = true;
      gridRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
      landing.current = false;
    } else {
      if (intent.current !== null) clearTimeout(intent.current);
      intent.current = null;
      setPreviewed(null);
    }
  }, [open]);
  useEffect(
    () => () => {
      if (intent.current !== null) clearTimeout(intent.current);
    },
    [],
  );

  return (
    <Popover open={open} onClose={onClose} anchorRef={anchorRef} side={side} width={540} id={id} label={t("roomMap:palette.templates")} role="dialog">
      <div
        ref={gridRef}
        className={styles.grid}
        data-testid="templates-cards"
        onPointerLeave={() => {
          hovered.current = null;
          // Closed under the pointer it leaves too, with the room itself on its way back: given up, the template stayed.
          if (open && !picked.current) onMoveOn?.();
          want(null, null);
        }}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          if (!open || picked.current || (next && (gridRef.current?.contains(next) || anchorRef.current?.contains(next)))) return;
          onClose();
          if (!next) anchorRef.current?.focus();
        }}
      >
        {templates.map((template) => {
          const keys = tileProps(template.id);
          return (
            <button
              key={template.id}
              type="button"
              {...keys}
              onFocus={() => {
                keys.onFocus();
                if (!landing.current) want(template.id, template.built);
              }}
              onPointerMove={(event) => follow(template.id, template.built, event)}
              className={styles.card}
              data-previewing={previewed === template.id || undefined}
              aria-describedby={`${id}-${template.id}`}
              title={t(template.descKey)}
              data-testid={`template-${template.id}`}
              aria-disabled={full || undefined}
              onClick={() => {
                if (full) return;
                if (intent.current !== null) clearTimeout(intent.current);
                picked.current = true;
                onApply(template.built);
              }}
            >
              <span className={styles.thumb} aria-hidden="true">
                <Preview config={template.built} />
              </span>
              <span className={styles.name}>{t(template.nameKey)}</span>
              <span className={styles.facts}>{template.facts}</span>
              <span id={`${id}-${template.id}`} hidden>
                {t(template.descKey)}
              </span>
            </button>
          );
        })}
      </div>
      {full && (
        <p className={styles.full} role="status" data-testid="templates-full">
          {t("roomMap:rooms.full", { max: ROOM_LAYOUTS_MAX })}
        </p>
      )}
    </Popover>
  );
}
