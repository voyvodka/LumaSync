import { useId, useRef, useState, type ReactNode } from "react";

import { usePresence } from "@/shared/lib/usePresence";
import { useTranslation } from "react-i18next";

import type { DisplayInfo } from "@/shared/contracts/display";
import { IconInfo, IconLedScreen } from "@/shared/ui/icons";
import { Popover } from "@/shared/ui/Popover/Popover";
import { DisplayMenu } from "@/shared/ui/DisplayMenu/DisplayMenu";
import type { MissingChoice } from "@/shared/ui/DisplayMenu/missingChoice";
import type { TestPatternMode } from "../../state/testPatternFlow";
import styles from "./SetupTopBar.module.css";

interface SetupTopBarProps {
  /** Opened from a strip's page: its name, leading back to it. */
  back?: { label: string; onBack: () => void };
  displays: DisplayInfo[];
  selectedDisplayId: string | null | undefined;
  followsMain: boolean;
  missing: MissingChoice | null;
  switching: boolean;
  /** `null` follows the main display. */
  onSelectDisplay: (display: DisplayInfo | null) => void;
  /** Where a running test goes. Null while none runs. */
  testTarget: TestPatternMode | null;
  /** Sets the strip up on that display itself; `null` with none to do it on. */
  onScreen: (() => void) | null;
  /** Why it cannot be, for a strip that lies another way than once round. */
  onScreenWhyNot: string | null;
}

const TEST_TARGET = {
  sending: "calibration:overlay.outputActive",
  "preview-only": "calibration:overlay.previewOnly",
  "strip-off": "calibration:overlay.stripOff",
  "strip-away": "calibration:overlay.stripAway",
} as const satisfies Record<TestPatternMode, string>;

/** The captured display on the left; where a test goes and help on the right. */
export function SetupTopBar({
  back,
  displays,
  selectedDisplayId,
  followsMain,
  missing,
  switching,
  onSelectDisplay,
  testTarget,
  onScreen,
  onScreenWhyNot,
}: SetupTopBarProps) {
  const { t } = useTranslation();
  // Kept while the status fades out, so it leaves saying what it said.
  const lastTargetRef = useRef(testTarget);
  if (testTarget) lastTargetRef.current = testTarget;
  const status = usePresence(testTarget !== null, 300);
  const shownTarget = lastTargetRef.current;
  return (
    <div className={styles.bar}>
      {back ? (
        <>
          <button
            type="button"
            onClick={back.onBack}
            aria-label={t("calibration:setup.back", { name: back.label })}
            className={`${styles.button} ${styles.back}`}
            data-testid="led-setup-back"
          >
            <svg viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14.5 6 8.5 12l6 6" />
            </svg>
            {back.label}
          </button>
          <span className={styles.divider} aria-hidden />
        </>
      ) : null}
      <DisplayMenu
        displays={displays}
        selectedId={selectedDisplayId}
        followsMain={followsMain}
        missing={missing}
        busy={switching}
        onSelect={onSelectDisplay}
      />
      {onScreen && (
        <button type="button" onClick={onScreen} disabled={switching || onScreenWhyNot !== null} title={onScreenWhyNot ?? undefined} className={styles.button} data-testid="led-setup-on-screen">
          <IconLedScreen />
          {t("calibration:screen.open")}
        </button>
      )}
      <span className={styles.spacer} />
      {status.mounted && (
        <span
          className={[styles.status, shownTarget !== "sending" && styles.isPreview, status.leaving && styles.leaving]
            .filter(Boolean)
            .join(" ")}
        >
          {shownTarget && t(TEST_TARGET[shownTarget])}
        </span>
      )}
      <Help label={t("calibration:setup.help")}>
        <ul className={styles.help}>
          {HELP.map(({ key, glyph }) => (
            <li key={key}>
              <svg viewBox="0 0 20 20" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                {glyph}
              </svg>
              {t(key)}
            </li>
          ))}
        </ul>
      </Help>
    </div>
  );
}

/** One line per thing on the page, each led by a small picture of it. */
const HELP = [
  {
    key: "calibration:setup.helpNumbers",
    glyph: (
      <>
        <path d="M3 6h14" strokeDasharray="0.1 3" strokeWidth="2.4" />
        <path d="M7 13h6M10 10v6" />
      </>
    ),
  },
  { key: "calibration:setup.helpFlow", glyph: <path d="M4 5h11v9m-3-3 3 3 3-3" className={styles.amber} /> },
  { key: "calibration:setup.helpTest", glyph: <path d="M7 5.5v9l7-4.5z" /> },
] as const;

/** A short explanation behind a quiet ⓘ — the page itself shows only values and actions. */
function Help({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
        className={`${styles.button} ${styles.icon}`}
      >
        <IconInfo />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={ref} side="below" width={250} id={id} label={label} role="dialog">
        {children}
      </Popover>
    </>
  );
}
