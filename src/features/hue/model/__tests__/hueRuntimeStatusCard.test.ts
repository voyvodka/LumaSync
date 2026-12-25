import { describe, expect, it } from "vitest";

import { HUE_RUNTIME_ACTION_HINT, HUE_RUNTIME_TRIGGER_SOURCE } from "@/shared/contracts/hue";
import type { HueRuntimeStatusView } from "../onboardingStatusCodes";
import { buildHueRuntimeStatusCard, deriveFamilyActionHints } from "../hueRuntimeStatusCard";

function createStatus(partial: Partial<HueRuntimeStatusView>): HueRuntimeStatusView {
  return {
    state: "Running",
    code: "HUE_STREAM_RUNNING",
    message: "Hue stream is active.",
    details: null,
    triggerSource: HUE_RUNTIME_TRIGGER_SOURCE.MODE_CONTROL,
    ...partial,
  };
}

describe("buildHueRuntimeStatusCard", () => {
  it("shows retry progress cues while reconnecting", () => {
    const model = buildHueRuntimeStatusCard({
      status: createStatus({
        state: "Reconnecting",
        code: "TRANSIENT_RETRY_SCHEDULED",
        remainingAttempts: 2,
        nextAttemptMs: 1500,
        actionHint: HUE_RUNTIME_ACTION_HINT.RECONNECT,
      }),
    });

    expect(model.retry).toEqual({
      remainingAttempts: 2,
      nextAttemptMs: 1500,
      labelKey: "hue:runtime.retry.progress",
    });
    expect(model.actionHints).toEqual([HUE_RUNTIME_ACTION_HINT.RECONNECT]);
  });

  it("returns explicit re-pair action for AUTH_INVALID_* status families", () => {
    const model = buildHueRuntimeStatusCard({
      status: createStatus({
        state: "Failed",
        code: "AUTH_INVALID_CREDENTIALS",
        actionHint: undefined,
      }),
    });

    expect(model.actionHints).toContain(HUE_RUNTIME_ACTION_HINT.REPAIR);
  });

  it("returns revalidate and adjust-area actions for CONFIG_NOT_READY_* families", () => {
    const model = buildHueRuntimeStatusCard({
      status: createStatus({
        state: "Idle",
        code: "CONFIG_NOT_READY_GATE_BLOCKED",
        actionHint: undefined,
      }),
    });

    expect(model.actionHints).toEqual([
      HUE_RUNTIME_ACTION_HINT.REVALIDATE,
      HUE_RUNTIME_ACTION_HINT.ADJUST_AREA,
    ]);
  });

  it("does not crash when runtime status code is missing", () => {
    const model = buildHueRuntimeStatusCard({
      status: createStatus({
        code: undefined as unknown as HueRuntimeStatusView["code"],
      }),
    });

    expect(model.actionHints).toEqual([]);
  });

  it("offers retry and reconnect when a transient failure ran out of attempts", () => {
    const model = buildHueRuntimeStatusCard({
      status: createStatus({
        state: "Failed",
        code: "TRANSIENT_RETRY_EXHAUSTED",
      }),
    });

    expect(model.actionHints).toEqual([
      HUE_RUNTIME_ACTION_HINT.RETRY,
      HUE_RUNTIME_ACTION_HINT.RECONNECT,
    ]);
  });

  it("surfaces RETRY action hint when stop request times out partially", () => {
    const model = buildHueRuntimeStatusCard({
      status: createStatus({
        state: "Failed",
        code: "HUE_STOP_TIMEOUT_PARTIAL",
        actionHint: undefined,
      }),
    });

    expect(model.actionHints).toEqual([HUE_RUNTIME_ACTION_HINT.RETRY]);
  });
});

describe("deriveFamilyActionHints", () => {
  describe("Families", () => {
    it("AUTH_INVALID_ returns [REPAIR]", () => {
      expect(deriveFamilyActionHints("AUTH_INVALID_CREDENTIALS")).toEqual([
        HUE_RUNTIME_ACTION_HINT.REPAIR,
      ]);
    });

    it("CONFIG_NOT_READY_ returns [REVALIDATE, ADJUST_AREA]", () => {
      expect(deriveFamilyActionHints("CONFIG_NOT_READY_GATE_BLOCKED")).toEqual([
        HUE_RUNTIME_ACTION_HINT.REVALIDATE,
        HUE_RUNTIME_ACTION_HINT.ADJUST_AREA,
      ]);
    });

    it("TRANSIENT_ returns [RETRY, RECONNECT]", () => {
      expect(deriveFamilyActionHints("TRANSIENT_RETRY_SCHEDULED")).toEqual([
        HUE_RUNTIME_ACTION_HINT.RETRY,
        HUE_RUNTIME_ACTION_HINT.RECONNECT,
      ]);
    });
  });

  describe("Specific codes", () => {
    it("HUE_STOP_TIMEOUT_PARTIAL returns [RETRY]", () => {
      expect(deriveFamilyActionHints("HUE_STOP_TIMEOUT_PARTIAL")).toEqual([
        HUE_RUNTIME_ACTION_HINT.RETRY,
      ]);
    });
  });

  describe("Edge cases", () => {
    it("returns [] for empty string", () => {
      expect(deriveFamilyActionHints("")).toEqual([]);
    });

    it("returns [] for null", () => {
      expect(deriveFamilyActionHints(null)).toEqual([]);
    });

    it("returns [] for unknown code", () => {
      expect(deriveFamilyActionHints("UNKNOWN_CODE")).toEqual([]);
    });
  });
});
