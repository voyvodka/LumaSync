import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LightingSmoothingPreset } from "@/shared/contracts/lighting";
import type { AmbilightPayload } from "@/shared/contracts/mode";

const setPreference = vi.hoisted(() => vi.fn<(key: string, value: unknown) => Promise<void>>(async () => {}));
vi.mock("@/features/persistence/preferences", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/persistence/preferences")>()),
  setPreference,
}));
/** As it is while the setting can be saved. */
const saves = async (key: string, value: unknown) => {
  if (key === "lightingIntensityPreset") act(() => __setPreferenceForTests(key, value as LightingSmoothingPreset));
};
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { renderWithShellStores } from "@/test/shellProviders";
import { __resetPreferencesForTests, __setPreferenceForTests } from "@/features/persistence/preferences";
import { AmbilightStage } from "../AmbilightStage";

const ambilight: AmbilightPayload = { brightness: 0.8, saturation: 1.2, blackBorderDetection: false };

function renderStage(props: Partial<Parameters<typeof AmbilightStage>[0]> = {}) {
  const onChange = vi.fn<(next: AmbilightPayload) => void>();
  render(<AmbilightStage ambilight={ambilight} onChange={onChange} {...props} />);
  return onChange;
}

beforeEach(() => {
  setPreference.mockReset().mockImplementation(saves);
  __resetPreferencesForTests();
  __setPreferenceForTests("lightingIntensityPreset", "intense");
});

describe("AmbilightStage", () => {
  // Read at boot: the stage opens on the stored choice, not a default that slides over.
  it("opens on the stored values and the stored smoothing", () => {
    renderStage();
    expect(screen.getByTestId("ambilight-brightness")).toHaveValue("80");
    expect(screen.getByTestId("ambilight-saturation")).toHaveValue("120");
    expect(screen.getByTestId("smoothing-intense")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("ambilight-black-border")).not.toBeChecked();
  });

  it("folds the link note away with its words, out of reach", () => {
    const stage = (linkNote: string | null) => <AmbilightStage ambilight={ambilight} onChange={() => {}} linkNote={linkNote} />;
    const { rerender } = render(stage("Link holds it back"));
    expect(screen.getByRole("status")).toHaveTextContent("Link holds it back");

    rerender(stage(null));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("Link holds it back").closest("[inert]")).not.toBeNull();
  });

  it("sends brightness and saturation as fractions, keeping the rest", () => {
    const onChange = renderStage();
    fireEvent.change(screen.getByTestId("ambilight-brightness"), { target: { value: "40" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...ambilight, brightness: 0.4 });
    fireEvent.change(screen.getByTestId("ambilight-saturation"), { target: { value: "150" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...ambilight, saturation: 1.5 });
  });

  // Left out by who saved it before there was one: no delay.
  it("holds the lights back by what is asked, and by nothing until then", () => {
    const onChange = renderStage();
    expect(screen.getByTestId("ambilight-delay")).toHaveValue("0");
    fireEvent.change(screen.getByTestId("ambilight-delay"), { target: { value: "120" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...ambilight, outputDelayMs: 120 });
  });

  it("stores a smoothing choice as the preference, and the black-bar switch on the payload", () => {
    const onChange = renderStage();
    fireEvent.click(screen.getByTestId("smoothing-subtle"));
    expect(setPreference).toHaveBeenCalledWith("lightingIntensityPreset", "subtle");
    fireEvent.click(screen.getByTestId("ambilight-black-border"));
    expect(onChange).toHaveBeenLastCalledWith({ ...ambilight, blackBorderDetection: true });
  });

  describe("under the light of an app", () => {
    const film: AmbilightPayload = { ...ambilight, lightingSmoothingPreset: "subtle" };
    const over = (forApp: boolean) => {
      const onChange = vi.fn<(next: AmbilightPayload) => void>();
      const lighting = { forApp, lightingMode: { kind: "ambilight", ambilight: film } as const };
      return { onChange, ...renderWithShellStores(<AmbilightStage ambilight={film} onChange={onChange} />, { lighting }) };
    };
    const response = () => screen.getAllByRole("radio").find((radio) => radio.getAttribute("aria-checked") === "true")?.dataset.testid;

    it("shows the response that runs, and the saved one again once the app is closed", () => {
      const { setLighting } = over(true);
      expect(response()).toBe("smoothing-subtle");
      setLighting({ forApp: false });
      expect(response()).toBe("smoothing-intense");
    });

    it("lets go of a press once the app is closed, though the saved response is the one it was made over", async () => {
      __setPreferenceForTests("lightingIntensityPreset", "subtle");
      const { setLighting } = over(true);
      await act(async () => fireEvent.click(screen.getByTestId("smoothing-intense")));
      expect(response()).toBe("smoothing-intense");
      // The windows are told the saved one again as the light ends.
      act(() => __setPreferenceForTests("lightingIntensityPreset", "subtle"));
      setLighting({ forApp: false });
      expect(response()).toBe("smoothing-subtle");
    });

    it("follows the run after a press, back to the response it was made over too", () => {
      const { setLighting, rerenderUi } = over(true);
      const runsAt = (lightingSmoothingPreset: LightingSmoothingPreset) => {
        const next = { ...film, lightingSmoothingPreset };
        setLighting({ lightingMode: { kind: "ambilight", ambilight: next } });
        rerenderUi(<AmbilightStage ambilight={next} onChange={() => {}} />);
      };
      fireEvent.click(screen.getByTestId("smoothing-intense"));
      runsAt("intense");
      expect(response()).toBe("smoothing-intense");
      runsAt("subtle");
      expect(response()).toBe("smoothing-subtle");
    });

    it("shows what runs where the press could not be kept", async () => {
      setPreference.mockImplementation(async () => {});
      over(true);
      await act(async () => fireEvent.click(screen.getByTestId("smoothing-moderate")));
      expect(response()).toBe("smoothing-subtle");
    });

    it("shows a press at once, and sends it with the next nudge", () => {
      const { onChange } = over(true);
      fireEvent.click(screen.getByTestId("smoothing-moderate"));
      expect(setPreference).toHaveBeenCalledWith("lightingIntensityPreset", "moderate");
      expect(response()).toBe("smoothing-moderate");
      fireEvent.change(screen.getByTestId("ambilight-brightness"), { target: { value: "40" } });
      expect(onChange).toHaveBeenLastCalledWith({ ...film, brightness: 0.4, lightingSmoothingPreset: "moderate" });
    });
  });

  // A scene brings its response with it, and can bring back the one a press was made over.
  it("follows the setting, whoever moves it after a press", async () => {
    const { rerender } = render(<AmbilightStage ambilight={ambilight} onChange={() => {}} />);
    const chosen = () => screen.getAllByRole("radio").find((radio) => radio.getAttribute("aria-checked") === "true")?.dataset.testid;
    act(() => __setPreferenceForTests("lightingIntensityPreset", "subtle"));
    await act(async () => fireEvent.click(screen.getByTestId("smoothing-intense")));
    expect(chosen()).toBe("smoothing-intense");
    act(() => __setPreferenceForTests("lightingIntensityPreset", "subtle"));
    rerender(<AmbilightStage ambilight={ambilight} onChange={() => {}} />);
    expect(chosen()).toBe("smoothing-subtle");
  });

  it("shows the setting that stays where a press could not be saved", async () => {
    setPreference.mockImplementation(async () => {});
    renderStage();
    await act(async () => fireEvent.click(screen.getByTestId("smoothing-subtle")));
    expect(screen.getByTestId("smoothing-intense")).toHaveAttribute("aria-checked", "true");
  });

  it("compact keeps brightness and smoothing only", () => {
    renderStage({ dense: true });
    expect(screen.getByTestId("ambilight-brightness")).toBeInTheDocument();
    expect(screen.getByTestId("smoothing-moderate")).toBeInTheDocument();
    expect(screen.queryByTestId("ambilight-saturation")).toBeNull();
    expect(screen.queryByTestId("ambilight-delay")).toBeNull();
    expect(screen.queryByTestId("ambilight-black-border")).toBeNull();
  });

  it("says what holds the link back", () => {
    renderStage({ linkNote: "30 fps at most" });
    expect(screen.getByText("30 fps at most")).toBeInTheDocument();
  });
});
