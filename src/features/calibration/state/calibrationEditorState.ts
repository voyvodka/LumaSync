import type {
  CornerOwnership,
  LedCalibrationConfig,
  LedDirection,
  LedSegmentCounts,
  LedStartAnchor,
  LedVisualPreset,
} from "../model/contracts";
import {
  normalizeLedCalibrationConfig,
  normalizeStartAnchor,
  sumSegmentCounts,
} from "../model/contracts";
import { tapeBeside } from "../model/stripLength";
import type { StripTape } from "@/shared/contracts/strips";

export interface CalibrationEditorState {
  baseline: LedCalibrationConfig;
  current: LedCalibrationConfig;
  /** What the strip itself is, as saved and as edited: its own length, where some of it is left over, and its
   *  density. Saved, put back and called unsaved together with the layout. */
  baselineTape: StripTape;
  tape: StripTape;
  isDirty: boolean;
  confirmDiscard: boolean;
}

interface EditorConfigPatch {
  templateId?: string | null;
  counts?: Partial<LedSegmentCounts>;
  bottomMissing?: number;
  cornerOwnership?: CornerOwnership;
  visualPreset?: LedVisualPreset;
  startAnchor?: LedStartAnchor;
  /** `undefined` clears it. Left out of a patch that moves `startAnchor`, it is cleared too. */
  startLocalIndex?: number;
  direction?: LedDirection;
}

type CalibrationDraftModel = Omit<LedCalibrationConfig, "totalLeds">;

function normalizeConfig(config: LedCalibrationConfig): LedCalibrationConfig {
  const normalized = normalizeLedCalibrationConfig(config);
  if (normalized) {
    return normalized;
  }

  const counts = {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  };

  return {
    templateId: undefined,
    counts,
    bottomMissing: 0,
    cornerOwnership: "horizontal",
    visualPreset: "vivid",
    startAnchor: normalizeStartAnchor(config.startAnchor),
    direction: config.direction === "ccw" ? "ccw" : "cw",
    totalLeds: sumSegmentCounts(counts),
  };
}

function normalizeDraft(config: CalibrationDraftModel): LedCalibrationConfig {
  return normalizeConfig(config as LedCalibrationConfig);
}

function modelFingerprint(config: LedCalibrationConfig): string {
  const normalized = normalizeConfig(config);
  return JSON.stringify({
    templateId: normalized.templateId ?? null,
    counts: normalized.counts,
    bottomMissing: normalized.bottomMissing,
    cornerOwnership: normalized.cornerOwnership,
    visualPreset: normalized.visualPreset,
    startAnchor: normalized.startAnchor,
    startLocalIndex: normalized.startLocalIndex ?? null,
    direction: normalized.direction,
    totalLeds: normalized.totalLeds,
  });
}

/** A layout's identity, ignoring anything normalisation would heal. */
export function calibrationLayoutKey(config: LedCalibrationConfig): string {
  return modelFingerprint(config);
}

export function isSameCalibrationLayout(a: LedCalibrationConfig, b: LedCalibrationConfig): boolean {
  return modelFingerprint(a) === modelFingerprint(b);
}

const tapeKey = ({ leds, ledsPerMeter, laps, rows }: StripTape) => [leds ?? null, ledsPerMeter ?? null, laps ?? null, rows ?? null].join("|");

/** What of a tape the light is made from (`StripTape::light_part` in Rust): its density alone relights nothing. */
export const tapeLightKey = (tape: StripTape): string => tapeKey(tape.laps === undefined || tape.rows !== undefined ? { ...tape, ledsPerMeter: undefined } : tape);

interface Tapes {
  baselineTape: StripTape;
  tape: StripTape;
}

function buildState(
  baseline: LedCalibrationConfig,
  current: LedCalibrationConfig,
  tapes: Tapes,
  extra?: Partial<Pick<CalibrationEditorState, "confirmDiscard">>,
): CalibrationEditorState {
  const normalizedBaseline = normalizeConfig(baseline);
  const normalizedCurrent = normalizeConfig(current);
  const baselineTape = tapeBeside(tapes.baselineTape, normalizedBaseline.totalLeds);
  const tape = tapeBeside(tapes.tape, normalizedCurrent.totalLeds);

  return {
    baseline: normalizedBaseline,
    current: normalizedCurrent,
    baselineTape,
    tape,
    isDirty: modelFingerprint(normalizedBaseline) !== modelFingerprint(normalizedCurrent) || tapeKey(baselineTape) !== tapeKey(tape),
    confirmDiscard: extra?.confirmDiscard ?? false,
  };
}

export function createCalibrationEditorState(initial: LedCalibrationConfig, tape: StripTape = {}): CalibrationEditorState {
  return buildState(initial, initial, { baselineTape: tape, tape });
}

export function updateEditorTape(state: CalibrationEditorState, tape: StripTape): CalibrationEditorState {
  return buildState(state.baseline, state.current, { ...state, tape });
}

export function updateEditorConfig(
  state: CalibrationEditorState,
  patch: EditorConfigPatch,
): CalibrationEditorState {
  const startLocalIndex = "startLocalIndex" in patch
    ? patch.startLocalIndex
    : patch.startAnchor !== undefined
      ? undefined
      : state.current.startLocalIndex;
  const { startLocalIndex: _previous, ...current } = state.current;
  const next: LedCalibrationConfig = {
    ...current,
    ...(startLocalIndex !== undefined ? { startLocalIndex } : {}),
    templateId: patch.templateId ?? state.current.templateId,
    counts: {
      ...state.current.counts,
      ...patch.counts,
    },
    bottomMissing: patch.bottomMissing ?? state.current.bottomMissing,
    cornerOwnership: patch.cornerOwnership ?? state.current.cornerOwnership,
    visualPreset: patch.visualPreset ?? state.current.visualPreset,
    startAnchor: patch.startAnchor ?? state.current.startAnchor,
    direction: patch.direction ?? state.current.direction,
    totalLeds: state.current.totalLeds,
  };

  return buildState(state.baseline, next, state);
}

/**
 * An automatic fill (display-derived defaults) rather than a user edit: while
 * nothing has been touched it moves the baseline too, so the first visit is not
 * "unsaved" before the user has done anything. Once the draft is dirty it lands
 * on the draft alone, like any edit.
 */
export function autofillEditorConfig(
  state: CalibrationEditorState,
  patch: EditorConfigPatch,
): CalibrationEditorState {
  const next = updateEditorConfig(state, patch);
  if (state.isDirty) return next;
  return buildState(next.current, next.current, state);
}

export function loadEditorConfig(
  state: CalibrationEditorState,
  model: CalibrationDraftModel,
  tape: StripTape = state.tape,
): CalibrationEditorState {
  return buildState(state.baseline, normalizeDraft(model), { ...state, tape });
}

export function saveEditorCalibration(state: CalibrationEditorState): CalibrationEditorState {
  return buildState(state.current, state.current, { baselineTape: state.tape, tape: state.tape });
}

/**
 * A save of `saved` has landed. It becomes the baseline and the draft stays as
 * it is now, so an edit made while the write was in flight is kept as unsaved.
 */
export function rebaseOnSaved(
  state: CalibrationEditorState,
  saved: LedCalibrationConfig,
  savedTape: StripTape = state.baselineTape,
): CalibrationEditorState {
  const next = buildState(saved, state.current, { baselineTape: savedTape, tape: state.tape });
  return next.isDirty ? { ...next, confirmDiscard: state.confirmDiscard } : next;
}

export function keepEditing(state: CalibrationEditorState): CalibrationEditorState {
  return {
    ...state,
    confirmDiscard: false,
  };
}

export function discardEditorChanges(state: CalibrationEditorState): CalibrationEditorState {
  return {
    ...buildState(state.baseline, state.baseline, { baselineTape: state.baselineTape, tape: state.baselineTape }),
    confirmDiscard: false,
  };
}
