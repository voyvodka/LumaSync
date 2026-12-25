import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_COLOR_CORRECTION, DEFAULT_DARK_THRESHOLD, type ColorCorrectionConfig } from "@/shared/contracts/device";
import type { LightingTuning } from "@/shared/contracts/lightingRuntime";
import type { ShellState } from "@/shared/contracts/shell";
import { invokeFromCommands } from "@/test/mockCommands";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn<typeof invoke>() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && "kelvin" in options ? `${key}:${String(options.kelvin)}` : key,
  }),
}));

const stored: { state: Partial<ShellState> } = { state: {} };
const savedListeners: ((saved: Partial<ShellState>) => void)[] = [];
const update = vi.fn(async (fn: (s: ShellState) => ShellState) => {
  stored.state = fn(stored.state as ShellState);
  return stored.state;
});
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => stored.state,
    update: (fn: (s: ShellState) => ShellState) => update(fn),
    onSaved: (listener: (saved: Partial<ShellState>) => void) => {
      savedListeners.push(listener);
      return () => undefined;
    },
  },
}));

import { ColorCorrectionRow } from "../ColorCorrectionRow";

const warm: ColorCorrectionConfig = { ...DEFAULT_COLOR_CORRECTION, kelvin: 5200 };

/** What the lights were told, in order. */
const told: LightingTuning[] = [];

describe("ColorCorrectionRow", () => {
  beforeEach(() => {
    told.length = 0;
    vi.mocked(invoke).mockImplementation(
      invokeFromCommands({
        retune_lighting: ({ tuning }) => {
          told.push(tuning);
          return { status: { code: "RETUNE_APPLIED", message: "", details: null } };
        },
      }),
    );
    stored.state = {};
    savedListeners.length = 0;
    update.mockClear();
  });

  // Nothing is shown before the store answers, so no default slides to the real value.
  it("opens on the stored correction", async () => {
    stored.state = { colorCorrection: warm };
    render(<ColorCorrectionRow />);
    expect(screen.getByTestId("strip-color-value")).toHaveTextContent("");
    await waitFor(() =>
      expect(screen.getByTestId("strip-color-value")).toHaveTextContent("device:strip.color.summary:5200"),
    );
  });

  it("reads Default when nothing was changed", async () => {
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-value")).toHaveTextContent("device:strip.color.default"));
  });

  it("saves an edit after the drag settles, and can put it back", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stored.state = { colorCorrection: warm };
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-edit")).toBeEnabled());
    fireEvent.click(screen.getByTestId("strip-color-edit"));
    const saturation = screen.getByTestId("strip-color-saturation");
    fireEvent.change(saturation, { target: { value: "1.5" } });
    expect(update).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(stored.state.colorCorrection?.saturation).toBe(1.5);

    fireEvent.click(screen.getByTestId("strip-color-reset"));
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(stored.state.colorCorrection).toEqual(DEFAULT_COLOR_CORRECTION);
    expect(screen.getByTestId("strip-color-reset")).toBeDisabled();
    vi.useRealTimers();
  });

  // A default filled in for drawing and then saved would hold for good, whatever the default becomes.
  it("saves the fields that were stored and the one that moved, and no default beside them", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stored.state = { colorCorrection: { ...warm, tint: 0.5 } };
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-edit")).toBeEnabled());
    fireEvent.click(screen.getByTestId("strip-color-edit"));
    fireEvent.change(screen.getByTestId("strip-color-kelvin"), { target: { value: "4000" } });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(stored.state.colorCorrection).toEqual({ ...warm, kelvin: 4000, tint: 0.5 });

    fireEvent.click(screen.getByTestId("strip-color-reset"));
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(stored.state.colorCorrection).toEqual(DEFAULT_COLOR_CORRECTION);
    vi.useRealTimers();
  });

  it("does not call a correction with only a tint the default", async () => {
    stored.state = { colorCorrection: { ...DEFAULT_COLOR_CORRECTION, tint: 0.5 } };
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-value")).toHaveTextContent("device:strip.color.summary"));
  });

  it("still saves an edit made just before the page is left", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stored.state = { colorCorrection: warm };
    const view = render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-edit")).toBeEnabled());
    fireEvent.click(screen.getByTestId("strip-color-edit"));
    fireEvent.change(screen.getByTestId("strip-color-saturation"), { target: { value: "1.25" } });
    view.unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(stored.state.colorCorrection?.saturation).toBe(1.25);
    vi.useRealTimers();
  });

  it("lets the lights follow a drag, and saves only what it rests on", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stored.state = { colorCorrection: warm };
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-edit")).toBeEnabled());
    fireEvent.click(screen.getByTestId("strip-color-edit"));
    const tint = screen.getByTestId("strip-color-tint");
    for (const value of ["10", "25", "40"]) {
      fireEvent.change(tint, { target: { value } });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    }
    expect(told.map((tuning) => tuning.colorCorrection)).toEqual([0.1, 0.25, 0.4].map((t) => ({ ...warm, tint: t })));
    expect(update).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(update).toHaveBeenCalledTimes(1);
    expect(stored.state.colorCorrection).toEqual({ ...warm, tint: 0.4 });
    expect(told).toHaveLength(3);
    vi.useRealTimers();
  });

  it("says which way the tint goes, and where the light goes out", async () => {
    stored.state = { colorCorrection: { ...warm, tint: -0.4, darkThreshold: 8 } };
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-edit")).toBeEnabled());
    expect(screen.getByTestId("strip-color-value")).toHaveTextContent(
      "device:strip.color.summary:5200 · lights:led.colorCorrection.tintSummary · lights:led.colorCorrection.darkSummary",
    );
    fireEvent.click(screen.getByTestId("strip-color-edit"));
    expect(screen.getByTestId("strip-color-tint")).toHaveValue("-40");
    expect(screen.getByText("−40")).toBeInTheDocument();
    expect(screen.getByText("lights:led.colorCorrection.darkOff")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("strip-color-dark"), { target: { value: "0" } });
    expect(screen.getByText("lights:led.colorCorrection.darkKept")).toBeInTheDocument();
    // 0 is a choice of its own beside the default, and "off below 0 %" would say nothing.
    expect(screen.getByTestId("strip-color-value")).toHaveTextContent("lights:led.colorCorrection.darkKeptSummary");
  });

  it("says nothing of dark areas that go out where they do for everybody", async () => {
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-edit")).toBeEnabled());
    fireEvent.click(screen.getByTestId("strip-color-edit"));
    expect(screen.getByTestId("strip-color-dark")).toHaveValue(String(DEFAULT_DARK_THRESHOLD));
    expect(screen.getByTestId("strip-color-value")).toHaveTextContent("device:strip.color.default");
    expect(screen.getByTestId("strip-color-reset")).toBeDisabled();
  });

  it("keeps gamma behind Advanced", async () => {
    stored.state = { colorCorrection: { ...warm, gammaB: 1.8 } };
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-edit")).toBeEnabled());
    fireEvent.click(screen.getByTestId("strip-color-edit"));
    expect(screen.queryByTestId("strip-color-gammaB")).toBeNull();
    fireEvent.click(screen.getByTestId("strip-color-advanced"));
    expect(screen.getByTestId("strip-color-gammaB")).toHaveValue("1.8");
    expect(screen.queryByTestId("strip-color-tint")).toBeNull();
    fireEvent.click(screen.getByTestId("strip-color-advanced"));
    expect(screen.getByTestId("strip-color-tint")).toBeInTheDocument();
  });

  it("does not put the slider back when an older write's echo arrives", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stored.state = { colorCorrection: warm };
    render(<ColorCorrectionRow />);
    await waitFor(() => expect(screen.getByTestId("strip-color-edit")).toBeEnabled());
    fireEvent.click(screen.getByTestId("strip-color-edit"));
    fireEvent.change(screen.getByTestId("strip-color-saturation"), { target: { value: "1.5" } });
    act(() => {
      for (const listener of savedListeners) listener({ colorCorrection: warm });
    });
    expect(screen.getByTestId("strip-color-saturation")).toHaveValue("1.5");
    vi.useRealTimers();
  });
});
