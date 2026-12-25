import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LightingModeConfig } from "@/shared/contracts/mode";
import type { ScenePlay } from "@/shared/contracts/lightingRuntime";
import type { StoredScene } from "@/shared/contracts/scenes";
import { __resetPreferencesForTests, __setPreferenceForTests } from "@/features/persistence/preferences";
import { renderWithShellStores } from "@/test/shellProviders";

import { __resetScenesForTests, getSceneEdit, setSceneEdit } from "../../state/scenesStore";
import { CompactScenes } from "../CompactScenes";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, opts?: Record<string, unknown>) => (opts?.name ? `${key}(${String(opts.name)})` : key) }),
}));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => Promise.resolve({}), save: () => Promise.resolve(), onSaved: () => () => {} },
}));

const RED: LightingModeConfig = { kind: "solid", solid: { r: 255, g: 0, b: 0, brightness: 0.35 } };
const scene = (id: string, blue = 0): StoredScene => ({
  id,
  kind: "solid",
  name: `Scene ${id}`,
  solid: { r: 1, g: 2, b: blue, brightness: 0.5 },
});

/** Every chip 90 px, "All" too, in a row of 296: three to a row, two beside "All". */
function layout() {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(90);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(296);
}

type Apply = (next: LightingModeConfig, scene: ScenePlay) => void;

function show(scenes: StoredScene[], mode: LightingModeConfig = RED, disabled = false) {
  __resetScenesForTests(scenes);
  const onApply = vi.fn<Apply>();
  return { onApply, ...renderWithShellStores(<CompactScenes mode={mode} disabled={disabled} onApply={onApply} />) };
}

const chips = () => screen.getAllByRole("radio").map((chip) => chip.textContent);

beforeEach(layout);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  __resetScenesForTests();
  __resetPreferencesForTests();
});

describe("CompactScenes", () => {
  // The saved response stays the user's while an app's scene runs at its own.
  it("marks the scene an app plays by the response that runs", () => {
    const film = (id: string, response: "subtle" | "intense"): StoredScene => ({
      id,
      kind: "ambilight",
      name: `Scene ${id}`,
      ambilight: { brightness: 1, saturation: 1, lightingSmoothingPreset: response },
    });
    __resetScenesForTests([film("mine", "subtle"), film("game", "intense")]);
    __setPreferenceForTests("lightingIntensityPreset", "subtle");
    const mode: LightingModeConfig = { kind: "ambilight", level: 1, ambilight: { brightness: 1, saturation: 1, lightingSmoothingPreset: "intense" } };
    const { setLighting } = renderWithShellStores(<CompactScenes mode={mode} disabled={false} onApply={() => {}} />, {
      lighting: { lightingMode: mode, forApp: true },
    });
    const active = () => screen.getByRole("radio", { checked: true }).textContent;
    expect(active()).toBe("Scene game");
    setLighting({ forApp: false });
    expect(active()).toBe("Scene mine");
  });

  it("shows six in two rows with no way to more, and plays one with its level", async () => {
    const { onApply } = show(["1", "2", "3", "4", "5", "6"].map((id) => scene(id, Number(id))));
    expect(chips()).toHaveLength(6);
    expect(screen.queryByTestId("scenes-all")).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Scene 5" })));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ kind: "solid" }), { level: 0.5 });
  });

  it("puts what does not fit behind All, whose list has every one", async () => {
    const { onApply } = show(["1", "2", "3", "4", "5", "6", "7"].map((id) => scene(id, Number(id))));
    expect(chips()).toEqual(["Scene 1", "Scene 2", "Scene 3", "Scene 4", "Scene 5"]);
    const all = screen.getByTestId("scenes-all");
    expect(all).not.toHaveAttribute("data-active");

    await act(async () => fireEvent.click(all));
    const list = within(screen.getByRole("dialog"));
    expect(list.getAllByRole("radio")).toHaveLength(7);
    // The keyboard is in the list, and back on the button once one is taken.
    expect(list.getAllByRole("radio")[0]).toHaveFocus();
    await act(async () => fireEvent.click(list.getByRole("radio", { name: "Scene 7" })));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(all).toHaveAttribute("aria-expanded", "false");
    expect(all).toHaveFocus();
  });

  it("marks All while the scene that plays is out of sight", () => {
    show(
      ["1", "2", "3", "4", "5", "6", "7"].map((id) => scene(id, Number(id))),
      { kind: "solid", solid: { r: 1, g: 2, b: 7, brightness: 0.5 }, level: 0.5 },
    );
    expect(screen.getByTestId("scenes-all")).toHaveAttribute("data-active");
    expect(screen.getByTestId("scenes-all")).toHaveAccessibleName("lights:scenes.allPlaying(Scene 7)");
    expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  });

  it("has no way to make or manage scenes but the full window", () => {
    show([scene("1")]);
    expect(screen.queryByTestId("scene-save")).toBeNull();
    expect(screen.queryByTestId("scene-library-open")).toBeNull();
  });

  it("starts a new scene in the full window when there is none", async () => {
    const { navigationActions } = show([]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /lights:scenes.addScene/ })));
    expect(getSceneEdit()).toMatchObject({ sceneId: null, before: { mode: RED } });
    expect(navigationActions.goToSection).toHaveBeenCalledWith("lights");
    expect(navigationActions.switchUIMode).toHaveBeenCalledWith("full", { errand: true });
  });

  // It opened the full window with an empty name and a Save that could not be pressed.
  it("says a new scene needs a light while there is none to make it from", () => {
    show([], { kind: "off" });
    expect(screen.getByRole("button", { name: /lights:scenes.saveNeedsLight/ })).toBeDisabled();
    cleanup();
    show([], { kind: "off" }, true);
    expect(screen.getByRole("button", { name: /lights:scenes.none/ })).toBeDisabled();
  });

  // The popover clamps the list after it is mounted: the scene that plays was scrolled to for a height
  // the list no longer had.
  it("keeps the scene that plays in sight as the list gets its height, until the user looks around", async () => {
    const observers: { notify: () => void; targets: Element[]; on: boolean }[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly entry = { notify: () => {}, targets: [] as Element[], on: true };
        constructor(notify: () => void) {
          this.entry.notify = notify;
          observers.push(this.entry);
        }
        observe(target: Element) {
          this.entry.targets.push(target);
        }
        unobserve() {}
        disconnect() {
          this.entry.on = false;
        }
      },
    );
    const scrolled = vi.fn<Element["scrollIntoView"]>();
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    try {
      show(
        ["1", "2", "3", "4", "5", "6", "7"].map((id) => scene(id, Number(id))),
        { kind: "solid", solid: { r: 1, g: 2, b: 7, brightness: 0.5 }, level: 0.5 },
      );
      await act(async () => fireEvent.click(screen.getByTestId("scenes-all")));
      const row = screen.getByTestId("scene-entry-7");
      const list = row.parentElement!;
      const watch = observers.find(({ targets }) => targets.includes(list))!;
      scrolled.mockClear();
      watch.notify();
      expect(scrolled.mock.contexts).toEqual([row]);
      fireEvent.wheel(list);
      expect(watch.on).toBe(false);
    } finally {
      Element.prototype.scrollIntoView = before;
      vi.unstubAllGlobals();
    }
  });

  it("leads back to an edit left open, without touching it", async () => {
    const { navigationActions } = show([scene("1")]);
    const edit = { sceneId: "1", name: "Half typed", before: { mode: RED, smoothing: "moderate" as const, forApp: false } };
    act(() => setSceneEdit(edit));
    expect(screen.getByText("lights:scenes.editingQuoted(Scene 1)")).toBeInTheDocument();
    expect(screen.queryByRole("radio")).toBeNull();
    await act(async () => fireEvent.click(screen.getByTestId("compact-scene-continue")));
    expect(navigationActions.switchUIMode).toHaveBeenCalledWith("full", { errand: true });
    expect(getSceneEdit()).toBe(edit);
  });
});
