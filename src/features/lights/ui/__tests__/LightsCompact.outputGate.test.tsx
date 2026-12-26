// A paired bridge whose first probe was still in flight showed "No reachable
// output — connect a strip or pair a Hue bridge" on launch. Rendered through
// SettingsLayout so the verdict has to survive the hop the shell makes.
//
// The layout only gates the buttons now; what the shell says about the gate
// (checking, no output) is the notice queue's, and is covered in
// `src/features/shell/notices/__tests__/buildShellNotices.test.ts` and through App.

import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { __setMissingHueAreaForTests } from "@/features/hue/state/missingHueArea";
import type { HueProbeVerdict } from "@/features/hue/state/useHueBridgeReachability";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { SettingsLayout } from "@/features/settings/SettingsLayout";
import { lightsOf, type Light } from "@/features/lights/model/lights";
import { hueRow, stripLight } from "@/test/lights";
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
      lighting: { lightingMode: { kind: "off" }, localSink: null, bootstrapDone },
    });
  });
}

describe("LightsCompact output gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __setMissingHueAreaForTests(null);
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
        lights: [stripLight("noLeds")],
        lighting: {
          lightingMode: { kind: "off" },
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

  it("only says that no light is on while each is switched off, and has the button back with one", async () => {
    const show = async (light: Light) => {
      let result: ReturnType<typeof renderWithShellStores> | undefined;
      await act(async () => {
        result = renderWithShellStores(<SettingsLayout />, {
          navigation: { uiMode: "compact", activeSection: SECTION_IDS.LIGHTS },
          lights: [light],
          lighting: { lightingMode: { kind: "off" }, localSink: { transport: "serial", id: "COM-TEST" }, bootstrapDone: true },
        });
      });
      return result!;
    };
    const { unmount } = await show(stripLight("off"));
    expect(screen.getByText("lights:stage.noneOn")).toBeInTheDocument();
    expect(screen.queryByTestId("stage-turn-on")).toBeNull();
    unmount();

    await show(stripLight("ready"));
    expect(screen.getByText("lights:stage.dormant")).toBeInTheDocument();
    expect(screen.getByTestId("stage-turn-on")).toBeEnabled();
  });

  // "No lights connected yet · Add a light", to someone whose only strip was pulled out.
  it("names the user's own light in trouble, and offers a light only to one without any", async () => {
    const show = async (lights: readonly Light[]) => {
      let result: ReturnType<typeof renderWithShellStores> | undefined;
      await act(async () => {
        result = renderWithShellStores(<SettingsLayout />, {
          hue: { configured: false, reachable: false, probeVerdict: null },
          navigation: { uiMode: "compact", activeSection: SECTION_IDS.LIGHTS },
          lights,
          lighting: { lightingMode: { kind: "off" }, localSink: null, bootstrapDone: true },
        });
      });
      return result!;
    };
    const { navigationActions, unmount } = await show([stripLight("notConnected")]);
    expect(screen.getByText("lights:stage.trouble")).toBeInTheDocument();
    expect(screen.queryByTestId("stage-add-light")).toBeNull();
    screen.getByTestId("stage-open-light").click();
    expect(navigationActions.goToSection).toHaveBeenCalledWith("devices", "strips", "strip-1");
    unmount();

    await show([]);
    expect(screen.getByText("lights:stage.noLights")).toBeInTheDocument();
    expect(screen.getByTestId("stage-add-light")).toBeInTheDocument();
  });

  // It said that no light is connected, to someone whose Hue Bridge had just been paired.
  it.each([
    ["compact", "create", "noArea", "createArea"],
    ["compact", "choose", "noAreaChosen", "chooseArea"],
    ["full", "create", "noArea", "createArea"],
  ] as const)("says in the %s window that a paired bridge lacks an area, and leads to it (%s)", async (uiMode, missing, text, button) => {
    __setMissingHueAreaForTests(missing);
    let goToSection: ReturnType<typeof renderWithShellStores>["navigationActions"]["goToSection"] | undefined;
    await act(async () => {
      goToSection = renderWithShellStores(<SettingsLayout />, {
        hue: { configured: false, reachable: false, probeVerdict: null },
        navigation: { uiMode, activeSection: SECTION_IDS.LIGHTS },
        lights: lightsOf([hueRow("noLights")], [], missing),
        lighting: { lightingMode: { kind: "off" }, localSink: null, bootstrapDone: true },
      }).navigationActions.goToSection;
    });
    expect(screen.getByText(`lights:stage.${text}`)).toBeInTheDocument();
    const press = screen.getByTestId("stage-add-light");
    expect(press).toHaveTextContent(`lights:stage.${button}`);
    press.click();
    expect(goToSection).toHaveBeenCalledWith("devices", "hue");
  });

  it("enables the modes once the bridge answers", async () => {
    await renderCompact({ configured: true, reachable: true, verdict: "reachable" });

    expect(screen.getByTestId("mode-button-ambilight")).toBeEnabled();
    expect(screen.getByTestId("mode-button-solid")).toBeEnabled();
  });
});
