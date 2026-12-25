import { renderHook, waitFor } from "@testing-library/react";
import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { i18next } from "@/features/i18n/i18n";
import { shellStore } from "@/features/persistence/shellStore";
import { suggestedScene, withoutScene, withSceneMovedTo } from "@/features/scenes/model/sceneLibrary";
import { __resetScenesForTests, editScenes } from "@/features/scenes/state/scenesStore";
import type { ShellState, TrayLabels, TrayScene } from "@/shared/contracts/shell";

import { trayStatusLabel, useTrayIntegration } from "../useTrayIntegration";

const updateTrayLabelsMock = vi.fn<(labels: TrayLabels) => Promise<void>>();
const updateTrayScenesMock = vi.fn<(scenes: readonly TrayScene[]) => Promise<void>>();

vi.mock("@/features/tray/trayApi", () => ({
  updateTrayLabels: (labels: TrayLabels) => updateTrayLabelsMock(labels),
  updateTrayScenes: (scenes: readonly TrayScene[]) => updateTrayScenesMock(scenes),
}));

const keyT = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}(${Object.values(options).join("|")})` : key) as unknown as TFunction;

vi.mock("../windowLifecycle", () => ({
  loadShellState: () => Promise.resolve({}),
  saveShellState: () => Promise.resolve(),
}));

describe("useTrayIntegration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateTrayLabelsMock.mockResolvedValue(undefined);
    updateTrayScenesMock.mockResolvedValue(undefined);
    __resetScenesForTests();
  });

  // The line used to read a hardcoded, untranslated "● Idle" whatever ran.
  it("pushes the status line again whenever the mode or its outputs change", async () => {
    const view = renderHook((props: Parameters<typeof useTrayIntegration>[0]) => useTrayIntegration(props), {
      initialProps: { status: { mode: "off", outputs: [] } },
    });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(1));

    view.rerender({ status: { mode: "off", outputs: [] } });
    expect(updateTrayLabelsMock).toHaveBeenCalledTimes(1);

    view.rerender({ status: { mode: "ambilight", outputs: ["usb", "hue"] } });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(2));
    expect(Object.keys(updateTrayLabelsMock.mock.calls[1][0])).toContain("status");

    view.rerender({ status: { mode: "ambilight", outputs: ["usb", "hue"], forApp: true } });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(3));
  });

  // The tray greys what the window's mode buttons grey, so a tray press can
  // never reach a mode the window would not have offered.
  it("pushes the window's mode locks with the labels, and again when they change", async () => {
    const view = renderHook((props: Parameters<typeof useTrayIntegration>[0]) => useTrayIntegration(props), {
      initialProps: {
        status: { mode: "off", outputs: [] },
        lockedModes: ["ambilight", "solid"],
      } as Parameters<typeof useTrayIntegration>[0],
    });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(1));
    const first = updateTrayLabelsMock.mock.calls[0][0];
    expect(first.lockedModes).toEqual(["ambilight", "solid"]);
    expect(Object.keys(first.texts)).toEqual(expect.arrayContaining(["turnOff", "turnOn", "ambilight", "solidColor"]));

    view.rerender({ status: { mode: "off", outputs: [] }, lockedModes: [] });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(2));
    expect(updateTrayLabelsMock.mock.calls[1][0].lockedModes).toEqual([]);
  });

  const pushedNames = () => updateTrayScenesMock.mock.lastCall?.[0].map(({ id }) => id);

  it("hands the tray every edit, new order and deletion of the scenes", async () => {
    __resetScenesForTests([suggestedScene("movie", "a"), suggestedScene("ocean", "b")]);
    const view = renderHook(() => useTrayIntegration({}));
    expect(pushedNames()).toEqual(["a", "b"]);

    void editScenes((scenes) => withSceneMovedTo(scenes, "b", 0)).catch(() => {});
    expect(pushedNames()).toEqual(["b", "a"]);
    void editScenes((scenes) => withoutScene(scenes, "a")).catch(() => {});
    expect(pushedNames()).toEqual(["b"]);

    view.unmount();
    const pushes = updateTrayScenesMock.mock.calls.length;
    __resetScenesForTests([suggestedScene("movie", "a")]);
    expect(updateTrayScenesMock).toHaveBeenCalledTimes(pushes);
  });

  // The list a fresh install starts with stands in until the stored one is read: pushed, it would
  // have taken the place of the scenes the tray had kept.
  it("says nothing of the scenes before the stored ones are read", async () => {
    let answer: (state: Partial<ShellState>) => void = () => {};
    vi.spyOn(shellStore, "load").mockReturnValue(
      new Promise((resolve) => {
        answer = (state) => resolve(state as ShellState);
      }),
    );
    renderHook(() => useTrayIntegration({}));
    expect(updateTrayScenesMock).not.toHaveBeenCalled();

    answer({ scenes: [suggestedScene("ocean", "own")] });
    await waitFor(() => expect(pushedNames()).toEqual(["own"]));
    expect(updateTrayScenesMock).toHaveBeenCalledOnce();
  });

  it("hands over the words and the names again in another language", async () => {
    __resetScenesForTests([suggestedScene("movie", "a")]);
    renderHook(() => useTrayIntegration({ status: { mode: "off", outputs: [] } }));
    const [labels, scenes] = [updateTrayLabelsMock.mock.calls.length, updateTrayScenesMock.mock.calls.length];

    i18next.emit("languageChanged", "tr");

    expect(updateTrayLabelsMock).toHaveBeenCalledTimes(labels + 1);
    expect(updateTrayScenesMock).toHaveBeenCalledTimes(scenes + 1);
  });

  it("logs a push the tray refused instead of leaving it unhandled", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    updateTrayLabelsMock.mockRejectedValue(new Error("tray gone"));
    renderHook(() => useTrayIntegration({ status: { mode: "solid", outputs: ["wled"] } }));
    await waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("[LumaSync]"), expect.any(Error)),
    );
    consoleError.mockRestore();
  });

  // "Show LEDs on Screen" runs in Rust; the window only says whether there is a light for it.
  it("says whether there is a light to show, and again when that changes", async () => {
    const view = renderHook((props: Parameters<typeof useTrayIntegration>[0]) => useTrayIntegration(props), {
      initialProps: { status: { mode: "off", outputs: [] }, previewAvailable: false } as Parameters<typeof useTrayIntegration>[0],
    });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(1));
    expect(updateTrayLabelsMock.mock.calls[0][0].previewAvailable).toBe(false);

    view.rerender({ status: { mode: "off", outputs: [] }, previewAvailable: true });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(2));
    expect(updateTrayLabelsMock.mock.calls[1][0].previewAvailable).toBe(true);
  });
});

describe("trayStatusLabel", () => {
  it("says the lights are off when they are", () => {
    expect(trayStatusLabel({ mode: "off", outputs: ["usb"] }, keyT)).toBe("tray:status.off");
  });

  it("names the running mode and every output it reaches, WLED as WLED", () => {
    expect(trayStatusLabel({ mode: "ambilight", outputs: ["wled", "hue"] }, keyT)).toBe(
      "tray:status.running(common:mode.options.ambilight|common:hotplug.wledLabel + common:hotplug.targetLabel.hue)",
    );
  });

  it("says that an app's light is for that app", () => {
    expect(trayStatusLabel({ mode: "ambilight", outputs: ["usb"], forApp: true }, keyT)).toBe(
      "tray:status.forApp(common:mode.options.ambilight|common:hotplug.targetLabel.usb)",
    );
    expect(trayStatusLabel({ mode: "ambilight", outputs: [], forApp: true }, keyT)).toBe(
      "tray:status.forAppNoOutputs(common:mode.options.ambilight)",
    );
    expect(trayStatusLabel({ mode: "off", outputs: [], forApp: true }, keyT)).toBe("tray:status.off");
  });

  it("names the mode alone when nothing is reached", () => {
    expect(trayStatusLabel({ mode: "solid", outputs: [] }, keyT)).toBe(
      "tray:status.runningNoOutputs(common:mode.options.solid)",
    );
  });
});
