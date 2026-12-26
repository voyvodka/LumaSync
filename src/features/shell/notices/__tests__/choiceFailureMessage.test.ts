import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { outputsResult } from "@/test/lightingRuntime";

import { choiceFailureMessage } from "../choiceFailureMessage";

const t = ((key: string) => key) as unknown as TFunction;

describe("choiceFailureMessage", () => {
  it("names the reason in the shell notices' own copy", () => {
    const refusedLayout = { code: "LIGHTING_MODE_INVALID_CONFIG", message: "", details: "ledCalibration: no such corner" } as const;
    expect(choiceFailureMessage(outputsResult("OUTPUTS_REFUSED", undefined, { applyStatus: refusedLayout }), t, null)).toBe(
      "shell:notices.messages.calibrationRequired",
    );
    expect(
      choiceFailureMessage(
        outputsResult("OUTPUTS_START_FAILED", undefined, {
          applyStatus: {
            code: "AMBILIGHT_MODE_START_FAILED",
            message: "",
            details: "AMBILIGHT_CAPTURE_PERMISSION_DENIED",
          },
        }),
        t,
        null,
      ),
    ).toBe("shell:notices.messages.capturePermission");
    expect(choiceFailureMessage(outputsResult("OUTPUTS_REFUSED", undefined, { hueNotStarted: "auth" }), t, null)).toBe(
      "shell:notices.messages.hueNotStarted.auth",
    );
    expect(
      choiceFailureMessage(outputsResult("OUTPUTS_APPLIED_PARTIAL", undefined, { hueLeftOut: "unreachable" }), t, null),
    ).toBe("shell:notices.messages.hueLeftOut.unreachable");
    expect(
      choiceFailureMessage(outputsResult("OUTPUTS_APPLIED_PARTIAL", undefined, { droppedTargets: ["usb"] }), t, null),
    ).toBe("shell:notices.messages.usbLeftOut");
  });

  it("names a WLED device as WLED, not USB, when Hue is left out", () => {
    const withOptions = ((key: string, options?: { output?: string }) =>
      options?.output ? `${key}[${options.output}]` : key) as unknown as TFunction;
    const leftOut = outputsResult("OUTPUTS_APPLIED_PARTIAL", undefined, { hueLeftOut: "unreachable" });

    expect(choiceFailureMessage(leftOut, withOptions, "wled")).toBe(
      "shell:notices.messages.hueLeftOut.unreachable[common:hotplug.wledLabel]",
    );
    expect(choiceFailureMessage(leftOut, withOptions, "serial")).toBe(
      "shell:notices.messages.hueLeftOut.unreachable[common:hotplug.targetLabel.usb]",
    );
  });

  it("falls back to what happened when no reason is named", () => {
    expect(choiceFailureMessage(outputsResult("OUTPUTS_REFUSED"), t, null)).toBe("shell:notices.messages.choiceRefused");
    expect(choiceFailureMessage(outputsResult("OUTPUTS_START_FAILED"), t, null)).toBe(
      "shell:notices.messages.choiceStartFailed",
    );
  });

  it("says that no light is on, where a mode had none to run on", () => {
    expect(choiceFailureMessage(outputsResult("OUTPUTS_NO_LIGHTS"), t, null)).toBe("shell:notices.messages.noLightOn");
  });

  it("has nothing to say about a choice that ran, was overtaken or met a quit", () => {
    expect(choiceFailureMessage(outputsResult("OUTPUTS_APPLIED"), t, null)).toBeNull();
    expect(choiceFailureMessage(outputsResult("OUTPUTS_SUPERSEDED"), t, null)).toBeNull();
    expect(choiceFailureMessage(outputsResult("OUTPUTS_SHUTTING_DOWN"), t, null)).toBeNull();
  });
});
