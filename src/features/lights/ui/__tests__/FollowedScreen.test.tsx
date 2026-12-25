import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as calibrationApi from "@/features/calibration/calibrationApi";
import { CAPTURE_DISPLAY_STATE, CHOOSE_CAPTURE_DISPLAY_STATUS, type DisplayInfo, type DisplaySnapshot } from "@/shared/contracts/display";
import { displaySnapshot } from "@/test/displays";

const world = vi.hoisted(() => ({
  displays: [] as DisplayInfo[],
  chosen: null as string | null,
  revision: 1,
  announce: null as ((snapshot: DisplaySnapshot) => void) | null,
}));
const choose = vi.hoisted(() => vi.fn<typeof calibrationApi.chooseCaptureDisplay>());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: { n?: number }) => (options?.n ? `${key} ${options.n}` : key) }),
}));
vi.mock("@/features/calibration/calibrationApi", () => ({ getDisplays: async () => answer(), chooseCaptureDisplay: choose }));
vi.mock("@/features/calibration/displayEventsApi", () => ({
  listenDisplaysChanged: async (handler: (snapshot: DisplaySnapshot) => void) => {
    world.announce = handler;
    return () => {};
  },
}));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: async () => ({}) } }));

import { __resetLedSetupSourceForTests } from "@/features/calibration/state/ledSetupSource";
import { useCapturedDisplays } from "@/features/calibration/state/useCapturedDisplays";
import { FollowedScreen, hasScreenChoice } from "../FollowedScreen";

const display = (id: string, label: string, isPrimary = false): DisplayInfo => ({
  id, label, isPrimary, builtIn: false, width: 2560, height: 1440, x: 0, y: 0, scaleFactor: 1,
});

const answer = () => displaySnapshot(world.displays, world.chosen, world.revision);

/** As the outputs mount it: only with something to choose. */
function Foot() {
  const captured = useCapturedDisplays();
  return hasScreenChoice(captured) ? <FollowedScreen captured={captured} /> : null;
}

async function renderRow() {
  const view = render(<Foot />);
  await act(async () => {});
  return view;
}

beforeEach(() => {
  __resetLedSetupSourceForTests();
  choose.mockReset().mockImplementation(async (displayId) => {
    world.chosen = displayId;
    world.revision += 1;
    world.announce?.(answer());
    return { status: { code: CHOOSE_CAPTURE_DISPLAY_STATUS.SAVED, message: "", details: null }, snapshot: answer() };
  });
  world.displays = [display("left", "DELL"), display("main", "Studio Display", true)];
  world.chosen = null;
  world.revision = 1;
});

describe("FollowedScreen", () => {
  it("shows the followed screen, and another one once Rust says it is saved", async () => {
    world.chosen = "left";
    await renderRow();
    expect(screen.getByTestId("captured-display")).toHaveTextContent("DELL");

    fireEvent.click(screen.getByTestId("captured-display"));
    fireEvent.click(screen.getByRole("option", { name: /Studio Display/ }));
    await waitFor(() => expect(choose).toHaveBeenCalledExactlyOnceWith("main"));
    await waitFor(() => expect(screen.getByTestId("captured-display")).toHaveTextContent("Studio Display"));
  });

  it("stays on the followed screen when the choice could not be saved", async () => {
    world.chosen = "left";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    choose.mockReset().mockRejectedValue("SHELL_STATE_WRITE_FAILED: disk full");
    await renderRow();
    fireEvent.click(screen.getByTestId("captured-display"));
    fireEvent.click(screen.getByRole("option", { name: /Studio Display/ }));
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(screen.getByTestId("captured-display")).toHaveTextContent("DELL");
    error.mockRestore();
  });

  // Rust captures the main display when the saved one is unplugged.
  it("reads the main screen when none is saved, or the saved one is gone", async () => {
    world.chosen = "unplugged";
    await renderRow();
    expect(screen.getByTestId("captured-display")).toHaveTextContent("Studio Display");
  });

  it("reads the screens again when the window is back in front", async () => {
    world.displays = [display("main", "Studio Display", true)];
    await renderRow();
    expect(screen.queryByTestId("captured-display")).toBeNull();

    world.displays = [display("tv", "TV"), display("main", "Studio Display", true)];
    world.chosen = "tv";
    world.revision += 1;
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(screen.getByTestId("captured-display")).toHaveTextContent("TV");

    // Unplugged again: with one screen left there is nothing to choose.
    world.displays = [display("main", "Studio Display", true)];
    world.revision += 1;
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(screen.queryByTestId("captured-display")).toBeNull();
  });

  it("goes back to following the main screen", async () => {
    world.chosen = "left";
    await renderRow();
    fireEvent.click(screen.getByTestId("captured-display"));
    fireEvent.click(screen.getByRole("option", { name: "calibration:setup.displayFollowMain" }));
    await waitFor(() => expect(choose).toHaveBeenCalledExactlyOnceWith(null));

    fireEvent.click(screen.getByTestId("captured-display"));
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("calibration:setup.displayFollowMain");
  });

  it("keeps naming a chosen screen that is not connected, and offers the others", async () => {
    await renderRow();
    const seen = answer();
    const capture = { ...seen.capture, displayId: null, state: CAPTURE_DISPLAY_STATE.MISSING, name: "TV", width: 3840, height: 2160 };
    await act(async () => world.announce?.({ ...seen, revision: 2, capture }));
    expect(screen.getByTestId("captured-display")).toHaveTextContent("TVcalibration:setup.displayMissing");
    fireEvent.click(screen.getByTestId("captured-display"));
    expect(screen.getAllByRole("option")).toHaveLength(seen.displays.length + 1);
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
  });

  it("is not there with one screen", async () => {
    world.displays = [display("main", "Studio Display", true)];
    const { container } = await renderRow();
    expect(container).toBeEmptyDOMElement();
  });
});
