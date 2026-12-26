import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { i18next } from "@/features/i18n/i18n";
import { shellStore } from "@/features/persistence/shellStore";
import { suggestedScene, withoutScene, withSceneMovedTo } from "@/features/scenes/model/sceneLibrary";
import { __resetScenesForTests, editScenes } from "@/features/scenes/state/scenesStore";
import type { ShellState, TrayLabels, TrayScene } from "@/shared/contracts/shell";

import { useTrayIntegration } from "../useTrayIntegration";

const updateTrayLabelsMock = vi.fn<(labels: TrayLabels) => Promise<void>>();
const updateTrayScenesMock = vi.fn<(scenes: readonly TrayScene[]) => Promise<void>>();

vi.mock("@/features/tray/trayApi", () => ({
  updateTrayLabels: (labels: TrayLabels) => updateTrayLabelsMock(labels),
  updateTrayScenes: (scenes: readonly TrayScene[]) => updateTrayScenesMock(scenes),
}));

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

  const naming = { id: "hue", name: null, kind: "hue", brand: "hue", ordinal: null } as const;

  it("says what the windows call each light, and again only for another name", async () => {
    const strips = (second: string | null) => [
      { id: "a", name: null, kind: "usb", brand: "adalight", ordinal: 1 } as const,
      { id: "b", name: second, kind: "usb", brand: "adalight", ordinal: 2 } as const,
      naming,
    ];
    const view = renderHook((props: Parameters<typeof useTrayIntegration>[0]) => useTrayIntegration(props), {
      initialProps: { lights: strips(null) },
    });
    const names = () => Object.keys(updateTrayLabelsMock.mock.lastCall?.[0].lightNames ?? {});
    await waitFor(() => expect(names()).toEqual(["a", "b", "hue"]));

    view.rerender({ lights: strips(null).map((light) => ({ ...light, state: "unplugged" })) });
    expect(updateTrayLabelsMock).toHaveBeenCalledTimes(1);

    view.rerender({ lights: strips("Masa & TV") });
    await waitFor(() => expect(updateTrayLabelsMock.mock.lastCall?.[0].lightNames.b).toBe("Masa & TV"));
  });

  it("calls a light nobody named by its brand", async () => {
    renderHook(() => useTrayIntegration({ lights: [{ id: "bars", name: null, kind: "brand", brand: "govee", ordinal: 2 }] }));
    await waitFor(() => expect(updateTrayLabelsMock.mock.lastCall?.[0].lightNames).toEqual({ bars: "Govee 2" }));
  });

  it("says whose page is on screen, and that it no longer is", async () => {
    const view = renderHook((props: Parameters<typeof useTrayIntegration>[0]) => useTrayIntegration(props), {
      initialProps: { openLight: "hue" } as Parameters<typeof useTrayIntegration>[0],
    });
    await waitFor(() => expect(updateTrayLabelsMock.mock.lastCall?.[0].openLight).toBe("hue"));
    view.rerender({ openLight: null });
    await waitFor(() => expect(updateTrayLabelsMock.mock.lastCall?.[0].openLight).toBeNull());
  });

  // The tray greys what the window's mode buttons grey, so a tray press can
  // never reach a mode the window would not have offered.
  it("pushes the window's mode locks with the labels, and again when they change", async () => {
    const view = renderHook((props: Parameters<typeof useTrayIntegration>[0]) => useTrayIntegration(props), {
      initialProps: {
        lockedModes: ["ambilight", "solid"],
      } as Parameters<typeof useTrayIntegration>[0],
    });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(1));
    const first = updateTrayLabelsMock.mock.calls[0][0];
    expect(first.lockedModes).toEqual(["ambilight", "solid"]);
    expect(Object.keys(first.texts)).toEqual(expect.arrayContaining(["turnOff", "turnOn", "ambilight", "solidColor"]));

    view.rerender({ lockedModes: [] });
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
    renderHook(() => useTrayIntegration({ lockedModes: [] }));
    const [labels, scenes] = [updateTrayLabelsMock.mock.calls.length, updateTrayScenesMock.mock.calls.length];

    i18next.emit("languageChanged", "tr");

    expect(updateTrayLabelsMock).toHaveBeenCalledTimes(labels + 1);
    expect(updateTrayScenesMock).toHaveBeenCalledTimes(scenes + 1);
  });

  it("logs a push the tray refused instead of leaving it unhandled", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    updateTrayLabelsMock.mockRejectedValue(new Error("tray gone"));
    renderHook(() => useTrayIntegration({ lockedModes: [] }));
    await waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("[LumaSync]"), expect.any(Error)),
    );
    consoleError.mockRestore();
  });

  // "Show LEDs on Screen" runs in Rust; the window only says whether there is a light for it.
  it("says whether there is a light to show, and again when that changes", async () => {
    const view = renderHook((props: Parameters<typeof useTrayIntegration>[0]) => useTrayIntegration(props), {
      initialProps: { previewAvailable: false } as Parameters<typeof useTrayIntegration>[0],
    });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(1));
    expect(updateTrayLabelsMock.mock.calls[0][0].previewAvailable).toBe(false);

    view.rerender({ previewAvailable: true });
    await waitFor(() => expect(updateTrayLabelsMock).toHaveBeenCalledTimes(2));
    expect(updateTrayLabelsMock.mock.calls[1][0].previewAvailable).toBe(true);
  });
});
