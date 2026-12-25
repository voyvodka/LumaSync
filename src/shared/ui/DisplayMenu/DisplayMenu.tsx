import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { DisplayInfo } from "@/shared/contracts/display";
import { PickerList } from "@/shared/ui/PickerList/PickerList";
import { displayName } from "./displayName";
import type { MissingChoice } from "./missingChoice";
import styles from "./DisplayMenu.module.css";

interface DisplayMenuProps {
  displays: DisplayInfo[];
  selectedId: string | null | undefined;
  /** Nothing is chosen: `selectedId` is the main display, and the light moves with that. */
  followsMain: boolean;
  /** The chosen display while it is not there: it stays the title. */
  missing: MissingChoice | null;
  /** A switch or test toggle in flight: the menu still opens, a pick is ignored by the session. */
  busy: boolean;
  /** `box` frames the value, among other settings; `bar` leaves it plain, as a page's title. */
  look?: "bar" | "box";
  /** `null` follows the main display. */
  onSelect: (display: DisplayInfo | null) => void;
}

/** For a display whose shape was never seen. */
const USUAL_SHAPE = { width: 16, height: 9 };

/** The screen's outline at its own shape, so a portrait or ultrawide display reads as one. */
function DisplayGlyph({ display }: { display: { width: number; height: number } }) {
  const ratio = display.height / Math.max(1, display.width);
  const w = ratio > 1 ? 11 : 18;
  const h = Math.max(6, Math.min(16, Math.round(w * ratio)));
  return <span aria-hidden className={styles.glyph} style={{ width: w, height: h }} />;
}

const MAIN_ROW = null;

/** The captured display: its name as a title, and a pick list when there is something to pick. */
export function DisplayMenu({ displays, selectedId, followsMain, missing, busy, look = "bar", onSelect }: DisplayMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  const selected = displays.find((d) => d.id === selectedId) ?? displays[0];

  const title = missing ? (
    <>
      <DisplayGlyph display={missing.shape ?? USUAL_SHAPE} />
      <span className={styles.name}>{missing.name ?? t("calibration:setup.displayUnnamed")}</span>
      <span className={styles.away}>
        {missing.unsure ? t("calibration:setup.displayUnsure") : t("calibration:setup.displayMissing")}
      </span>
    </>
  ) : selected ? (
    <>
      <DisplayGlyph display={selected} />
      <span className={styles.name}>{displayName(selected, displays, t)}</span>
      <span className={styles.size}>
        {selected.width}×{selected.height}
      </span>
    </>
  ) : null;
  if (title === null) return <span className={styles.none}>{t("calibration:overlay.noDisplays")}</span>;

  if (displays.length === 0 || (displays.length < 2 && !missing)) {
    return (
      <span className={styles.title} aria-label={t("calibration:setup.displayLabel")}>
        {title}
      </span>
    );
  }

  const rows = [MAIN_ROW, ...displays];
  const main = displays.find((d) => d.isPrimary) ?? displays[0];
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={t("calibration:setup.displayLabel")}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-busy={busy || undefined}
        onClick={() => setOpen((v) => !v)}
        className={styles.trigger}
        data-look={look}
        data-testid="captured-display"
      >
        {title}
        <svg aria-hidden viewBox="0 0 12 12" className={open ? `${styles.chevron} ${styles.isOpen}` : styles.chevron}>
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <PickerList
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={buttonRef}
        side="below"
        id={listId}
        label={t("calibration:setup.displayLabel")}
        width="fit"
        items={rows}
        itemKey={(d) => d?.id ?? "main"}
        selectedIndex={missing ? -1 : followsMain ? 0 : rows.findIndex((d) => d?.id === selected?.id)}
        renderItem={(d) => d === MAIN_ROW ? (
          <span className={styles.row}>
            <DisplayGlyph display={main ?? USUAL_SHAPE} />
            <span className={styles.name}>{t("calibration:setup.displayFollowMain")}</span>
          </span>
        ) : (
          <span className={styles.row}>
            <DisplayGlyph display={d} />
            <span className={styles.name}>{displayName(d, displays, t)}</span>
            <span className={styles.size}>
              {d.width}×{d.height}
            </span>
          </span>
        )}
        onPick={(i) => {
          const d = rows[i];
          setOpen(false);
          buttonRef.current?.focus();
          if (d !== undefined && !busy) onSelect(d);
        }}
      />
    </>
  );
}
