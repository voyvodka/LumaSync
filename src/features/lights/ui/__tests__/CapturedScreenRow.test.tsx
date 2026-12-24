import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DisplayInfo } from "@/shared/contracts/display";
import type { ShellState } from "@/shared/contracts/shell";

const world = vi.hoisted(() => ({ displays: [] as DisplayInfo[], stored: {} as Partial<ShellState> }));
const save = vi.hoisted(() => vi.fn<(partial: Partial<ShellState>) => Promise<void>>(async () => {}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: { n?: number }) => (options?.n ? `${key} ${options.n}` : key) }),
}));
vi.mock("@/features/calibration/calibrationApi", () => ({ listDisplays: async () => world.displays }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: async () => world.stored, save, onSaved: () => () => {} },
}));

import { __resetLedSetupSourceForTests } from "@/features/calibration/state/ledSetupSource";
import { CapturedScreenRow } from "../CapturedScreenRow";

const display = (id: string, label: string, isPrimary = false): DisplayInfo => ({
  id, label, isPrimary, width: 2560, height: 1440, x: 0, y: 0, scaleFactor: 1,
});

async function renderRow() {
  const view = render(<CapturedScreenRow />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  __resetLedSetupSourceForTests();
  save.mockClear();
  world.displays = [display("left", "DELL"), display("main", "Studio Display", true)];
  world.stored = {};
});

describe("CapturedScreenRow", () => {
  it("shows the captured screen and saves another one", async () => {
    world.stored = { selectedDisplayId: "left" };
    await renderRow();
    expect(screen.getByTestId("captured-display")).toHaveTextContent("DELL");

    fireEvent.click(screen.getByTestId("captured-display"));
    fireEvent.click(screen.getByRole("option", { name: /Studio Display/ }));
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith({ selectedDisplayId: "main" }));
  });

  // Rust captures the main display when the saved one is unplugged.
  it("reads the main screen when none is saved, or the saved one is gone", async () => {
    world.stored = { selectedDisplayId: "unplugged" };
    await renderRow();
    expect(screen.getByTestId("captured-display")).toHaveTextContent("Studio Display");
  });

  it("reads the screens again when the window is back in front", async () => {
    world.displays = [display("main", "Studio Display", true)];
    await renderRow();
    expect(screen.queryByTestId("captured-display")).toBeNull();

    world.displays = [display("tv", "TV"), display("main", "Studio Display", true)];
    world.stored = { selectedDisplayId: "tv" };
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(screen.getByTestId("captured-display")).toHaveTextContent("TV");

    // Unplugged again: with one screen left there is nothing to choose.
    world.displays = [display("main", "Studio Display", true)];
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(screen.queryByTestId("captured-display")).toBeNull();
  });

  it("is not there with one screen", async () => {
    world.displays = [display("main", "Studio Display", true)];
    const { container } = await renderRow();
    expect(container).toBeEmptyDOMElement();
  });
});
