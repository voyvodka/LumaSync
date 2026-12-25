// While a test picture has the lights the app does not go on saying the user's mode is on: no mode and
// no scene is marked, and a card in the stage's place names the picture and stops it.

import { act, cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { adoptPreviewSession } from "@/features/preview/state/previewSessionStore";
import type * as previewApiModule from "@/features/preview/previewApi";
import { SettingsLayout } from "@/features/settings/SettingsLayout";
import type { PreviewSession } from "@/shared/contracts/preview";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { LIGHTING_MODE_KIND, type LightingModeConfig } from "@/shared/contracts/mode";
import { renderWithShellStores } from "@/test/shellProviders";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en" }, t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => Promise.resolve({}), save: () => Promise.resolve(), onSaved: () => () => {} },
}));

const stopPreviewScene = vi.fn<typeof previewApiModule.stopPreviewScene>();
vi.mock("@/features/preview/previewApi", async (original) => ({
  ...(await original<typeof previewApiModule>()),
  stopPreviewScene: () => stopPreviewScene(),
}));

const SPIRAL: PreviewSession = {
  state: "scene",
  displayId: "display-1",
  bar: { open: true, opensUp: false, side: "center", narrow: false },
  ledsHeldForCapture: false,
  lights: { strip: "lit", hue: "lit" },
  scene: "spiral",
  sceneBrightness: 0.6,
  sceneBlackBorders: false,
};
const WARM: LightingModeConfig = { kind: "solid", solid: { r: 255, g: 180, b: 107, brightness: 0.55, kelvin: 2700 } };

async function show(uiMode: "compact" | "full") {
  const changeMode = vi.fn<(next: LightingModeConfig) => void>();
  await act(async () => {
    renderWithShellStores(<SettingsLayout />, {
      hue: { configured: true, reachable: true, probeVerdict: "reachable" },
      navigation: { uiMode, activeSection: SECTION_IDS.LIGHTS },
      lighting: { lightingMode: WARM, outputTargets: ["hue"], localSink: null, bootstrapDone: true },
      lightingActions: { changeMode },
    });
  });
  return changeMode;
}

const marked = () => screen.getAllByRole("radio").filter((radio) => radio.getAttribute("aria-checked") === "true");

afterEach(() => {
  cleanup();
  act(() => adoptPreviewSession({ state: "closed" }));
});

describe.each(["compact", "full"] as const)("a test picture in the %s window", (uiMode) => {
  it("marks no mode and no scene, and says what the lights show", async () => {
    await show(uiMode);
    expect(marked().length).toBeGreaterThan(1);

    act(() => adoptPreviewSession(SPIRAL));

    expect(marked()).toEqual([]);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(within(screen.getByTestId("picture-card")).getByRole("status")).toHaveTextContent("preview:pictures.names.spiral");
    // The lights are on: the power button turns them off.
    expect(screen.getByRole("switch", { name: "lights:power.label" })).toBeChecked();
  });

  it("stops it from the card, and the focus goes to the mode that is back", async () => {
    stopPreviewScene.mockImplementation(async () => {
      act(() => adoptPreviewSession({ state: "closed" }));
      return { session: { state: "closed" }, status: { code: "PREVIEW_SCENE_STOPPED", message: "", details: null } };
    });
    const user = userEvent.setup();
    await show(uiMode);
    act(() => adoptPreviewSession(SPIRAL));

    await user.click(screen.getByRole("button", { name: "preview:pictures.stopPlaying" }));

    expect(stopPreviewScene).toHaveBeenCalled();
    expect(screen.queryByTestId("picture-card")).toBeNull();
    await vi.waitFor(() => expect(screen.getByTestId("mode-button-solid")).toHaveFocus());
  });

  // That it ends the picture is `useLightingModeOrchestrator.test.ts`'s to show.
  it("hands on a press on the mode it interrupted", async () => {
    const user = userEvent.setup();
    const changeMode = await show(uiMode);
    act(() => adoptPreviewSession(SPIRAL));

    await user.click(screen.getByTestId("mode-button-solid"));

    expect(changeMode).toHaveBeenCalledWith(expect.objectContaining({ kind: LIGHTING_MODE_KIND.SOLID }));
  });
});
