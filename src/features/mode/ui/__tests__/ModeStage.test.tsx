import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setSceneEdit } from "@/features/scenes/state/scenesStore";
import type { LightingModeConfig } from "@/shared/contracts/mode";

import { renderWithShellStores } from "@/test/shellProviders";

import { ModeStage } from "../ModeStage";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const WAVE: LightingModeConfig = { kind: "effect", effect: { id: "wave", speed: 0.5, brightness: 1 } };

function renderStage(dense = false) {
  render(
    <ModeStage
      mode={WAVE}
      dense={dense}
      disabled={false}
      onModeChange={() => {}}
      lastLit="effect"
    />,
  );
}

const galleryBox = () => screen.getByRole("radiogroup", { name: "lights:effect.label" }).parentElement!;

afterEach(() => {
  cleanup();
  setSceneEdit(null);
});

describe("ModeStage while a scene is edited", () => {
  it("folds the effect gallery to one row, so the settings being shaped sit near the top", () => {
    renderStage();
    expect(galleryBox()).not.toHaveAttribute("data-row");
    act(() => setSceneEdit({ sceneId: null, name: "", before: { mode: WAVE, smoothing: "moderate", forApp: false } }));
    expect(galleryBox()).toHaveAttribute("data-row");
    act(() => setSceneEdit(null));
    expect(galleryBox()).not.toHaveAttribute("data-row");
  });

  it("leaves the compact window's picker as it is", () => {
    setSceneEdit({ sceneId: null, name: "", before: { mode: WAVE, smoothing: "moderate", forApp: false } });
    renderStage(true);
    expect(screen.getByTestId("effect-picker")).toBeInTheDocument();
    expect(screen.queryByTestId("effect-wave")).toBeNull();
  });
});

describe("ModeStage under the light of an app", () => {
  it.each([false, true])("says that the light and its changes are for the app alone (compact: %s)", (dense) => {
    const { setLighting } = renderWithShellStores(
      <ModeStage mode={WAVE} dense={dense} disabled={false} onModeChange={() => {}} lastLit="effect" />,
      { lighting: { lightingMode: WAVE, forApp: true } },
    );
    expect(screen.getByTestId("stage-for-app").closest("[inert]")).toBeNull();
    setLighting({ forApp: false });
    expect(screen.getByTestId("stage-for-app").closest("[inert]")).not.toBeNull();
  });

  it("says nothing while a scene is edited, which Save keeps", () => {
    renderWithShellStores(
      <ModeStage mode={WAVE} disabled={false} onModeChange={() => {}} lastLit="effect" />,
      { lighting: { lightingMode: WAVE, forApp: true } },
    );
    act(() => setSceneEdit({ sceneId: null, name: "", before: { mode: WAVE, smoothing: "moderate", forApp: true } }));
    expect(screen.getByTestId("stage-for-app").closest("[inert]")).not.toBeNull();
    act(() => setSceneEdit(null));
    expect(screen.getByTestId("stage-for-app").closest("[inert]")).toBeNull();
  });

  it("says nothing where the app's light is no light", () => {
    const off: LightingModeConfig = { kind: "off" };
    renderWithShellStores(
      <ModeStage mode={off} disabled={false} onModeChange={() => {}} lastLit="effect" />,
      { lighting: { lightingMode: off, forApp: true } },
    );
    expect(screen.queryByTestId("stage-for-app")).toBeNull();
  });
});

// Off leaves the stage standing, dimmed, with a step of the drag before it still waiting.
it("sends no colour once the lights are off", () => {
  vi.useFakeTimers();
  const onModeChange = vi.fn<(next: LightingModeConfig) => void>();
  const solid = { r: 255, g: 0, b: 0, brightness: 1 };
  const view = render(<ModeStage mode={{ kind: "solid", solid }} onModeChange={onModeChange} lastLit="solid" />);
  const dim = (value: string) => fireEvent.change(screen.getByTestId("solid-brightness"), { target: { value } });
  dim("80");
  dim("60");
  view.rerender(<ModeStage mode={{ kind: "off", solid }} onModeChange={onModeChange} lastLit="solid" />);
  act(() => void vi.runAllTimers());
  expect(onModeChange).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});
