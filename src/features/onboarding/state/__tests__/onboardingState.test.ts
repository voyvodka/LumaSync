import { describe, expect, it } from "vitest";

import {
  ONBOARDING_REVEAL_CAP_MS,
  ONBOARDING_REVEAL_SETTLE_MS,
  ONBOARDING_STEPS,
  onboardingBootFacts,
  onboardingRevealDelayMs,
  stepIndex,
} from "../onboardingState";
import { hueRow, stripRow } from "@/test/lights";

describe("onboardingBootFacts", () => {
  it("remembers an output from a port, a WLED panel or a paired bridge", () => {
    const remembered = (...lights: Parameters<typeof onboardingBootFacts>[1]) => onboardingBootFacts({}, lights, false).outputRemembered;
    expect(remembered()).toBe(false);
    expect(remembered(stripRow("notConnected"))).toBe(true);
    expect(remembered(stripRow("unreachable", { brand: "wled", address: "192.168.1.40" }))).toBe(true);
    // Laid out before a controller was chosen.
    expect(remembered(stripRow("noController", { address: null }))).toBe(false);
    // An area with no key has nothing to come back.
    expect(remembered(hueRow("repair"))).toBe(false);
    expect(onboardingBootFacts({}, [], true).outputRemembered).toBe(true);
  });

  // The guide's last step asks for a mode that runs; Off never did.
  it("counts a saved mode as lighting that ran unless it is Off", () => {
    expect(onboardingBootFacts({}, [], false).hasRunLighting).toBe(false);
    expect(onboardingBootFacts({ lightingMode: { kind: "off" } }, [], false).hasRunLighting).toBe(false);
    expect(onboardingBootFacts({ lightingMode: { kind: "ambilight" } }, [], false).hasRunLighting).toBe(true);
    expect(onboardingBootFacts({ lightingMode: { kind: "solid" } }, [], false).hasRunLighting).toBe(true);
  });
});

describe("onboardingRevealDelayMs", () => {
  // Nothing remembered can reconnect, so a fresh install's step 1 is final.
  it("shows at once when nothing remembered could settle a guard", () => {
    expect(
      onboardingRevealDelayMs(ONBOARDING_STEPS.DEVICES, { reachabilityPending: false, outputRemembered: false }),
    ).toBe(0);
  });

  it("waits for a remembered output, longer while a bridge probe is out", () => {
    expect(
      onboardingRevealDelayMs(ONBOARDING_STEPS.TURN_ON, { reachabilityPending: false, outputRemembered: true }),
    ).toBe(ONBOARDING_REVEAL_SETTLE_MS);
    expect(
      onboardingRevealDelayMs(ONBOARDING_STEPS.DEVICES, { reachabilityPending: true, outputRemembered: true }),
    ).toBe(ONBOARDING_REVEAL_CAP_MS);
  });
});

it("numbers the steps devices, LED setup, turn on", () => {
  expect([ONBOARDING_STEPS.DEVICES, ONBOARDING_STEPS.LED_SETUP, ONBOARDING_STEPS.TURN_ON].map(stepIndex)).toEqual([
    1, 2, 3,
  ]);
});
