import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { LedChipType } from "@/shared/contracts/device";
import type { LedDirection } from "../../model/contracts";
import type { DisplayAspect, LayoutDraft } from "../../model/ledLayout";
import { sumSegmentCounts } from "../../model/contracts";
import { maxTotal, minTotal } from "../../model/ledLayout";
import type { StartPoint, StripShape } from "../../model/startPoint";
import type { Laid } from "../../model/stripLength";
import { MAX_TAPE_LEDS, saidLeds } from "@/features/strips/model/stripTape";
import type { Zigzag } from "@/features/strips/model/stripLaps";
import type { StripTape } from "@/shared/contracts/strips";
import { AsyncToggle } from "./AsyncToggle";
import { CommitCapsule } from "./CommitCapsule";
import { LaidControl } from "./LaidControl";
import { LengthControl } from "./LengthControl";
import { StartControl } from "./StartControl";
import { TotalControl } from "./TotalControl";
import styles from "./SetupDock.module.css";

interface SetupDockProps {
  draft: LayoutDraft;
  /** What the strip itself is, beside the layout. */
  tape: StripTape;
  ledsPerMeter: number | undefined;
  start: StartPoint;
  display: DisplayAspect;
  knownTotal: number | null;
  chipType: LedChipType;
  testing: boolean;
  testBusy: boolean;
  /** The test itself is starting or stopping (not merely the display switching). */
  testToggling: boolean;
  testDisabled: boolean;
  /** The running test is restarting with an edit. */
  testUpdating: boolean;
  dirty: boolean;
  canSave: boolean;
  saving: boolean;
  savedFlash: boolean;
  /** The strip's number of LEDs, and the density it was typed at where that is new. */
  onLeds: (leds: number, ledsPerMeter?: number) => void;
  onDensity: (ledsPerMeter: number) => void;
  /** A valid total being typed, for the canvas to preview; null when there is none. */
  onPreview: (total: number | null) => void;
  laid: Laid;
  zigzag: Zigzag | null;
  onLaid: (laid: Laid) => void;
  onSetStart: (start: StartPoint) => void;
  onNudge: (step: 1 | -1) => void;
  onDirection: (direction: LedDirection) => void;
  onTest: () => void;
  onRevert: () => void;
  onSave: () => void;
}

/**
 * The one floating bar under the stage: how many LEDs, where the strip starts, and the actions.
 * Every part keeps a fixed width, so a label or a number changing never moves the others.
 */
export function SetupDock(props: SetupDockProps) {
  const { t } = useTranslation();
  const { draft, start, testing, tape, ledsPerMeter } = props;
  const leds = saidLeds(sumSegmentCounts(draft.counts), tape);
  const min = minTotal(draft);
  // With some of it set aside the edges need not hold all of the strip.
  const max = tape.leds === undefined && tape.rows === undefined ? maxTotal(draft, props.display) : MAX_TAPE_LEDS;
  const shape: StripShape = useMemo(() => ({ counts: draft.counts, gap: draft.gap }), [draft.counts, draft.gap]);

  return (
    <div className={styles.dock} role="toolbar" aria-label={t("calibration:setup.dockLabel")}>
      <TotalControl
        leds={leds}
        min={min}
        max={max}
        ledsPerMeter={ledsPerMeter}
        knownTotal={props.knownTotal}
        chipType={props.chipType}
        onLeds={props.onLeds}
        onPreview={props.onPreview}
      />
      <LengthControl leds={leds} ledsPerMeter={ledsPerMeter} min={min} max={max} onLeds={props.onLeds} onDensity={props.onDensity} />
      <span className={styles.separator} aria-hidden />
      <LaidControl laid={props.laid} onLaid={props.onLaid} />
      <StartControl
        shape={shape}
        lines={props.zigzag ? (props.zigzag.isAcross ? "across" : "down") : null}
        start={start}
        onSetStart={props.onSetStart}
        onNudge={props.onNudge}
        onDirection={props.onDirection}
      />
      <span className={styles.separator} aria-hidden />
      <AsyncToggle
        on={testing}
        waiting={props.testToggling}
        busy={props.testBusy}
        disabled={props.testDisabled}
        updating={props.testUpdating}
        label={testing ? t("calibration:setup.stop") : t("calibration:setup.test")}
        faces={{
          idle: (
            <>
              <svg viewBox="0 0 24 24" aria-hidden fill="currentColor" className={styles.play}>
                <path d="M8 5l11 7-11 7z" />
              </svg>
              {t("calibration:setup.test")}
            </>
          ),
          on: (
            <>
              <span className={styles.live} aria-hidden />
              {t("calibration:setup.stop")}
            </>
          ),
          updating: (
            <>
              <span className={styles.live} aria-hidden />
              {t("calibration:setup.updating")}
            </>
          ),
          starting: t("calibration:setup.starting"),
          stopping: t("calibration:setup.stopping"),
        }}
        onToggle={props.onTest}
      />
      <CommitCapsule
        dirty={props.dirty}
        ready={props.canSave}
        committing={props.saving}
        flash={props.savedFlash}
        labels={{
          commit: t("calibration:overlay.save"),
          committing: t("calibration:overlay.saving"),
          rest: t("calibration:setup.savedState"),
          done: t("calibration:setup.saved"),
          revert: t("calibration:setup.revert"),
          unsaved: t("calibration:setup.unsaved"),
        }}
        onCommit={props.onSave}
        onRevert={props.onRevert}
      />
    </div>
  );
}
