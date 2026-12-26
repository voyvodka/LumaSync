import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PickerList } from "@/shared/ui/PickerList/PickerList";

import type { Laid } from "../../model/stripLength";
import styles from "./LaidControl.module.css";

const WAYS: readonly Laid[] = ["once", "twice", "rows"];
const LABEL = { once: "calibration:setup.laidOnce", twice: "calibration:setup.laidTwice", rows: "calibration:setup.laidRows" } as const;
const TAPE = {
  once: "M2.5 2.5h15v10h-15z",
  twice: "M2.5 2.5h15v10h-15zM5.5 5.5h9v4h-9z",
  rows: "M3 3h14v3H3v3h14v3H3",
} as const;

/** How the strip lies behind the screen: once round it, twice, or to and fro across it. */
export function LaidControl({ laid, onLaid }: { laid: Laid; onLaid: (laid: Laid) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${t("calibration:setup.laid")}: ${t(LABEL[laid])}`}
        onClick={() => setOpen((v) => !v)}
        className={styles.name}
        data-testid="strip-laid"
      >
        <LaidGlyph laid={laid} />
        <span className={styles.text}>{t(LABEL[laid])}</span>
      </button>
      <PickerList
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        id={listId}
        label={t("calibration:setup.laid")}
        items={WAYS}
        itemKey={(way) => way}
        selectedIndex={WAYS.indexOf(laid)}
        renderItem={(way) => (
          <>
            <LaidGlyph laid={way} />
            {t(LABEL[way])}
          </>
        )}
        onPick={(i) => {
          const way = WAYS[i];
          if (way && way !== laid) onLaid(way);
          setOpen(false);
          anchorRef.current?.focus();
        }}
      />
    </>
  );
}

function LaidGlyph({ laid }: { laid: Laid }) {
  return (
    <svg viewBox="0 0 20 15" aria-hidden className={styles.glyph}>
      {laid === "rows" && <rect x="0.5" y="0.5" width="19" height="14" rx="1.5" className={styles.screen} />}
      <path d={TAPE[laid]} className={styles.tape} />
    </svg>
  );
}
