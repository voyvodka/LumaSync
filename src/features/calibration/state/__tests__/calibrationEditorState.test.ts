import { describe, expect, it } from "vitest";

import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import {
  autofillEditorConfig,
  createCalibrationEditorState,
  isSameCalibrationLayout,
  rebaseOnSaved,
  saveEditorCalibration,
  tapeLightKey,
  updateEditorConfig,
  updateEditorTape,
  discardEditorChanges,
} from "../calibrationEditorState";

const BASELINE: LedCalibrationConfig = {
  templateId: "monitor-27-16-9",
  counts: {
    top: 36,
    right: 22,
    bottom: 34,
    left: 22,
  },
  bottomMissing: 2,
  cornerOwnership: "horizontal",
  visualPreset: "vivid",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: 114,
};

describe("calibrationEditorState", () => {
  it("uses current saved model as baseline and starts clean", () => {
    const state = createCalibrationEditorState(BASELINE);

    expect(state.baseline).toEqual(BASELINE);
    expect(state.current).toEqual(BASELINE);
    expect(state.isDirty).toBe(false);
  });

  it("tracks dirty state and clears it when values are restored", () => {
    const dirtyState = updateEditorConfig(createCalibrationEditorState(BASELINE), {
      counts: {
        top: 40,
      },
      direction: "ccw",
      startAnchor: "top-end",
      templateId: "monitor-34-ultrawide",
    });

    expect(dirtyState.isDirty).toBe(true);

    const restored = updateEditorConfig(dirtyState, {
      counts: {
        top: BASELINE.counts.top,
      },
      direction: BASELINE.direction,
      startAnchor: BASELINE.startAnchor,
      templateId: BASELINE.templateId,
    });

    expect(restored.isDirty).toBe(false);
  });

  it("auto-heals start anchor when its edge drops to zero", () => {
    // anchor is `top-start` — if we zero out the top edge, anchor should
    // migrate to the next non-zero edge's start so the strip still has a head.
    const state = createCalibrationEditorState(BASELINE);
    const zeroedTop = updateEditorConfig(state, { counts: { top: 0 } });

    expect(zeroedTop.current.counts.top).toBe(0);
    expect(zeroedTop.current.startAnchor).not.toBe("top-start");
    expect(zeroedTop.current.startAnchor.startsWith("top")).toBe(false);
  });

  it("keeps a stand gap wider than the bottom and collapses bottom-gap anchors without one", () => {
    const gapped: LedCalibrationConfig = {
      ...BASELINE,
      bottomMissing: 4,
      startAnchor: "bottom-gap-right",
    };
    const state = createCalibrationEditorState(gapped);
    expect(state.current.bottomMissing).toBe(4);
    expect(state.current.startAnchor).toBe("bottom-gap-right");

    const zeroGap = updateEditorConfig(state, { bottomMissing: 0 });
    expect(zeroGap.current.bottomMissing).toBe(0);
    expect(zeroGap.current.startAnchor).toBe("bottom-start");

    const wide = updateEditorConfig(state, { bottomMissing: BASELINE.counts.bottom + 5 });
    expect(wide.current.bottomMissing).toBe(BASELINE.counts.bottom + 5);
  });

  it("accepts a partial-edge configuration (only top strip)", () => {
    const topOnly: LedCalibrationConfig = {
      ...BASELINE,
      counts: { top: 30, right: 0, bottom: 0, left: 0 },
      bottomMissing: 0,
      startAnchor: "top-start",
      totalLeds: 30,
    };
    const state = createCalibrationEditorState(topOnly);
    expect(state.current.counts).toEqual({ top: 30, right: 0, bottom: 0, left: 0 });
    expect(state.current.startAnchor).toBe("top-start");
    expect(state.current.totalLeds).toBe(30);
  });

  it("updates the baseline after a save", () => {
    const dirtyState = updateEditorConfig(createCalibrationEditorState(BASELINE), {
      counts: {
        right: 24,
      },
    });
    expect(dirtyState.isDirty).toBe(true);

    const saved = saveEditorCalibration(dirtyState);
    expect(saved.baseline.counts.right).toBe(24);
    expect(saved.isDirty).toBe(false);
  });

  it("keeps an edit made after the saved snapshot was taken, as unsaved", () => {
    const atSave = updateEditorConfig(createCalibrationEditorState(BASELINE), { counts: { right: 24 } });
    const editedMeanwhile = updateEditorConfig(atSave, { counts: { right: 25 } });

    const landed = rebaseOnSaved(editedMeanwhile, saveEditorCalibration(atSave).current);

    expect(landed.baseline.counts.right).toBe(24);
    expect(landed.current.counts.right).toBe(25);
    expect(landed.isDirty).toBe(true);
    expect(rebaseOnSaved(atSave, atSave.current).isDirty).toBe(false);
  });
});

describe("calibrationEditorState — automatic fills and handed-over counts", () => {
  const ZERO: LedCalibrationConfig = {
    ...BASELINE,
    templateId: undefined,
    counts: { top: 0, right: 0, bottom: 0, left: 0 },
    bottomMissing: 0,
    totalLeds: 0,
  };
  const DEFAULTS = { top: 30, right: 17, bottom: 30, left: 17 };

  it("treats a display-derived fill on an untouched draft as the baseline, not an edit", () => {
    const filled = autofillEditorConfig(createCalibrationEditorState(ZERO), { counts: DEFAULTS });
    expect(filled.current.counts).toEqual(DEFAULTS);
    expect(filled.baseline.counts).toEqual(DEFAULTS);
    expect(filled.isDirty).toBe(false);
  });

  it("lands the fill on the draft alone once the user has edited", () => {
    const edited = updateEditorConfig(createCalibrationEditorState(ZERO), { direction: "ccw" });
    const filled = autofillEditorConfig(edited, { counts: DEFAULTS });
    expect(filled.baseline.counts).toEqual(ZERO.counts);
    expect(filled.isDirty).toBe(true);
  });

  it("compares layouts by what normalisation keeps", () => {
    expect(isSameCalibrationLayout(BASELINE, { ...BASELINE })).toBe(true);
    expect(isSameCalibrationLayout(BASELINE, { ...BASELINE, direction: "ccw" })).toBe(false);
  });
});

describe("startLocalIndex in the editor", () => {
  const midTop = () => updateEditorConfig(createCalibrationEditorState(BASELINE), { startAnchor: "top-start", startLocalIndex: 5 });

  it("a start moved along the same anchor is unsaved work and a different layout", () => {
    const at5 = midTop();
    const at6 = updateEditorConfig(at5, { startAnchor: "top-start", startLocalIndex: 6 });
    expect(at6.current.startAnchor).toBe(at5.current.startAnchor);
    expect(isSameCalibrationLayout(at5.current, at6.current)).toBe(false);
    expect(updateEditorConfig(saveEditorCalibration(at5), { startAnchor: "top-start", startLocalIndex: 6 }).isDirty).toBe(true);
  });

  it("keeps the index through an edit that does not touch the start", () => {
    expect(updateEditorConfig(midTop(), { direction: "ccw" }).current.startLocalIndex).toBe(5);
  });

  it("clears it when the patch moves the anchor alone, or clears it by name", () => {
    expect(updateEditorConfig(midTop(), { startAnchor: "left-start" }).current).not.toHaveProperty("startLocalIndex");
    expect(updateEditorConfig(midTop(), { startAnchor: "top-start", startLocalIndex: undefined }).current).not.toHaveProperty(
      "startLocalIndex",
    );
  });
});

describe("the strip's own length beside its layout", () => {
  const opened = createCalibrationEditorState(BASELINE, { leds: 180, ledsPerMeter: 60 });

  it("makes the draft unsaved by itself, and is put back with the layout", () => {
    const edited = updateEditorTape(opened, { leds: 200, ledsPerMeter: 60 });
    expect([opened.isDirty, edited.isDirty]).toEqual([false, true]);
    expect(updateEditorTape(edited, { leds: 180, ledsPerMeter: 60 }).isDirty).toBe(false);
    expect(updateEditorTape(opened, { leds: 180, ledsPerMeter: 30 }).isDirty).toBe(true);
    expect(discardEditorChanges(edited)).toMatchObject({ isDirty: false, tape: { leds: 180, ledsPerMeter: 60 } });
    const saved = saveEditorCalibration(edited);
    expect(saved).toMatchObject({ isDirty: false, baselineTape: { leds: 200 } });
    // An edit made while the save was in flight stays unsaved.
    expect(rebaseOnSaved(updateEditorTape(edited, { leds: 190 }), saved.current, saved.tape)).toMatchObject({ isDirty: true, tape: { leds: 190 }, baselineTape: { leds: 200 } });
  });

  it("goes as the edges take the last of what was left over, and comes to nothing where nobody said one", () => {
    expect(updateEditorConfig(opened, { counts: { top: 60 } }).tape).toEqual({ leds: 180, ledsPerMeter: 60 });
    expect(updateEditorConfig(opened, { counts: { top: 102 } }).tape).toEqual({ ledsPerMeter: 60 });
    // Another build gave it a longer layout: no reason to call the page unsaved.
    expect(createCalibrationEditorState(BASELINE, { leds: 90 })).toMatchObject({ isDirty: false, tape: {}, baselineTape: {} });
    const plain = createCalibrationEditorState(BASELINE);
    expect(updateEditorConfig(plain, { counts: { top: 34 } })).toMatchObject({ tape: {}, current: { totalLeds: 112 } });
  });

  it("is another light with another length, and none with another density alone", () => {
    expect(tapeLightKey({ leds: 180, ledsPerMeter: 60 })).toBe(tapeLightKey({ leds: 180, ledsPerMeter: 30 }));
    expect(tapeLightKey({ leds: 180 })).not.toBe(tapeLightKey({ leds: 150 }));
    expect(tapeLightKey({ leds: 180, laps: 2, ledsPerMeter: 60 })).not.toBe(tapeLightKey({ leds: 180, laps: 2, ledsPerMeter: 30 }));
  });
});
