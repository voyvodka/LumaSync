import { describe, expect, it } from "vitest";

import type { StoredScene } from "@/shared/contracts/scenes";
import type { LightingModeConfig } from "@/shared/contracts/mode";

import { DEFAULT_SCENE_LIST, isSceneAvailable, readStoredScenes, sceneFromMode, sceneLevel, sceneMatches, suggestedScene, toModeConfig } from "../sceneLibrary";

const scene = (id: string, look: Partial<StoredScene> = {}): StoredScene => ({
  id,
  kind: "solid",
  solid: { r: 10, g: 20, b: 30, brightness: 0.5 },
  ...look,
});

describe("readStoredScenes", () => {
  it("reads an absent list as the seeded one, and an empty list as empty", () => {
    expect(readStoredScenes(undefined).map((s) => s.suggestedId)).toEqual(DEFAULT_SCENE_LIST);
    expect(readStoredScenes("nope").map((s) => s.id)).toEqual(DEFAULT_SCENE_LIST.map((id) => `seed-${id}`));
    expect(readStoredScenes([])).toEqual([]);
  });

  it("keeps an entry it cannot play as written, and skips only one it cannot address", () => {
    const future = { id: "f", kind: "music", music: { band: 3 } };
    const read = readStoredScenes([future, { kind: "solid" }, { id: "" }, scene("a"), scene("a", { name: "dup" })]);
    expect(read).toEqual([future, scene("a")]);
    expect(isSceneAvailable(read[0]!)).toBe(false);
    expect(toModeConfig(read[0]!)).toBeNull();
  });

  it("marks an effect this build does not know unavailable, rather than playing the wave", () => {
    const unknown = scene("e", { kind: "effect", solid: undefined, effect: { id: "lava-lamp" as never, speed: 0.5, brightness: 1 } });
    expect(isSceneAvailable(unknown)).toBe(false);
    expect(toModeConfig(unknown)).toBeNull();
  });
});

describe("sceneMatches", () => {
  const white = suggestedScene("warmEvening", "w");

  it("reads White by its temperature, not the r/g/b beside it", () => {
    const running: LightingModeConfig = { kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 0.55, kelvin: 2700 } };
    expect(sceneMatches(white, running, "moderate")).toBe(true);
    expect(sceneMatches(white, { kind: "solid", solid: { ...running.solid!, kelvin: 3000 } }, "moderate")).toBe(false);
    // The same r/g/b as a colour is not the white scene.
    const { kelvin: _k, ...rgb } = white.solid!;
    expect(sceneMatches(white, { kind: "solid", solid: rgb }, "moderate")).toBe(false);
  });
});

describe("sceneLevel", () => {
  it("is a scene's own brightness once the user made it or changed it, in a list stored before levels too", () => {
    expect(sceneLevel(scene("mine"))).toBe(0.5);
    const sunset = suggestedScene("sunset", "s");
    expect(sceneLevel({ ...sunset, name: "Dusk" })).toBeNull();
    expect(sceneLevel({ ...sunset, solid: { ...sunset.solid!, brightness: 0.4 } })).toBe(0.4);
    expect(sceneLevel({ ...sunset, solid: { ...sunset.solid!, r: 10 } })).toBe(0.85);
    const movie = suggestedScene("movie", "m");
    expect(sceneLevel({ ...movie, ambilight: { ...movie.ambilight!, lightingSmoothingPreset: "intense" } })).toBe(0.8);
  });
});

describe("sceneFromMode", () => {
  it("saves Ambilight with the smoothing it runs at, and without the retired fields", () => {
    const look = sceneFromMode({ kind: "ambilight", ambilight: { brightness: 0.7, smoothingAlpha: 0.2, outputDelayMs: 120 } }, "intense");
    expect(look?.ambilight).toEqual({ brightness: 0.7, saturation: 1, blackBorderDetection: false, lightingSmoothingPreset: "intense" });
  });
});

describe("lights in colours of their own", () => {
  const painted = { desk: [{ from: 0, to: 5000, r: 255, g: 0, b: 0, share: 30 }] };
  const running: LightingModeConfig = { kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 0.5, painted } };

  it("are saved with the colour and played with it", () => {
    const look = sceneFromMode(running, "moderate")!;
    expect(look.solid).toEqual(running.solid);
    expect(toModeConfig({ id: "x", ...look })).toEqual(running);
  });
});

