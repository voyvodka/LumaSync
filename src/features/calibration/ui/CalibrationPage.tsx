import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { LeaveGuard } from "@/features/shell/navigationStore";
import type { LedCalibrationConfig } from "../model/contracts";
import type { CalibrationNotice } from "../model/calibrationNotices";
import { distribute, maxTotal, minTotal } from "../model/ledLayout";
import type { CalibrationValidationCode } from "../model/validation";
import { draftOf, startOf } from "../state/layoutEdit";
import { useCalibrationSession } from "../state/useCalibrationSession";
import { FirstRunCard } from "./FirstRunCard";
import { SetupTopBar } from "./top/SetupTopBar";
import styles from "./CalibrationPage.module.css";
import { SetupDock } from "./dock/SetupDock";
import { SetupStage } from "./SetupStage";
import { usePresence } from "@/shared/lib/usePresence";
import { Callout } from "@/shared/ui/Callout/Callout";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog/ConfirmDialog";
import { Reveal } from "@/shared/ui/Reveal/Reveal";

/**
 * Past the longest entrance on the page (the ripple): what mounts as the page opens finishes its
 * entrance at once, so opening the page is not seven animations answering nothing.
 */
const OPENING_MS = 1000;
/** Past the first-run card's exit. */
const CARD_EXIT_MS = 400;
/** Past the leave question's exit. */
const QUESTION_EXIT_MS = 250;

interface CalibrationPageProps {
  /** The strip being laid out; with none, the strip a layout with no strip named applies to. */
  stripId?: string;
  /** Opened from a strip's page: its name, leading back to it. */
  back?: { label: string; onBack: () => void };
  /** Test lights the strip that is driven: off for a strip laid out while another one is. */
  testable?: boolean;
  initialConfig?: LedCalibrationConfig;
  onNavigateBack: () => void;
  onSaved: (config: LedCalibrationConfig) => void;
  /** Lets the page hold a navigation away while its draft is unsaved. */
  registerLeaveGuard?: (guard: LeaveGuard | null) => void;
}

/** Literal keys, never a template: the orphan ratchet scans source text, so an
 *  interpolated key reads as referenced nowhere. Typing it by the code union
 *  also turns a new validation code into a compile error, not a blank line. */
const VALIDATION_MESSAGE_KEYS = {
  COUNTS_REQUIRED: "calibration:page.validation.COUNTS_REQUIRED",
  SEGMENT_NEGATIVE: "calibration:page.validation.SEGMENT_NEGATIVE",
  TOTAL_MISMATCH: "calibration:page.validation.TOTAL_MISMATCH",
  BOTTOM_MISSING_NEGATIVE: "calibration:page.validation.BOTTOM_MISSING_NEGATIVE",
  BOTTOM_GAP_NEEDS_TWO_LEDS: "calibration:page.validation.BOTTOM_GAP_NEEDS_TWO_LEDS",
  NO_LEDS_CONFIGURED: "calibration:page.validation.NO_LEDS_CONFIGURED",
  // `satisfies`, not an annotation: `t()` needs the literal types, and this
  // still fails to compile if a code is added to the union without a string.
} as const satisfies Record<CalibrationValidationCode, string>;

export function CalibrationPage({
  stripId,
  back,
  testable = true,
  initialConfig,
  onNavigateBack,
  onSaved,
  registerLeaveGuard,
}: CalibrationPageProps) {
  const { t } = useTranslation();
  const session = useCalibrationSession({ stripId, initialConfig, onNavigateBack, onSaved, registerLeaveGuard });
  const {
    config,
    isDirty,
    confirmDiscard,
    firstRun,
    canSave,
    lastSavedAt,
    layoutUi,
    knownTotal,
    chipType,
    isSaving,
    saveError,
    testPattern,
    testLayoutStale,
    draftTestable,
    isTogglingTestPattern,
    displayTarget,
    followsMain,
    missing,
    overlayBlocked,
    validationErrors,
    testPatternError,
    loaded,
  } = session;

  const [opening, setOpening] = useState(true);
  useEffect(() => {
    if (!loaded) return undefined;
    const timer = setTimeout(() => setOpening(false), OPENING_MS);
    return () => clearTimeout(timer);
  }, [loaded]);
  const card = usePresence(firstRun, CARD_EXIT_MS);
  const question = usePresence(confirmDiscard, QUESTION_EXIT_MS);

  const [savedFlash, setSavedFlash] = useState(false);
  useEffect(() => {
    if (lastSavedAt === null) return;
    setSavedFlash(true);
    const timer = setTimeout(() => setSavedFlash(false), 1800);
    return () => clearTimeout(timer);
  }, [lastSavedAt]);

  const start = useMemo(() => startOf(config), [config]);
  const draft = useMemo(() => draftOf(config, layoutUi), [config, layoutUi]);
  const selectedDisplay = displayTarget.displays.find((d) => d.id === displayTarget.selectedDisplayId);
  const shape = missing?.shape ?? selectedDisplay;
  const displayW = shape?.width ?? 16;
  const displayH = shape?.height ?? 9;
  const display = useMemo(() => ({ width: displayW, height: displayH }), [displayW, displayH]);
  // A total being typed: the canvas shows the split it would make, nothing is applied yet.
  const [previewTotal, setPreviewTotal] = useState<number | null>(null);
  const previewDraft = useMemo(
    () => (previewTotal === null ? null : distribute(draft, previewTotal, display)),
    [previewTotal, draft, display],
  );

  // `aria-disabled`, not `disabled`: a button disabled under the keyboard drops
  // focus to the document, and a switch lasts only as long as the overlay takes.
  // A test pattern start or stop holds both too; the session ignores a press then.
  const isSwitching = displayTarget.isSwitching || isTogglingTestPattern;

  const notices = [
    overlayBlocked && <NoticeCallout key="overlay" notice={overlayBlocked} />,
    testPatternError && <NoticeCallout key="test" notice={testPatternError} />,
    saveError && (
      <NoticeCallout
        key="save"
        notice={saveError}
        action={{ label: t("calibration:overlay.retrySave"), onClick: () => void session.handleSave(), pending: isSaving }}
      />
    ),
    ...(validationErrors ?? []).map((error) => (
      <Callout key={`${error.code}:${error.field}`} tone="error" announce={false}>
        {t(VALIDATION_MESSAGE_KEYS[error.code], { field: error.field })}
      </Callout>
    )),
  ].filter(Boolean);

  const testStale = testLayoutStale && !draftTestable;

  // Nothing true can be drawn before the displays are known: an empty list read as "no displays",
  // a 16:9 monitor reshaped to the real one, and Test turned on, all as the page opened.
  if (!loaded) return <div className={styles.page} aria-busy="true" data-testid="led-setup-loading" />;

  return (
    <div className={styles.page} data-opening={opening || undefined}>
      <SetupTopBar
        back={back}
        displays={displayTarget.displays}
        selectedDisplayId={displayTarget.selectedDisplayId}
        followsMain={followsMain}
        missing={missing}
        switching={isSwitching}
        onSelectDisplay={(d) => void session.handleSelectDisplay(d)}
        testTarget={testPattern.isEnabled ? (testPattern.mode === "preview-only" ? "preview" : "strip") : null}
      />

      <Reveal open={notices.length > 0 || testStale} className={styles.notices}>
        {notices.length > 0 || testStale ? (
          <div className={styles.noticeList}>
            {notices.length > 0 && <div role="alert" className={styles.alerts}>{notices}</div>}
            {testStale && (
              <Callout tone="warning" testId="calibration-test-stale">
                {t("calibration:page.testKeepsLastValid")}
              </Callout>
            )}
          </div>
        ) : null}
      </Reveal>

      <SetupStage
        draft={draft}
        start={start}
        display={display}
        empty={firstRun}
        preview={previewDraft}
        onCount={session.handleCountChange}
        onEdgeToggle={session.handleEdgeToggle}
        onStandToggle={session.handleStandToggle}
        onChain={session.handleChainToggle}
        onPickLed={session.handlePickLed}
        onPickCorner={session.handlePickCorner}
        onPickEnd={session.handlePickEnd}
      >
        {card.mounted && (
          <FirstRunCard
            leaving={card.leaving}
            knownTotal={knownTotal}
            floor={minTotal(draft)}
            ceiling={maxTotal(draft, display)}
            onDistribute={session.handleDistribute}
            onSkip={session.handleSkipTotal}
          />
        )}
      </SetupStage>

      {!firstRun && (
        <SetupDock
          draft={draft}
          start={start}
          display={display}
          knownTotal={knownTotal}
          chipType={chipType}
          testing={testPattern.isEnabled}
          testBusy={isSwitching}
          testToggling={isTogglingTestPattern}
          testDisabled={!testable || (displayTarget.displays.length === 0 && missing === null)}
          testHint={testable ? undefined : t("calibration:setup.testOtherStrip")}
          testUpdating={testLayoutStale && draftTestable}
          dirty={isDirty}
          canSave={canSave}
          saving={isSaving}
          savedFlash={savedFlash}
          onDistribute={session.handleDistribute}
          onPreview={setPreviewTotal}
          onSetStart={session.handleSetStart}
          onNudge={session.handleNudge}
          onDirection={session.handleDirectionChange}
          onTest={() => void session.handlePreviewToggle()}
          onRevert={session.handleRevert}
          onSave={() => void session.handleSave()}
        />
      )}

      {/* Escape means "keep editing" — the safe answer for a dialog whose other
          option throws work away. */}
      {question.mounted && (
        <ConfirmDialog
          leaving={question.leaving}
          tone="danger"
          title={t("calibration:overlay.unsavedTitle")}
          body={t("calibration:overlay.unsavedDescription")}
          cancelLabel={t("calibration:overlay.keepEditing")}
          confirmLabel={t("calibration:overlay.discard")}
          onCancel={session.handleKeepEditing}
          onConfirm={session.handleDiscard}
          testId="calibration-discard-dialog"
        />
      )}
    </div>
  );
}

/** An error in the user's words, with the backend's own code under it for a bug report. */
function NoticeCallout({
  notice,
  action,
}: {
  notice: CalibrationNotice;
  action?: { label: string; onClick: () => void; pending?: boolean };
}) {
  const { t } = useTranslation();
  return (
    <Callout tone="error" announce={false} action={action}>
      {t(notice.key)}
      {notice.detail && (
        <span className={styles.noticeDetail}>
          {notice.detail}
        </span>
      )}
    </Callout>
  );
}
