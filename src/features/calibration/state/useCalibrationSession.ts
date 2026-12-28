import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { changeLight } from "@/features/lights/state/lightCommands";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { withStripLayout } from "@/features/strips/model/stripWrites";
import { MAX_TAPE_LEDS, readTape, saidLeds } from "@/features/strips/model/stripTape";
import { useEndedTestRun } from "@/features/mode/state/lightingControl";
import { focusCurrentWindow } from "@/features/shell/windowApi";
import type { LeaveGuard } from "@/features/shell/navigationStore";
import type {
  LedCalibrationConfig,
  LedDirection,
  LedSegmentKey,
} from "../model/contracts";
import {
  aspectOf,
  distribute,
  draftFromCounts,
  setCount,
  setStand,
  toggleEdge,
  toggleLink,
  MAX_COUNT,
  type CountKey,
  type DisplayAspect,
  type LinkedPair,
} from "../model/ledLayout";
import {
  nudge,
  pickCorner,
  pickEnd,
  pickLed,
  setDirection,
  type Corner,
  type LedRef,
  type StartPoint,
} from "../model/startPoint";
import { sumSegmentCounts } from "../model/contracts";
import { type Laid, laidOf, type StripDraft, withLaid, withSpareApart, withSpareBack, withStripLeds, type ScreenSize } from "../model/stripLength";
import {
  CALIBRATION_NOTICE_KEYS,
  noticeDetail,
  overlayBlockedNotice,
  testPatternRefusalNotice,
  type CalibrationNotice,
} from "../model/calibrationNotices";
import { buildLedSequence } from "../model/indexMapping";
import { resetToManual } from "../model/templates";
import {
  validateCalibrationConfig,
  type CalibrationValidationError,
} from "../model/validation";
import {
  autofillEditorConfig,
  calibrationLayoutKey,
  createCalibrationEditorState,
  isSameCalibrationLayout,
  keepEditing,
  loadEditorConfig,
  rebaseOnSaved,
  saveEditorCalibration,
  tapeLightKey,
  updateEditorTape,
  discardEditorChanges,
  type CalibrationEditorState,
} from "./calibrationEditorState";
import {
  commitLayout,
  draftOf,
  layoutPatch,
  layoutUiFrom,
  startOf,
  type LayoutUi,
  type StartRule,
} from "./layoutEdit";
import {
  chooseCaptureDisplay,
  closeDisplayOverlay,
  openDisplayOverlay,
  updateDisplayOverlayPreview,
} from "../calibrationApi";
import { listenDisplaysChanged } from "../displayEventsApi";
import {
  createDefaultTestPatternFlow,
  isTestPatternFailure,
  type TestPatternSnapshot,
} from "./testPatternFlow";
import { useFoundOnScreen } from "@/features/light-area/state/useFoundOnScreen";
import { setOnScreen } from "@/features/light-area/state/onScreenStore";
import { createDisplayTargetState, type DisplayTargetSnapshot, type DisplayTargetState } from "./displayTargetState";
import { editedStripFacts, noteDisplays, peekLedSetupSource, readLedSetupSource, roomScreen, type LedSetupSource } from "./ledSetupSource";
import { missingChoice, type MissingChoice } from "@/shared/ui/DisplayMenu/missingChoice";
import {
  CAPTURE_DISPLAY_STATE,
  CHOOSE_CAPTURE_DISPLAY_STATUS,
  DISPLAY_OVERLAY_STATUS,
  type CaptureDisplayStatus,
  type DisplayId,
  type DisplayInfo,
  type DisplaySnapshot,
  type OverlayPreviewPayload,
} from "@/shared/contracts/display";
import { LED_CHIP_TYPE, type LedChipType } from "@/shared/contracts/device";
import { UPDATE_LIGHT_STATUS } from "@/shared/contracts/lights";
import { parseCommandError } from "@/shared/contracts/status";
import type { StripTape } from "@/shared/contracts/strips";

/** Quiet time after the last edit before a running test picks the layout up.
 * Each restart rebuilds the output worker, so a run of clicks is one restart. */
const TEST_PATTERN_RETUNE_DELAY_MS = 400;

/** Fewer is a layout nobody has counted, as one LED for each edge. */
const LEAST_COUNTED = 10;

function reclaimFocus() {
  void focusCurrentWindow();
  setTimeout(() => void focusCurrentWindow(), 150);
}

function buildOverlayPreviewPayload(
  config: LedCalibrationConfig,
  sequence: ReturnType<typeof buildLedSequence>,
): OverlayPreviewPayload {
  return {
    counts: { ...config.counts },
    bottomMissing: config.bottomMissing,
    cornerOwnership: config.cornerOwnership,
    visualPreset: config.visualPreset,
    frameMs: 120,
    sequence: sequence.map((item) => ({
      segment: item.segment,
      localIndex: item.localIndex,
    })),
  };
}

/** A total shared over the edges the layout lights (all four when it lights none), as an autofill patch. */
function distributedPatch(config: LedCalibrationConfig, ui: LayoutUi, total: number, display: DisplayAspect) {
  const draft = distribute(draftOf(config, ui), total, display);
  return layoutPatch(config, ui, draft, { kind: "hold" });
}

/** The LED count a bound WLED panel reported, which is the strip's total. */
function reportedStripTotal(ledCount: number | null | undefined): number | null {
  if (typeof ledCount !== "number" || !Number.isFinite(ledCount) || ledCount <= 0) return null;
  return Math.min(Math.floor(ledCount), MAX_COUNT);
}

/** The display the light comes from. */
function selectCaptured(
  target: DisplayTargetState,
  { displays, capture }: Pick<LedSetupSource, "displays" | "capture">,
): DisplayTargetSnapshot {
  const next = target.setDisplays(displays);
  return capture.displayId === null ? next : target.selectDisplay(capture.displayId);
}

/**
 * A bound WLED panel knows its own length, so an empty layout starts from that total split over
 * the selected display. An autofill, not an edit: a first visit that touched nothing must not ask
 * "discard changes?" on Cancel. Without a reported total nothing is guessed — pixels say nothing
 * about how long the strip is.
 */
function withReportedTotal(
  state: CalibrationEditorState,
  reported: number | null,
  display: DisplayAspect | undefined,
): CalibrationEditorState {
  if (reported === null || state.current.totalLeds !== 0) return state;
  const { patch } = distributedPatch(state.current, layoutUiFrom(state.current), reported, aspectOf(display));
  return autofillEditorConfig(state, patch);
}

function selectedOf(snapshot: DisplayTargetSnapshot): DisplayInfo | undefined {
  return snapshot.displays.find((candidate) => candidate.id === snapshot.selectedDisplayId);
}

/** A layout the backend would accept for a test: valid, and more than one LED. */
function isTestableLayout(config: LedCalibrationConfig): boolean {
  return validateCalibrationConfig(config).ok && config.totalLeds > 1;
}

export interface CalibrationSessionOptions {
  /** The strip being laid out; with none, no strip is saved yet and the first layout saves one. */
  stripId?: string;
  initialConfig?: LedCalibrationConfig;
  /** What is saved of the strip itself, beside its layout. */
  initialTape?: StripTape | null;
  onNavigateBack: () => void;
  onSaved: (config: LedCalibrationConfig, tape: StripTape) => void;
  /** Registers the guard that asks before the page is navigated away from. */
  registerLeaveGuard?: (guard: LeaveGuard | null) => void;
}

/** LED Setup's editing session: the editor draft, the display target and its
 * overlay, the test pattern, and the save/close flow. `CalibrationPage` renders it. */
export function useCalibrationSession({
  stripId,
  initialConfig,
  initialTape,
  onNavigateBack,
  onSaved,
  registerLeaveGuard,
}: CalibrationSessionOptions) {
  // The last read this session, when there is one, so the page opens on it rather than filling in.
  const [cached] = useState(peekLedSetupSource);
  const cachedFacts = cached ? editedStripFacts(cached, stripId) : null;
  const displayTargetRef = useRef(
    createDisplayTargetState({ openDisplayOverlay, closeDisplayOverlay }),
  );
  const [displayTarget, setDisplayTarget] = useState<DisplayTargetSnapshot>(() =>
    cached ? selectCaptured(displayTargetRef.current, cached) : displayTargetRef.current.getSnapshot(),
  );
  const [capture, setCapture] = useState<CaptureDisplayStatus | null>(cached?.capture ?? null);
  const missing = useMemo(() => missingChoice(capture), [capture]);
  // Read by handlers that outlive a render.
  const missingRef = useRef<MissingChoice | null>(missing);
  missingRef.current = missing;
  /** How many displays were picked on this visit. */
  const picksRef = useRef(0);
  /** Picks Rust has not answered yet. */
  const pendingPicksRef = useRef(0);
  /** False until the displays and saved values are known; the page draws nothing true before. */
  const [loaded, setLoaded] = useState(cached !== null);
  const [editorState, setEditorState] = useState<CalibrationEditorState>(() => {
    const opened = createCalibrationEditorState(initialConfig ?? resetToManual(), readTape(initialTape));
    return cached
      ? withReportedTotal(
          opened,
          reportedStripTotal(cachedFacts?.reportedLeds),
          missing?.shape ?? selectedOf(displayTarget),
        )
      : opened;
  });
  const hasSavedLayout = initialConfig !== undefined && sumSegmentCounts(initialConfig.counts) > 0;
  // With no saved layout the page asks for the strip's total first; the
  // per-edge rows refine the split it makes.
  const [firstRun, setFirstRun] = useState(() => !hasSavedLayout);
  // A layout never saved can be saved as it stands (a WLED fill is not an edit).
  const [savedOnce, setSavedOnce] = useState(hasSavedLayout);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [layoutUi, setLayoutUi] = useState<LayoutUi>(() => layoutUiFrom(editorState.current));
  const [knownTotal, setKnownTotal] = useState<number | null>(() =>
    cachedFacts ? reportedStripTotal(cachedFacts.reportedLeds) : null,
  );
  const [placedDensity, setPlacedDensity] = useState(cachedFacts?.placedDensity);
  const [screen, setScreen] = useState<ScreenSize | null>(() => (cached ? roomScreen(cached) : null));
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<CalibrationNotice | null>(null);
  const [chipType, setChipType] = useState<LedChipType>(() =>
    cachedFacts?.chipType === LED_CHIP_TYPE.SK6812_RGBW ? LED_CHIP_TYPE.SK6812_RGBW : LED_CHIP_TYPE.WS2812B_GRB,
  );

  const flowRef = useRef(createDefaultTestPatternFlow(initialConfig, stripId, editorState.tape));
  const [testPattern, setTestPattern] = useState<TestPatternSnapshot>(flowRef.current.getSnapshot());
  const [validationErrors, setValidationErrors] = useState<CalibrationValidationError[] | null>(null);
  const [testPatternError, setTestPatternError] = useState<CalibrationNotice | null>(null);

  // Read on every visit: a display plugged in since the last one is a real change. Honour any
  // persisted selection so the capture source survives app restarts.
  useEffect(() => {
    let cancelled = false;
    readLedSetupSource()
      .then((source) => {
        if (cancelled) return;
        const facts = editedStripFacts(source, stripId);
        if (facts.chipType === LED_CHIP_TYPE.SK6812_RGBW) setChipType(LED_CHIP_TYPE.SK6812_RGBW);
        // A display picked since the read began stays picked.
        const selected =
          picksRef.current > 0
            ? displayTargetRef.current.setDisplays(source.displays)
            : selectCaptured(displayTargetRef.current, source);
        setDisplayTarget(selected);
        if (picksRef.current === 0) setCapture(source.capture);
        const reported = reportedStripTotal(facts.reportedLeds);
        setKnownTotal(reported);
        setPlacedDensity(facts.placedDensity);
        setScreen(roomScreen(source));
        const shape =
          (picksRef.current === 0 ? missingChoice(source.capture)?.shape : missingRef.current?.shape) ??
          selectedOf(selected);
        setEditorState((prev) => withReportedTotal(prev, reported, shape));
        setLoaded(true);
      })
      .catch((error) => {
        if (cancelled) return;
        const reason = parseCommandError(error).message;
        console.warn(`[LumaSync] Display list unavailable: ${reason}`);
        setDisplayTarget(displayTargetRef.current.setDisplays([]));
        setLoaded(true);
      });
    return () => { cancelled = true; };
  }, [stripId]);

  // Links and "Özel" are derived from counts whenever the baseline moves under
  // the page (autofill, discard, a reload) — never on an ordinary edit, which
  // leaves the baseline alone. Keyed by content: the object is rebuilt per edit.
  // A save moves the baseline to what is on screen already, so it keeps them.
  // Set during render, not in an effect, so the page never paints stale links.
  const baselineKey = calibrationLayoutKey(editorState.baseline);
  const [uiBaselineKey, setUiBaselineKey] = useState(baselineKey);
  const [keepUiFor, setKeepUiFor] = useState<string | null>(null);
  if (uiBaselineKey !== baselineKey) {
    setUiBaselineKey(baselineKey);
    if (keepUiFor !== baselineKey) setLayoutUi(layoutUiFrom(editorState.baseline));
  }

  // Sync editor config to test pattern flow
  useEffect(() => {
    flowRef.current.setConfig(editorState.current, editorState.tape);
  }, [editorState.current, editorState.tape]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      void flowRef.current.dispose().then(() => {
        void displayTargetRef.current.closeActiveDisplay();
      });
    };
  }, []);

  // Read by the leave guard, which runs outside render. Cleared by hand on the
  // page's own exits (save, discard) so the navigation they trigger is not held.
  const dirtyRef = useRef(editorState.isDirty);
  useEffect(() => {
    dirtyRef.current = editorState.isDirty;
  }, [editorState.isDirty]);
  const pendingLeaveRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!registerLeaveGuard) return;
    registerLeaveGuard((proceed) => {
      if (!dirtyRef.current) return false;
      pendingLeaveRef.current = proceed;
      setEditorState((prev) => ({ ...prev, confirmDiscard: true }));
      return true;
    });
    return () => registerLeaveGuard(null);
  }, [registerLeaveGuard]);

  const sequence = useMemo(() => buildLedSequence(editorState.current), [editorState.current]);
  const overlayPreviewPayload = useMemo(
    () => buildOverlayPreviewPayload(editorState.current, sequence),
    [editorState.current, sequence],
  );

  // Push overlay preview updates
  useEffect(() => {
    if (!testPattern.isEnabled || !displayTarget.activeDisplayId || displayTarget.blocked) return;
    void updateDisplayOverlayPreview(overlayPreviewPayload).then((result) => {
      if (!result.ok) {
        const reason = result.reason ?? result.message;
        console.warn(`[LumaSync] Overlay preview sync skipped (${result.code}): ${reason}`);
      }
    });
  }, [testPattern.isEnabled, displayTarget.activeDisplayId, displayTarget.blocked, overlayPreviewPayload]);

  // The store raises `isSwitching` before its first await and lowers it before
  // the switch settles, so the snapshot a switch resolves to never carries it.
  // Publishing the in-flight one is the only way the page sees a switch running.
  const beginDisplaySwitch = useCallback(
    (displayId: DisplayId | undefined, preview: OverlayPreviewPayload) => {
      const settled = displayTargetRef.current.switchActiveDisplay(displayId, preview);
      setDisplayTarget(displayTargetRef.current.getSnapshot());
      return settled;
    },
    [],
  );

  const runPreviewToggle = useCallback(async (shouldEnable: boolean) => {
    try {
      // The strip can be tried without its display; the overlay has nowhere to be.
      if (shouldEnable && missing === null) {
        if (displayTarget.blocked) {
          setTestPatternError({
            key: CALIBRATION_NOTICE_KEYS.testPatternBlocked,
            detail: noticeDetail(displayTarget.blockedCode, displayTarget.blockedReason),
          });
          return;
        }
        const switched = await beginDisplaySwitch(undefined, overlayPreviewPayload);
        setDisplayTarget(switched);
        reclaimFocus();
        if (switched.blocked) {
          setTestPatternError({
            key: CALIBRATION_NOTICE_KEYS.testPatternBlocked,
            detail: noticeDetail(switched.blockedCode, switched.blockedReason),
          });
          return;
        }
      }
      const next = await flowRef.current.toggle(shouldEnable);
      setTestPattern(next);

      // A refused start leaves nothing running, so the overlay must come back
      // down with it — otherwise the editor shows a stage dressed for a test
      // that never began.
      if (shouldEnable && isTestPatternFailure(next.lastStatus)) {
        setTestPatternError(testPatternRefusalNotice(next.lastStatus));
        const closed = await displayTargetRef.current.closeActiveDisplay();
        setDisplayTarget(closed);
        return;
      }

      setTestPatternError(null);
      if (!shouldEnable) {
        const closed = await displayTargetRef.current.closeActiveDisplay();
        setDisplayTarget(closed);
      } else {
        setDisplayTarget(displayTargetRef.current.clearBlockedState());
      }
    } catch (error) {
      const reason = parseCommandError(error).message;
      setTestPatternError({
        key: CALIBRATION_NOTICE_KEYS.testPatternToggleFailed,
        detail: noticeDetail(null, reason),
      });
      // Best-effort rollback: testPatternError above already tells the user what
      // failed, so a failing rollback must not overwrite it with a second message.
      // Logged at debug level so the swallow is still visible in the log sink.
      try {
        const s = await flowRef.current.toggle(false);
        setTestPattern(s);
      } catch (rollbackError) {
        console.debug(`[LumaSync] Test pattern rollback failed: ${parseCommandError(rollbackError).message}`);
      }
      try {
        const c = await displayTargetRef.current.closeActiveDisplay();
        setDisplayTarget(c);
      } catch (rollbackError) {
        console.debug(`[LumaSync] Overlay close after failure did not complete: ${parseCommandError(rollbackError).message}`);
      }
    }
  }, [displayTarget, missing, overlayPreviewPayload, beginDisplaySwitch]);

  // Raised for the whole run of a press — the switch, the start or stop (seconds
  // on Hue), and the overlay close after it. The ref is the guard; the state
  // only lets the page show the buttons as waiting.
  const previewToggleRunningRef = useRef(false);
  const [isTogglingTestPattern, setIsTogglingTestPattern] = useState(false);
  // A layout restart in flight. Kept apart from the toggle so a restart does
  // not flash the monitor picker busy.
  const retuneRunningRef = useRef<Promise<void> | null>(null);

  const handlePreviewToggle = useCallback(async () => {
    // Read from the store, not the render: a second press can land before React
    // has re-rendered with the in-flight snapshot.
    if (previewToggleRunningRef.current || displayTargetRef.current.getSnapshot().isSwitching) return;
    // What the press asked for, fixed now: a restart in flight that fails stops
    // the test itself, and reading the intent after it would start a new one.
    const shouldEnable = !flowRef.current.getSnapshot().isEnabled;
    previewToggleRunningRef.current = true;
    // Also clears a restart still waiting out its debounce (the effect below).
    setIsTogglingTestPattern(true);
    try {
      // A stop pressed mid-restart waits for that start to land, then stops it.
      await retuneRunningRef.current;
      if (flowRef.current.getSnapshot().isEnabled === shouldEnable) return;
      await runPreviewToggle(shouldEnable);
    } finally {
      previewToggleRunningRef.current = false;
      setIsTogglingTestPattern(false);
    }
  }, [runPreviewToggle]);

  // The chase gets its layout once, at start. Without this an edit made while
  // it runs changes the canvas and the overlay but never the strip, which is
  // the one thing the test is for.
  const testLayoutStale =
    testPattern.isEnabled
    && testPattern.layout !== null
    && (!isSameCalibrationLayout(testPattern.layout, editorState.current) || tapeLightKey(testPattern.tape) !== tapeLightKey(editorState.tape));
  const draftTestable = isTestableLayout(editorState.current);
  // Changes with every edit and every restart, so each one re-arms the
  // debounce — including an edit that lands while a restart is in flight.
  const retuneKey =
    testLayoutStale && draftTestable && testPattern.layout
      ? [calibrationLayoutKey(testPattern.layout), tapeLightKey(testPattern.tape), calibrationLayoutKey(editorState.current), tapeLightKey(editorState.tape)].join("→")
      : null;

  useEffect(() => {
    if (retuneKey === null || isTogglingTestPattern) return;
    const timer = setTimeout(() => {
      if (previewToggleRunningRef.current || retuneRunningRef.current !== null) return;
      retuneRunningRef.current = (async () => {
        try {
          const next = await flowRef.current.retune();
          setTestPattern(next);
          if (!next.isEnabled) {
            if (isTestPatternFailure(next.lastStatus)) setTestPatternError(testPatternRefusalNotice(next.lastStatus));
            setDisplayTarget(await displayTargetRef.current.closeActiveDisplay());
          }
        } catch (error) {
          console.error("[LumaSync] LED Setup test restart with the edited layout failed:", error);
          setTestPatternError({
            key: CALIBRATION_NOTICE_KEYS.testPatternToggleFailed,
            detail: noticeDetail(null, parseCommandError(error).message),
          });
        } finally {
          retuneRunningRef.current = null;
        }
      })();
    }, TEST_PATTERN_RETUNE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [retuneKey, isTogglingTestPattern]);

  // Rust ended the test this page started: a lock, an unplug, a mode chosen elsewhere. The page goes
  // back to Test as if Stop had been pressed, and sends no stop.
  const endedTestRun = useEndedTestRun();
  useEffect(() => {
    if (testPattern.runId === null || endedTestRun < testPattern.runId) return;
    // A press in flight answers first; its end runs this again.
    if (isTogglingTestPattern) return;
    let cancelled = false;
    void (async () => {
      await retuneRunningRef.current;
      if (cancelled || previewToggleRunningRef.current) return;
      if (!flowRef.current.noteEnded(endedTestRun)) return;
      setTestPattern(flowRef.current.getSnapshot());
      // Held as a press is: a start over an overlay still closing would lose it.
      previewToggleRunningRef.current = true;
      setIsTogglingTestPattern(true);
      try {
        setDisplayTarget(await displayTargetRef.current.closeActiveDisplay());
      } catch (error) {
        console.error("[LumaSync] LED Setup could not close the overlay of a test that ended:", error);
      } finally {
        previewToggleRunningRef.current = false;
        setIsTogglingTestPattern(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [endedTestRun, testPattern.runId, isTogglingTestPattern]);

  /** An untouched automatic split and the overlay of a running test follow the display. */
  const followDisplay = useCallback(async (display: DisplayInfo) => {
    if (!hasSavedLayout) {
      setEditorState((prev) => {
        if (prev.isDirty || prev.current.totalLeds === 0) return prev;
        const { patch } = distributedPatch(prev.current, layoutUi, prev.current.totalLeds, aspectOf(display));
        return autofillEditorConfig(prev, patch);
      });
    }

    if (!flowRef.current.getSnapshot().isEnabled) return;
    try {
      const switched = await beginDisplaySwitch(display.id, overlayPreviewPayload);
      setDisplayTarget(switched);
      reclaimFocus();
      if (switched.blocked) {
        setTestPatternError({
          key: CALIBRATION_NOTICE_KEYS.displaySwitchBlocked,
          detail: noticeDetail(switched.blockedCode, switched.blockedReason),
        });
      } else {
        setTestPatternError(null);
      }
    } catch (error) {
      setTestPatternError({
        key: CALIBRATION_NOTICE_KEYS.displaySwitchFailed,
        detail: noticeDetail(null, parseCommandError(error).message),
      });
    }
  }, [hasSavedLayout, layoutUi, overlayPreviewPayload, beginDisplaySwitch]);

  const closeOverlay = useCallback(async () => {
    try {
      setDisplayTarget(await displayTargetRef.current.closeActiveDisplay());
    } catch (error) {
      console.error("[LumaSync] LED Setup could not close the overlay of a display that is gone:", error);
    }
  }, []);

  /** `null` follows the main display, whichever that is. */
  const handleSelectDisplay = useCallback(async (picked: DisplayInfo | null) => {
    // A pick mid-switch would be saved as the capture source while the overlay
    // lands on the display the switch was already heading for. Mid-toggle the
    // same: a start opens the overlay on the display selected when it began.
    if (previewToggleRunningRef.current || displayTargetRef.current.getSnapshot().isSwitching) return;
    const { displays, selectedDisplayId } = displayTargetRef.current.getSnapshot();
    const display = picked ?? displays.find((candidate) => candidate.isPrimary) ?? displays[0];
    if (display === undefined) return;
    // The captured display again: saved all the same, which is how a capture that died starts over.
    const again = display.id === selectedDisplayId && missingRef.current === null;
    const selected = displayTargetRef.current.selectDisplay(display.id);
    setDisplayTarget(selected);
    setCapture({
      state: picked === null ? CAPTURE_DISPLAY_STATE.MAIN : CAPTURE_DISPLAY_STATE.CHOSEN,
      displayId: display.id,
      name: picked?.label ?? null,
      width: picked?.width ?? null,
      height: picked?.height ?? null,
    });
    // The choice is what moves a running capture (lighting-transaction.md, "Settings refresh").
    picksRef.current += 1;
    const pick = picksRef.current;
    // Nothing was saved: back to the display the light still comes from, unless picked over since.
    const putBack = (captured: Pick<LedSetupSource, "displays" | "capture">) => {
      if (picksRef.current !== pick) return;
      const kept = selectCaptured(displayTargetRef.current, captured);
      setDisplayTarget(kept);
      setCapture(captured.capture);
      if (missingChoice(captured.capture) !== null) {
        void closeOverlay();
        return;
      }
      const back = selectedOf(kept);
      if (back && back.id !== display.id) void followDisplay(back);
    };
    pendingPicksRef.current += 1;
    void chooseCaptureDisplay(picked?.id ?? null)
      .finally(() => {
        pendingPicksRef.current -= 1;
      })
      .then(({ status, snapshot }) => {
        const shown = noteDisplays(snapshot);
        // Unplugged since the list was read.
        if (status.code === CHOOSE_CAPTURE_DISPLAY_STATUS.NOT_FOUND) putBack(shown);
      })
      .catch((error) => {
        console.error("[LumaSync] LED Setup could not save the capture display:", error);
        const captured = peekLedSetupSource();
        if (captured) putBack(captured);
      });
    if (!again) await followDisplay(display);
  }, [followDisplay, closeOverlay]);

  // A display that came, went or changed while the page is open. The page shows the one the light
  // comes from now, and what follows the display follows this too.
  const handleDisplaysChanged = useEffectEvent((snapshot: DisplaySnapshot) => {
    const target = displayTargetRef.current;
    const before = selectedOf(target.getSnapshot());
    const shown = noteDisplays(snapshot);
    // A pick on its way to Rust stays picked: this was announced before it was heard.
    const keepsPick = pendingPicksRef.current > 0 || shown.capture.displayId === before?.id;
    const next = keepsPick ? target.setDisplays(shown.displays) : selectCaptured(target, shown);
    setDisplayTarget(next.blockedCode === DISPLAY_OVERLAY_STATUS.DISPLAY_NOT_FOUND ? target.clearBlockedState() : next);
    const wasMissing = missingRef.current !== null;
    if (pendingPicksRef.current === 0) {
      setCapture(shown.capture);
      // The layout keeps the shape of the display it was made for, and the test goes on without its overlay.
      if (missingChoice(shown.capture) !== null) {
        if (!previewToggleRunningRef.current) void closeOverlay();
        return;
      }
    }
    const now = selectedOf(next);
    const same = !wasMissing && before?.id === now?.id && before?.width === now?.width && before?.height === now?.height;
    if (now && !same && !previewToggleRunningRef.current) void followDisplay(now);
  });
  useEffect(() => {
    let cancelled = false;
    const listening = listenDisplaysChanged((snapshot) => {
      if (!cancelled) handleDisplaysChanged(snapshot);
    }).catch((error: unknown) => {
      console.error("[LumaSync] LED Setup cannot follow display changes:", error);
      return null;
    });
    return () => {
      cancelled = true;
      void listening.then((stop) => stop?.());
    };
  }, []);

  const displayAspect = useCallback((): DisplayAspect => {
    return aspectOf(missingRef.current?.shape ?? selectedOf(displayTargetRef.current.getSnapshot()));
  }, []);

  /** The strip has a tape on file: one that says nothing any more is cleared there. A strip without one is never sent any. */
  const hasTapeRef = useRef(initialTape != null);
  /** Fields an older page of this strip may have on file, sent as cleared only where they are there. */
  const hasLaidRef = useRef({ laps: initialTape?.laps !== undefined, rows: initialTape?.rows !== undefined });
  /** The edges and the tape as they were before the strip was laid another way, for the way back. */
  const onceRef = useRef<StripDraft | null>(null);
  /** Lets a save tell whether the page was edited while its write was in flight. */
  const editCountRef = useRef(0);

  /** Every layout or start edit goes through here: model step, then back into the saved shape. */
  const edit = useCallback(
    (step: (draft: ReturnType<typeof draftOf>, start: StartPoint) => { draft?: ReturnType<typeof draftOf>; rule: StartRule; tape?: StripTape }) => {
      const draft = draftOf(editorState.current, layoutUi);
      const result = step(draft, startOf(editorState.current));
      const committed = commitLayout(editorState, layoutUi, result.draft ?? draft, result.rule, result.tape);
      editCountRef.current += 1;
      setEditorState(committed.state);
      setLayoutUi(committed.ui);
      setValidationErrors(null);
    },
    [editorState, layoutUi],
  );

  const handleEdgeToggle = useCallback((edge: LedSegmentKey, lit: boolean) => {
    edit((draft) => ({ draft: toggleEdge(draft, edge, lit, displayAspect()), rule: { kind: "layout" } }));
  }, [edit, displayAspect]);

  const handleCountChange = useCallback((key: CountKey, value: number) => {
    edit((draft) => ({ draft: setCount(draft, key, value, displayAspect()), rule: { kind: "hold" } }));
  }, [edit, displayAspect]);

  const handleStandToggle = useCallback((on: boolean) => {
    edit((draft) => ({ draft: setStand(draft, on), rule: { kind: "layout" } }));
  }, [edit]);

  /** The chain between a pair: linked comes apart, split is made equal and linked again. */
  const handleChainToggle = useCallback((pair: LinkedPair) => {
    edit((draft) => ({ draft: toggleLink(draft, pair), rule: { kind: "hold" } }));
  }, [edit]);

  /** The strip's number of LEDs, shared out over the lit edges (all four on a first visit), or what is left over
   *  where some of it is. With the density it was typed at, where one was picked. */
  const handleStripLeds = useCallback((leds: number, ledsPerMeter?: number) => {
    const t = Math.min(Math.floor(leds), MAX_TAPE_LEDS);
    if (!(t > 0)) return;
    edit((draft) => {
      const tape = ledsPerMeter === undefined ? editorState.tape : { ...editorState.tape, ledsPerMeter };
      return { ...withStripLeds({ draft, tape }, t, displayAspect()), rule: { kind: "hold" } };
    });
    setFirstRun(false);
  }, [edit, editorState.tape, displayAspect]);

  const handleDensity = useCallback((ledsPerMeter: number) => {
    editCountRef.current += 1;
    setEditorState((prev) => updateEditorTape(prev, { ...prev.tape, ledsPerMeter }));
  }, []);

  const handleSpareApart = useCallback((fits: number) => {
    edit((draft) => ({ ...withSpareApart({ draft, tape: editorState.tape }, fits, displayAspect()), rule: { kind: "hold" } }));
  }, [edit, editorState.tape, displayAspect]);

  const handleSpareBack = useCallback(() => {
    edit((draft) => ({ ...withSpareBack({ draft, tape: editorState.tape }, displayAspect()), rule: { kind: "hold" } }));
  }, [edit, editorState.tape, displayAspect]);

  /** The strip lies once round the screen, twice, or to and fro behind it. */
  const handleLaid = useCallback((laid: Laid) => {
    edit((draft) => {
      const own = { draft, tape: editorState.tape };
      const leds = saidLeds(sumSegmentCounts(draft.counts), own.tape);
      const before = onceRef.current;
      if (laidOf(own.tape) === "once") onceRef.current = own;
      const isBefore = laid === "once" && before && saidLeds(sumSegmentCounts(before.draft.counts), before.tape) === leds;
      const next = isBefore ? before : withLaid(own, laid, { ledsPerMeter: own.tape.ledsPerMeter ?? placedDensity, screen, display: displayAspect() });
      return { ...next, rule: { kind: "hold" } };
    });
  }, [edit, editorState.tape, placedDensity, screen, displayAspect]);

  const handleRows = useCallback((rows: number) => {
    editCountRef.current += 1;
    setEditorState((prev) => updateEditorTape(prev, { ...prev.tape, rows }));
  }, []);

  /** Skipping the total: one LED per edge, both pairs linked, for the numbers on the canvas to take from there. */
  const handleSkipTotal = useCallback(() => {
    edit(() => ({ draft: draftFromCounts({ top: 1, right: 1, bottom: 1, left: 1 }, 0), rule: { kind: "layout" } }));
    setFirstRun(false);
  }, [edit]);

  /** Set up on the screen itself: the presses there come back as an edit, for the user to look at and save. */
  const handleOnScreen = useCallback(async () => {
    if (previewToggleRunningRef.current) return;
    if (flowRef.current.getSnapshot().isEnabled) await handlePreviewToggle();
    const said = saidLeds(sumSegmentCounts(editorState.current.counts), editorState.tape);
    const leds = knownTotal ?? (savedOnce && said >= LEAST_COUNTED ? said : null);
    await setOnScreen({ show: "strip", stripId: stripId ?? null, leds });
  }, [handlePreviewToggle, editorState, knownTotal, savedOnce, stripId]);
  useFoundOnScreen(stripId, ({ layout, leds }) => {
    edit(() => {
      const { laps: _laps, rows: _rows, leds: _leds, ...tape } = editorState.tape;
      const draft = draftFromCounts(layout.counts, layout.bottomMissing);
      return { draft, rule: { kind: "set", start: startOf(layout) }, tape: leds > layout.totalLeds ? { ...tape, leds } : tape };
    });
    setFirstRun(false);
  });

  const handlePickLed = useCallback((led: LedRef) => {
    edit((draft, start) => ({ rule: { kind: "set", start: pickLed(draft, led, start) } }));
  }, [edit]);

  const handlePickCorner = useCallback((corner: Corner) => {
    edit((draft, start) => ({ rule: { kind: "set", start: pickCorner(draft, corner, start) } }));
  }, [edit]);

  const handlePickEnd = useCallback((end: "A" | "B") => {
    edit((draft, start) => ({ rule: { kind: "set", start: pickEnd(draft, end, start) } }));
  }, [edit]);

  /** A place picked from the first-LED list. */
  const handleSetStart = useCallback((start: StartPoint) => {
    edit(() => ({ rule: { kind: "set", start } }));
  }, [edit]);

  const handleNudge = useCallback((step: 1 | -1) => {
    edit((draft, start) => ({ rule: { kind: "set", start: nudge(draft, start, step) } }));
  }, [edit]);

  const handleDirectionChange = useCallback((direction: LedDirection) => {
    edit((draft, start) => ({ rule: { kind: "set", start: setDirection(draft, start, direction) } }));
  }, [edit]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    setSaveError(null);
    const result = validateCalibrationConfig(editorState.current);
    if (!result.ok) {
      setValidationErrors(result.errors);
      setIsSaving(false);
      return;
    }
    setValidationErrors(null);
    const savedState = saveEditorCalibration(editorState);
    const editsAtSave = editCountRef.current;
    try {
      if (stripId === undefined) {
        await shellStore.update((current) => withStripLayout(current, savedState.current, savedState.tape));
        // The strip it made is in the list from here on.
        await lightsStore.refresh();
      } else {
        const { leds = null, ledsPerMeter = null, laps = null, rows = null } = savedState.tape;
        const saysTape = hasTapeRef.current || leds !== null || ledsPerMeter !== null || rows !== null;
        const laid = { ...((laps !== null || hasLaidRef.current.laps) && { laps }), ...((rows !== null || hasLaidRef.current.rows) && { rows }) };
        const code = await changeLight(stripId, { layout: savedState.current, ...(saysTape && { tape: { leds, ledsPerMeter, ...laid } }) });
        if (code !== UPDATE_LIGHT_STATUS.UPDATED) throw new Error(code);
        hasTapeRef.current = saysTape;
        hasLaidRef.current = { laps: laps !== null, rows: rows !== null };
      }
    } catch (error) {
      // The draft stays as it was, so Retry saves exactly what failed.
      console.error("[LumaSync] LED Setup could not save the layout:", error);
      setSaveError({
        key: CALIBRATION_NOTICE_KEYS.saveFailed,
        detail: noticeDetail(null, parseCommandError(error).message),
      });
      setIsSaving(false);
      return;
    }
    // The page stays open after a save, and a running test keeps going on the saved layout.
    onSaved(savedState.current, savedState.tape);
    setKeepUiFor(calibrationLayoutKey(savedState.baseline));
    // Only the baseline moves: an edit made during the write stays on screen, unsaved.
    setEditorState((prev) => rebaseOnSaved(prev, savedState.current, savedState.tape));
    setSavedOnce(true);
    setLastSavedAt(Date.now());
    if (editCountRef.current === editsAtSave) dirtyRef.current = false;
    setIsSaving(false);
  }, [editorState, onSaved, stripId]);

  /** "İptal": back to the last saved layout, staying on the page. */
  const handleRevert = useCallback(() => {
    setEditorState((prev) => loadEditorConfig(prev, prev.baseline, prev.baselineTape));
    setLayoutUi(layoutUiFrom(editorState.baseline));
    setValidationErrors(null);
    setSaveError(null);
  }, [editorState.baseline]);

  const handleKeepEditing = useCallback(() => {
    pendingLeaveRef.current = null;
    setEditorState((prev) => keepEditing(prev));
  }, []);

  const handleDiscard = useCallback(() => {
    const proceed = pendingLeaveRef.current;
    pendingLeaveRef.current = null;
    dirtyRef.current = false;
    setEditorState((prev) => discardEditorChanges(prev));
    setSaveError(null);
    void flowRef.current.dispose();
    setTestPattern(flowRef.current.getSnapshot());
    // A leave the guard held goes where the user was heading, not to Lights.
    if (proceed) proceed();
    else onNavigateBack();
  }, [onNavigateBack]);

  const overlayBlocked = displayTarget.blocked
    ? overlayBlockedNotice(displayTarget.blockedCode, displayTarget.blockedReason)
    : null;

  return {
    config: editorState.current,
    isDirty: editorState.isDirty,
    confirmDiscard: editorState.confirmDiscard,
    firstRun,
    canSave: editorState.isDirty || !savedOnce,
    lastSavedAt,
    layoutUi,
    tape: editorState.tape,
    ledsPerMeter: editorState.tape.ledsPerMeter ?? placedDensity,
    screen,
    knownTotal,
    chipType,
    isSaving,
    saveError,
    testPattern,
    testLayoutStale,
    draftTestable,
    loaded,
    isTogglingTestPattern,
    displayTarget,
    followsMain: capture?.state === CAPTURE_DISPLAY_STATE.MAIN,
    missing,
    overlayBlocked,
    validationErrors,
    testPatternError,
    handlePreviewToggle,
    handleSelectDisplay,
    handleEdgeToggle,
    handleStandToggle,
    handleCountChange,
    handleChainToggle,
    handleStripLeds,
    handleDensity,
    handleSpareApart,
    handleSpareBack,
    handleLaid,
    handleRows,
    handleSkipTotal,
    handleOnScreen,
    handlePickLed,
    handlePickCorner,
    handlePickEnd,
    handleSetStart,
    handleNudge,
    handleDirectionChange,
    handleSave,
    handleRevert,
    handleKeepEditing,
    handleDiscard,
  };
}
