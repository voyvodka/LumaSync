import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { IconLedScreen } from "@/shared/ui/icons";
import { entryLeds, entryOf, type TapeEntry } from "../model/tapeEntry";
import styles from "./FirstRunCard.module.css";
import { TapeFields } from "./TapeFields";

/** First visit: the one question LED Setup cannot answer itself, over the dimmed screen. LEDs or metres, one is enough. */
export function FirstRunCard({
  leaving = false,
  knownTotal,
  knownDensity,
  floor,
  ceiling,
  onPlace,
  onSkip,
  onScreen,
}: {
  /** Answered: it plays its exit, and takes no more input. */
  leaving?: boolean;
  /** What a WLED device counts. */
  knownTotal: number | null;
  /** LEDs per metre, where the strip or its place in the room has them. */
  knownDensity: number | undefined;
  floor: number;
  ceiling: number;
  onPlace: (leds: number, ledsPerMeter: number | undefined) => void;
  onSkip: () => void;
  /** Without counting: set up on the screen itself. `null` with no screen to do it on. */
  onScreen: (() => void) | null;
}) {
  const { t } = useTranslation();
  const ledsId = useId();
  const [entry, setEntry] = useState(() => entryOf(knownTotal, knownDensity));
  const [touched, setTouched] = useState(false);
  // The page opens on what it knows. What changes after (a panel bound since the last visit) still
  // fills the card, unless the user has typed.
  useEffect(() => {
    if (!touched) setEntry(entryOf(knownTotal, knownDensity));
  }, [knownTotal, knownDensity, touched]);
  const leds = entryLeds(entry);
  const valid = leds !== null && leds >= floor && leds <= ceiling;
  const note = () => {
    if (leds !== null && !valid) return leds > ceiling ? t("calibration:setup.atMost", { max: ceiling }) : t("calibration:setup.atLeast", { min: floor });
    if (leds === null && entry.metres !== "" && entry.density === undefined) return t("calibration:setup.needsDensity");
    return knownTotal !== null ? t("calibration:page.totalStep.fromWled", { count: knownTotal }) : "";
  };

  return (
    <form
      className={leaving ? `${styles.card} ${styles.leaving}` : styles.card}
      inert={leaving}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onPlace(leds, entry.density);
      }}
    >
      <label htmlFor={ledsId} className={styles.question}>
        {t("calibration:page.totalStep.question")}
      </label>
      <TapeFields
        large
        ledsId={ledsId}
        entry={entry}
        invalid={leds !== null && !valid}
        onChange={(next: TapeEntry) => {
          setTouched(true);
          setEntry(next);
        }}
      />
      <p className={styles.note} role="status">
        {note()}
      </p>
      <div className={styles.row}>
        <button type="button" onClick={onSkip} className={styles.skip}>
          {t("calibration:setup.skipTotal")}
        </button>
        <button type="submit" disabled={!valid} className={styles.primary}>
          {t("calibration:setup.distribute")}
        </button>
      </div>
      {onScreen && (
        <button type="button" onClick={onScreen} className={styles.onScreen} data-testid="led-setup-on-screen-first">
          <IconLedScreen />
          {t("calibration:screen.open")}
        </button>
      )}
    </form>
  );
}
