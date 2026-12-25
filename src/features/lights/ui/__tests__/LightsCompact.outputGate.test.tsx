// A paired bridge whose first probe was still in flight showed "No reachable
// output — connect a strip or pair a Hue bridge" on launch. Rendered through
// SettingsLayout so the verdict has to survive the hop the shell makes.
//
// The layout only gates the buttons now; what the shell says about the gate
// (checking, no output) is the notice queue's, and is covered in
// `src/features/shell/notices/__tests__/buildShellNotices.test.ts` and through App.

import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HueProbeVerdict } from "@/features/hue/state/useHueBridgeReachability";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { SettingsLayout } from "@/features/settings/SettingsLayout";
import { renderWithShellStores } from "@/test/shellProviders";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve({}),
    save: () => Promise.resolve(),
    onSaved: () => () => {},
  },
}));

async function renderCompact(
  hue: {
    configured: boolean;
    reachable: boolean;
    verdict: HueProbeVerdict | null;
  },
  bootstrapDone = true,
) {
  await act(async () => {
    renderWithShellStores(<SettingsLayout />, {
      hue: { configured: hue.configured, reachable: hue.reachable, probeVerdict: hue.verdict },
      navigation: { uiMode: "compact", activeSection: SECTION_IDS.LIGHTS },
      lighting: { lightingMode: { kind: "off" }, outputTargets: ["hue"], localSink: null, bootstrapDone },
    });
  });
}

describe("LightsCompact output gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("holds the gate while the bridge's first probe runs", async () => {
    await renderCompact({ configured: true, reachable: false, verdict: null });

    // Still nowhere confirmed to send frames, so the gate holds.
    expect(screen.getByTestId("mode-button-ambilight")).toBeDisabled();
    expect(screen.getByTestId("mode-button-solid")).toBeDisabled();
    // The lights are off: the power button would turn one of them on, which the gate holds too.
    expect(screen.getByTestId("mode-button-off")).toBeDisabled();
  });

  it("holds the gate once the probe says the bridge did not answer", async () => {
    await renderCompact({ configured: true, reachable: false, verdict: "unreachable" });

    expect(screen.getByTestId("mode-button-ambilight")).toBeDisabled();
  });

  it("holds the gate on an unset pairing until boot has loaded it", async () => {
    await renderCompact({ configured: false, reachable: false, verdict: null }, false);

    expect(screen.getByTestId("mode-button-ambilight")).toBeDisabled();
  });

  it("carries no notice of its own — the shell's slot says why the modes are dim", async () => {
    await renderCompact({ configured: false, reachable: false, verdict: null });

    expect(screen.queryByText("shell:notices.messages.outputNone")).not.toBeInTheDocument();
    expect(screen.queryByTestId("output-checking")).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  // A red line on top and a button in the middle that could not be pressed.
  it("offers the layout in the middle when a strip without one holds the modes back", async () => {
    let openLedSetup: ReturnType<typeof renderWithShellStores>["navigationActions"]["openLedSetup"] | undefined;
    await act(async () => {
      openLedSetup = renderWithShellStores(<SettingsLayout />, {
        navigation: { uiMode: "compact", activeSection: SECTION_IDS.LIGHTS },
        lights: [{ id: "strip-1", kind: "usb", name: null, state: "noLeds", on: true, target: "usb", page: "strips", sink: null, leds: 164 }],
        lighting: {
          lightingMode: { kind: "off" },
          outputTargets: ["usb"],
          localSink: { transport: "serial", id: "COM-TEST" },
          bootstrapDone: true,
          modeLockReason: "CALIBRATION_REQUIRED",
        },
      }).navigationActions.openLedSetup;
    });
    expect(screen.getByText("lights:stage.noLeds")).toBeInTheDocument();
    expect(screen.queryByTestId("stage-turn-on")).toBeNull();
    screen.getByTestId("stage-set-up-leds").click();
    expect(openLedSetup).toHaveBeenCalledWith("strip-1");
  });

  // "No lights connected yet · Add a light", to someone whose only strip was pulled out.
  it("names the user's own light in trouble, and offers a light only to one without any", async () => {
    const show = async (state: "notConnected" | "notSetUp") => {
      let result: ReturnType<typeof renderWithShellStores> | undefined;
      await act(async () => {
        result = renderWithShellStores(<SettingsLayout />, {
          hue: { configured: false, reachable: false, probeVerdict: null },
          navigation: { uiMode: "compact", activeSection: SECTION_IDS.LIGHTS },
          lights: [{ id: "strip-1", kind: "usb", name: null, state, on: true, target: "usb", page: "strips", sink: null, leds: 164 }],
          lighting: { lightingMode: { kind: "off" }, outputTargets: ["usb"], localSink: null, bootstrapDone: true },
        });
      });
      return result!;
    };
    const { navigationActions, unmount } = await show("notConnected");
    expect(screen.getByText("lights:stage.trouble")).toBeInTheDocument();
    expect(screen.queryByTestId("stage-add-light")).toBeNull();
    screen.getByTestId("stage-open-light").click();
    expect(navigationActions.goToSection).toHaveBeenCalledWith("devices", "strips", "strip-1");
    unmount();

    await show("notSetUp");
    expect(screen.getByText("lights:stage.noLights")).toBeInTheDocument();
    expect(screen.getByTestId("stage-add-light")).toBeInTheDocument();
  });

  it("enables the modes once the bridge answers", async () => {
    await renderCompact({ configured: true, reachable: true, verdict: "reachable" });

    expect(screen.getByTestId("mode-button-ambilight")).toBeEnabled();
    expect(screen.getByTestId("mode-button-solid")).toBeEnabled();
  });
});
