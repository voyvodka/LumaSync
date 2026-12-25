import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AmbilightPayload } from "@/shared/contracts/mode";

const setPreference = vi.hoisted(() => vi.fn<(key: string, value: unknown) => Promise<void>>(async () => {}));
vi.mock("@/features/persistence/preferences", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/persistence/preferences")>()),
  setPreference,
}));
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
  setPreference.mockClear();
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

    it("shows a press at once, and sends it with the next nudge", () => {
      const { onChange } = over(true);
      fireEvent.click(screen.getByTestId("smoothing-moderate"));
      expect(setPreference).toHaveBeenCalledWith("lightingIntensityPreset", "moderate");
      expect(response()).toBe("smoothing-moderate");
      fireEvent.change(screen.getByTestId("ambilight-brightness"), { target: { value: "40" } });
      expect(onChange).toHaveBeenLastCalledWith({ ...film, brightness: 0.4, lightingSmoothingPreset: "moderate" });
    });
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
