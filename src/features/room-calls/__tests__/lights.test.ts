import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "@/features/i18n/i18n";
import type { getHueAreaChannels, getHueLightNames } from "@/features/hue/hueOnboardingApi";
import { __resetHueLightCache } from "@/features/hue/state/hueLightCache";
import { SUGGESTED_SCENES } from "@/features/scenes/model/sceneLibrary";
import type { getLights } from "@/features/lights/lightsApi";
import type { getLightingRuntime } from "@/features/mode/modeApi";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import { runtimeSnapshot } from "@/test/lightingRuntime";
import { hueRow, lightsNow, stripRow } from "@/test/lights";
import { file, put } from "@/test/storedFile";

import type { CalledLights } from "../model/wire";
import { __forgetLamps } from "../state/lightFacts";
import { ask, change, okOf, readRoom } from "./asking";
import { AREA, LAMP_KEY, stored } from "./fixtures/rooms";

const app = vi.hoisted(() => ({
  lights: vi.fn<typeof getLights>(),
  runtime: vi.fn<typeof getLightingRuntime>(),
  channels: vi.fn<typeof getHueAreaChannels>(),
  names: vi.fn<typeof getHueLightNames>(),
}));
vi.mock("@/features/persistence/shellStore", async () => ({ shellStore: (await import("@/test/storedFile")).shellStore }));
vi.mock("@/features/lights/lightsApi", async (load) => ({ ...(await load<object>()), getLights: app.lights }));
vi.mock("@/features/mode/modeApi", async (load) => ({ ...(await load<object>()), getLightingRuntime: app.runtime }));
vi.mock("@/features/hue/hueOnboardingApi", async (load) => ({ ...(await load<object>()), getHueAreaChannels: app.channels, getHueLightNames: app.names }));

const channel = (index: number, lightKey: string, lightId: string) => ({ index, channelId: index, lightKey, lightIds: [lightId], positionX: 0, positionY: 0, positionZ: 0 }) as never;
const plays = (mode: LightingModeConfig, more: Parameters<typeof runtimeSnapshot>[0] = {}) => app.runtime.mockResolvedValue(runtimeSnapshot({ mode, brightness: 0.8, ...more }));
const readLights = async () => okOf(await ask<CalledLights>("lights"));

beforeAll(() => initI18n("en"));
beforeEach(() => {
  __forgetLamps();
  __resetHueLightCache();
  put({ ...stored(), scenes: [{ ...SUGGESTED_SCENES.movie, id: "movie", suggestedId: "movie" } as never] });
  app.lights.mockResolvedValue(
    lightsNow(
      stripRow("lit", { id: "strip-a41", name: "Behind the TV" }),
      stripRow("unreachable", { id: "strip-c90", name: null, brand: "wled", address: "10.0.0.9", deviceName: "WLED secret" }),
      hueRow("lit"),
    ),
  );
  app.channels.mockResolvedValue({ status: { code: "HUE_AREA_CHANNELS_OK", message: "", details: null }, areaId: AREA, channels: [channel(0, LAMP_KEY, "light-1"), channel(1, "service-2#0", "light-2")] } as never);
  app.names.mockResolvedValue({
    status: { code: "HUE_LIGHT_NAMES_OK", message: "", details: null },
    lights: [
      { id: "light-1", name: "Hue floor", archetype: "floor_shade" },
      { id: "light-2", name: "Shelf lamp", archetype: "hue_play" },
    ],
  });
  plays({ kind: "ambilight" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the lights, read", () => {
  it("are the strips, Hue as one, and each lamp of the area, with what each can do", async () => {
    const { lights, brightness, effects } = await readLights();
    expect(brightness).toBe(80);
    expect(effects).toContain("fireplace");
    expect(lights).toEqual([
      { id: "strip-a41", name: "Behind the TV", kind: "strip", on: true, state: "lit", can: ["switch", "blink", "place"] },
      expect.objectContaining({ id: "strip-c90", kind: "strip", on: true, state: "away" }),
      { id: "hue", name: "Hue", kind: "hue", on: true, state: "lit", can: ["switch"] },
      // By the name it has in the room, which the user gave it there.
      { id: expect.stringMatching(/^lamp-/) as string, name: "Corner lamp", kind: "hue_lamp", on: true, state: "lit", can: ["blink", "place"] },
      { id: expect.stringMatching(/^lamp-/) as string, name: "Shelf lamp", kind: "hue_lamp", on: true, state: "lit", can: ["blink", "place"] },
    ]);
    expect(JSON.stringify(lights)).not.toMatch(/10\.0\.0|COM3|secret|service-|light-1/);
    expect(file.writes).toBe(0);
  });

  it.each<[string, LightingModeConfig, CalledLights["mode"]]>([
    ["nothing", { kind: "off" }, { kind: "off" }],
    ["a colour", { kind: "solid", solid: { r: 255, g: 122, b: 26, brightness: 1 } }, { kind: "colour", colour: "#ff7a1a" }],
    ["a white by its temperature", { kind: "solid", solid: { r: 0, g: 0, b: 0, brightness: 1, kelvin: 6500 } }, { kind: "colour", colour: "#ffffff" }],
    ["an effect", { kind: "effect", effect: { id: "wave" } as never }, { kind: "effect", effect: "wave" }],
  ])("say what plays: %s", async (_what, mode, said) => {
    plays(mode);
    expect((await readLights()).mode).toEqual(said);
  });

  it("have a word for each scene that can be played", async () => {
    expect((await readLights()).scenes).toEqual([{ id: "movie", name: "Movie" }]);
  });

  it("are a failure when the app cannot say, and nothing else", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    app.lights.mockRejectedValue(new Error("gone"));
    expect(await ask("lights")).toEqual({ no: { code: "failed" } });
  });
});

describe("the lamps of a room", () => {
  it("go by what the bridge says they are, until somebody picks another in the room", async () => {
    const { lights } = await readLights();
    const shelf = lights.find(({ name }) => name === "Shelf lamp")!.id;
    const place = { do: "lamp", light: shelf, looks: "play_bar", at: [1, 1], height: 0.5 };
    const { room } = okOf(await change("room-1", [place]));
    expect(room.lamps.find(({ id }) => id === shelf)).toMatchObject({ light: shelf, name: "Shelf lamp", looks: "play_bar", at: [1, 1], height: 0.5 });
    // It is that already, so nothing is kept of it that a change of the lamp would have to undo.
    expect(file.state.roomMap?.hueChannels.find(({ lightKey }) => lightKey === "service-2#0")).not.toHaveProperty("fixture");
  });

  it("are asked of the bridge once for the calls of a minute", async () => {
    await readRoom();
    await readRoom("room-2");
    await readLights();
    expect(app.channels).toHaveBeenCalledTimes(1);
    expect(app.names).toHaveBeenCalledTimes(1);
  });

  it("are the ones the open room knows while the bridge is away, by the same ids, and hold nothing up", async () => {
    const known = (await readRoom()).lamps.map(({ id }) => id);
    __forgetLamps();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    app.channels.mockReturnValue(new Promise(() => {}));
    const read = readRoom();
    await vi.advanceTimersByTimeAsync(3100);
    expect((await read).lamps.map(({ id }) => id)).toEqual(known);
    // And the next call asks nobody.
    await readRoom();
    expect(app.channels).toHaveBeenCalledTimes(2);
  });

  it("are none without a bridge", async () => {
    const { lastHueBridge: _bridge, ...rest } = file.state;
    file.state = rest;
    app.lights.mockResolvedValue(lightsNow(stripRow()));
    expect((await readLights()).lights).toHaveLength(1);
    expect(app.channels).not.toHaveBeenCalled();
  });
});
