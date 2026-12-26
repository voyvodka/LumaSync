import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { tapeMetres } from "@/features/strips/model/stripTape";
import { Popover } from "@/shared/ui/Popover/Popover";

import { entryLeds, entryOf, metresText, type TapeEntry } from "../../model/tapeEntry";
import { TapeFields } from "../TapeFields";
import styles from "./LengthControl.module.css";

interface LengthControlProps {
  /** On the whole strip. */
  leds: number;
  ledsPerMeter: number | undefined;
  min: number;
  max: number;
  onLeds: (leds: number, ledsPerMeter?: number) => void;
  onDensity: (ledsPerMeter: number) => void;
}

/** How long the strip is, quiet behind its number of LEDs, and opening on all three of its numbers. */
export function LengthControl({ leds, ledsPerMeter, min, max, onLeds, onDensity }: LengthControlProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const metres = tapeMetres(leds, ledsPerMeter);
  const value = metres === undefined ? t("calibration:setup.lengthNone") : `${ledsPerMeter}/m · ${metresText(metres)} m`;
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${t("calibration:setup.lengthLabel")}: ${value}`}
        onClick={() => setOpen((v) => !v)}
        className={styles.length}
        data-testid="strip-length"
      >
        {metres === undefined ? (
          value
        ) : (
          <>
            <span className={styles.density}>{ledsPerMeter}/m · </span>
            {metresText(metres)} m
          </>
        )}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="above" width={300} role="dialog" label={t("calibration:setup.lengthLabel")}>
        <LengthFields leds={leds} ledsPerMeter={ledsPerMeter} min={min} max={max} onLeds={onLeds} onDensity={onDensity} />
      </Popover>
    </>
  );
}

/** Each number applies as its field is left, a density at once; one the strip cannot have goes back. */
function LengthFields({ leds, ledsPerMeter, min, max, onLeds, onDensity }: LengthControlProps) {
  const [entry, setEntry] = useState(() => entryOf(leds, ledsPerMeter));
  // Followed in place: mounted anew, the chip a field was left for would be gone before the press ended.
  const [seen, setSeen] = useState({ leds, ledsPerMeter });
  if (seen.leds !== leds || seen.ledsPerMeter !== ledsPerMeter) {
    setSeen({ leds, ledsPerMeter });
    setEntry(entryOf(leds, ledsPerMeter));
  }
  const cancelled = useRef(false);
  const typed = entryLeds(entry);
  const taken = (next: TapeEntry) => {
    const count = entryLeds(next);
    return count !== null && count >= min && count <= max ? count : null;
  };
  const apply = (next: TapeEntry) => {
    if (cancelled.current) return;
    const count = taken(next);
    if (count !== null && count !== leds) onLeds(count, next.density === ledsPerMeter ? undefined : next.density);
    else if (next.density !== undefined && next.density !== ledsPerMeter) onDensity(next.density);
    // Metres that still wait for a density stay.
    else if (next.density !== undefined || count === null) setEntry(entryOf(leds, ledsPerMeter));
  };
  return (
    <TapeFields
      entry={entry}
      onChange={setEntry}
      invalid={typed !== null && taken(entry) === null}
      onLeave={() => apply(entry)}
      onDensity={apply}
      onCancel={() => {
        cancelled.current = true;
      }}
    />
  );
}
