import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "@/features/i18n/i18n";
import type { getHueAreaChannels, getHueLightNames, identifyHueLights } from "@/features/hue/hueOnboardingApi";
import { __resetHueLightCache } from "@/features/hue/state/hueLightCache";
import type { blinkLight, getLights } from "@/features/lights/lightsApi";
import type { getScreenCapturePermission } from "@/features/mode/captureApi";
import type { getLightingRuntime, setLightsFromOutside } from "@/features/mode/modeApi";
import { SUGGESTED_SCENES } from "@/features/scenes/model/sceneLibrary";
import type { LightingRuntimeSnapshot, OutsideRequest } from "@/shared/contracts/lightingRuntime";
import { outputsResult } from "@/test/lightingRuntime";
import { hueRow, lightsNow, stripRow } from "@/test/lights";
import { file, put } from "@/test/storedFile";

import type { CalledLights, Refusal } from "../model/wire";
import { __forgetLamps } from "../state/lightFacts";
import { __forgetLastChange } from "../state/askLights";
import { ask, okOf } from "./asking";
import { does, double, play } from "./lightsDouble";
import { AREA, LAMP_KEY, stored } from "./fixtures/rooms";

const app = vi.hoisted(() => ({
  lights: vi.fn<typeof getLights>(),
  blink: vi.fn<typeof blinkLight>(),
  runtime: vi.fn<typeof getLightingRuntime>(),
  set: vi.fn<typeof setLightsFromOutside>(),
  permission: vi.fn<typeof getScreenCapturePermission>(),
  channels: vi.fn<typeof getHueAreaChannels>(),
  names: vi.fn<typeof getHueLightNames>(),
  identify: vi.fn<typeof identifyHueLights>(),
  listeners: new Set<(snapshot: LightingRuntimeSnapshot) => void>(),
}));
vi.mock("@/features/persistence/shellStore", async () => ({ shellStore: (await import("@/test/storedFile")).shellStore }));
vi.mock("@/features/lights/lightsApi", async (load) => ({ ...(await load<object>()), getLights: app.lights, blinkLight: app.blink }));
vi.mock("@/features/mode/modeApi", async (load) => ({ ...(await load<object>()), getLightingRuntime: app.runtime, setLightsFromOutside: app.set }));
vi.mock("@/features/mode/captureApi", () => ({ getScreenCapturePermission: app.permission }));
vi.mock("@/features/mode/lightingRuntimeEventsApi", () => ({
  listenLightingRuntime: async (listener: (snapshot: LightingRuntimeSnapshot) => void) => {
    app.listeners.add(listener);
    return () => app.listeners.delete(listener);
  },
}));
vi.mock("@/features/hue/hueOnboardingApi", async (load) => ({ ...(await load<object>()), getHueAreaChannels: app.channels, getHueLightNames: app.names, identifyHueLights: app.identify }));

const set = (asked: unknown) => ask<CalledLights>("lights", { set: asked });
const sent = () => app.set.mock.calls.map(([request]) => request);
const refused = async (asked: unknown): Promise<Refusal> => {
  const said = await set(asked);
  if (!said.no) throw new Error("it was done");
  return said.no;
};
const lampId = async () => okOf(await ask<CalledLights>("lights")).lights.find(({ kind }) => kind === "hue_lamp")!.id;

const MOVIE = { ...SUGGESTED_SCENES.movie, id: "movie", suggestedId: "movie" };
const NIGHT = { id: "night", kind: "solid", name: "Night", solid: { r: 255, g: 100, b: 0, brightness: 0.12 } };

beforeAll(() => initI18n("en"));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  __forgetLamps();
  __forgetLastChange();
  __resetHueLightCache();
  put({ ...stored(), lastLitKind: "effect", scenes: [MOVIE, NIGHT, { id: "later", kind: "laser", name: "Later" }] as never });
  double.rows = [stripRow("lit", { id: "strip-a41", name: "Behind the TV" }), hueRow("lit"), stripRow("unreachable", { id: "strip-c90", brand: "wled" })];
  play({ kind: "ambilight", ambilight: { brightness: 0.8 } });
  app.lights.mockImplementation(async () => lightsNow(...double.rows));
  app.runtime.mockImplementation(async () => double.runs);
  app.set.mockImplementation(does);
  app.permission.mockResolvedValue({ code: "SCREEN_CAPTURE_PERMISSION_GRANTED" });
  app.blink.mockResolvedValue({ status: { code: "LIGHT_BLINKED", message: "", details: null }, snapshot: lightsNow() });
  app.identify.mockResolvedValue({ code: "HUE_IDENTIFY_OK", message: "", details: null });
  app.channels.mockResolvedValue({ status: { code: "HUE_AREA_CHANNELS_OK", message: "", details: null }, areaId: AREA, channels: [{ index: 0, channelId: 0, lightKey: LAMP_KEY, lightIds: ["light-1"], positionX: 0, positionY: 0, positionZ: 0 }] } as never);
  app.names.mockResolvedValue({ status: { code: "HUE_LIGHT_NAMES_OK", message: "", details: null }, lights: [{ id: "light-1", name: "Hue floor", archetype: "floor_shade" }] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  app.listeners.clear();
});

describe("what is asked of the lights reaches the app as one change", () => {
  it.each<[string, object, OutsideRequest]>([
    ["off", { show: { kind: "off" } }, { mode: { kind: "off" } }],
    ["a colour", { show: { kind: "colour", colour: "#ff7a1a" } }, { mode: { kind: "solid", solid: { r: 255, g: 122, b: 26, brightness: 1, painted: {} } } }],
    ["a colour, a brightness and a switch", { show: { kind: "colour", colour: "#000000" }, brightness: 40, switch: { light: "hue", on: false } }, { mode: { kind: "solid", solid: { r: 0, g: 0, b: 0, brightness: 1, painted: {} } }, brightness: 0.4, lights: { hue: false } }],
    ["a scene at the user's brightness", { show: { kind: "scene", scene: "movie" } }, { mode: expect.objectContaining({ kind: "ambilight", ambilight: expect.objectContaining({ lightingSmoothingPreset: "subtle" }) as unknown }) as never, scene: { level: null } }],
    ["a scene at a level of its own", { show: { kind: "scene", scene: "night" } }, { mode: expect.objectContaining({ kind: "solid" }) as never, scene: { level: 0.12 } }],
    ["a brightness alone", { brightness: 0 }, { brightness: 0 }],
    ["a switch alone", { switch: { light: "strip-a41", on: false } }, { lights: { "strip-a41": false } }],
  ])("%s", async (_what, asked, request) => {
    okOf(await set(asked));
    expect(sent()).toEqual([request]);
    expect(file.writes).toBe(0);
  });

  it("with the effect in the last one's settings, as a press on it", async () => {
    file.state = { ...file.state, lightingMode: { kind: "ambilight", effect: { id: "wave", speed: 0.3, brightness: 0.8 } } };
    okOf(await set({ show: { kind: "effect", effect: "ocean" } }));
    expect(sent()[0]!.mode).toMatchObject({ kind: "effect", effect: { id: "ocean", speed: 0.3 } });
  });

  it("on is the mode that was last lit, by its kind alone, and nothing while one runs", async () => {
    okOf(await set({ show: { kind: "on" } }));
    expect(sent()).toEqual([]);
    play({ kind: "off" });
    okOf(await set({ show: { kind: "on" } }));
    expect(sent()).toEqual([{ mode: { kind: "effect" } }]);
  });

  it("and a switch that stands so already is no change", async () => {
    okOf(await set({ switch: { light: "hue", on: true } }));
    expect(sent()).toEqual([]);
  });
});

describe("the answer says how the lights are", () => {
  it("after the change, with the brightness that is seen", async () => {
    const colour = okOf(await set({ show: { kind: "colour", colour: "#ff7a1a" }, brightness: 40 }));
    expect(colour).toMatchObject({ mode: { kind: "colour", colour: "#ff7a1a" }, brightness: 40 });
    vi.setSystemTime(Date.now() + 2000);
    // The user's own stays 40, and the scene plays at its level.
    expect(okOf(await set({ show: { kind: "scene", scene: "night" } }))).toMatchObject({ mode: { scene: "night" }, brightness: 12 });
  });

  it.each(["OUTPUTS_SUPERSEDED", "OUTPUTS_NO_LIGHTS", "OUTPUTS_APPLIED_PARTIAL"] as const)("and not what was asked: %s", async (code) => {
    app.set.mockImplementation(async () => outputsResult(code, double.runs));
    expect(okOf(await set({ show: { kind: "colour", colour: "#ff7a1a" } })).mode).toEqual({ kind: "ambilight" });
  });

  it("once the change that took over is through", async () => {
    app.set.mockImplementation(async () => {
      play({ kind: "ambilight" }, { phase: "applying" });
      return outputsResult("OUTPUTS_SUPERSEDED", double.runs);
    });
    let said: CalledLights | undefined;
    void set({ show: { kind: "colour", colour: "#ff7a1a" } }).then((answer) => (said = okOf(answer)));
    await vi.advanceTimersByTimeAsync(1000);
    expect(said).toBeUndefined();
    play({ kind: "off" });
    for (const listener of app.listeners) listener(double.runs);
    await vi.advanceTimersByTimeAsync(0);
    expect(said?.mode).toEqual({ kind: "off" });
    expect(app.listeners.size).toBe(0);
  });

  it("in time, though a light is still on its way", async () => {
    app.set.mockReturnValue(new Promise(() => {}));
    double.rows = [hueRow("connecting")];
    const said = set({ show: { kind: "colour", colour: "#ff7a1a" }, blink: "hue" }).catch(() => null);
    void said;
    // `hue` cannot blink as a whole, so that is refused at once; asked again without it.
    expect((await said)?.no?.code).toBe("does_not_fit");
    const late = set({ show: { kind: "colour", colour: "#ff7a1a" } });
    await vi.advanceTimersByTimeAsync(26_000);
    expect(okOf(await late).lights).toContainEqual(expect.objectContaining({ id: "hue", state: "opening" }));
    // It is still under way.
    expect(await refused({ brightness: 3 })).toEqual({ code: "busy" });
  });

  it("and a change that was not begun by then is not made after it", async () => {
    let answer = (_: unknown) => {};
    app.permission.mockReturnValue(new Promise((resolve) => (answer = resolve as never)));
    play({ kind: "off" });
    const late = set({ show: { kind: "ambilight" } });
    await vi.advanceTimersByTimeAsync(26_000);
    expect((await late).no).toEqual({ code: "busy" });
    answer({ code: "SCREEN_CAPTURE_PERMISSION_GRANTED" });
    await vi.advanceTimersByTimeAsync(100);
    expect(app.set).not.toHaveBeenCalled();
  });
});

describe("the lights are asked once in two seconds", () => {
  it("from the end of the last change, and a refusal is none", async () => {
    app.set.mockImplementation(async (request) => {
      vi.setSystemTime(Date.now() + 1500);
      return does(request);
    });
    okOf(await set({ brightness: 10 }));
    vi.setSystemTime(Date.now() + 600);
    expect(await refused({ brightness: 20 })).toEqual({ code: "too_fast", wait_ms: 1400 });
    vi.setSystemTime(Date.now() + 1400);
    expect(await refused({ show: { kind: "scene", scene: "gone" } })).toEqual({ code: "not_found", about: "gone" });
    okOf(await set({ brightness: 20 }));
    // The clock was put back an hour.
    vi.setSystemTime(Date.now() - 3_600_000);
    okOf(await set({ brightness: 30 }));
    expect(app.set).toHaveBeenCalledTimes(3);
  });

  it("and one at a time", async () => {
    let end = () => {};
    app.set.mockImplementation((request) => new Promise((resolve) => (end = () => void does(request).then(resolve))));
    const first = set({ brightness: 10 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await refused({ brightness: 20 })).toEqual({ code: "busy" });
    end();
    expect(okOf(await first).brightness).toBe(10);
    // Reading is never counted.
    okOf(await ask("lights"));
  });
});

describe("what cannot be done is refused with nothing changed", () => {
  it.each<[string, unknown, Refusal]>([
    ["nothing at all", {}, { code: "not_understood", about: "set" }],
    ["no object", 3, { code: "not_understood", about: "set" }],
    ["a field that nobody knows", { brightness: 3, blinck: "hue" }, { code: "not_understood", about: "set.blinck" }],
    ["a kind of a later build", { show: { kind: "laser" } }, { code: "not_understood", about: "set.show.kind" }],
    ["a colour in other words", { show: { kind: "colour", colour: "#FF7A1A" } }, { code: "not_understood", about: "set.show.colour" }],
    ["a kind without its word", { show: { kind: "scene" } }, { code: "not_understood", about: "set.show.scene" }],
    ["a word that is not its kind's", { show: { kind: "off", colour: "#ff7a1a" } }, { code: "not_understood", about: "set.show.colour" }],
    ["a brightness past the end", { brightness: 101 }, { code: "not_understood", about: "set.brightness" }],
    ["half a percent", { brightness: 0.5 }, { code: "not_understood", about: "set.brightness" }],
    ["a switch of nothing", { switch: { on: true } }, { code: "not_understood", about: "set.switch.light" }],
    ["an effect there is not", { show: { kind: "effect", effect: "disco" } }, { code: "not_found", about: "disco" }],
    ["a scene of a later build", { show: { kind: "scene", scene: "later" } }, { code: "not_found", about: "later" }],
    ["a light there is not", { switch: { light: "strip-x", on: true } }, { code: "not_found", about: "strip-x" }],
    ["a light to blink there is not", { blink: "strip-x" }, { code: "not_found", about: "strip-x" }],
    ["a blink of all Hue lights", { blink: "hue" }, { code: "does_not_fit", about: "hue" }],
    ["a blink of a light that is away", { brightness: 3, blink: "strip-c90" }, { code: "not_reached", about: "strip-c90" }],
  ])("%s", async (_what, asked, no) => {
    expect(await refused(asked)).toEqual(no);
    expect(app.set).not.toHaveBeenCalled();
    // And the next is not too fast.
    okOf(await set({ brightness: 3 }));
  });

  it("the switch of one lamp, which has none", async () => {
    const lamp = await lampId();
    expect(await refused({ switch: { light: lamp, on: false } })).toEqual({ code: "does_not_fit", about: lamp });
  });

  it("a light a later build gave the app", async () => {
    double.rows = [stripRow("needsUpdate", { id: "strip-new" }), hueRow("lit")];
    const light = okOf(await ask<CalledLights>("lights")).lights.find(({ id }) => id === "strip-new")!;
    expect(light).toMatchObject({ state: "away", can: [] });
    expect(await refused({ switch: { light: "strip-new", on: false } })).toEqual({ code: "does_not_fit", about: "strip-new" });
  });

  it.each([{ kind: "ambilight" }, { kind: "scene", scene: "movie" }, { kind: "on" }])("Ambilight without the permission, which is not asked for: %o", async (show) => {
    file.state = { ...file.state, lastLitKind: "ambilight" };
    app.permission.mockResolvedValue({ code: "SCREEN_CAPTURE_PERMISSION_DENIED" });
    play({ kind: "off" });
    expect(await refused({ show })).toEqual({ code: "needs_permission" });
    expect(app.set).not.toHaveBeenCalled();
    // Nor where it seems to run: its capture can be dead, and is started again.
    play({ kind: "ambilight" });
    if (show.kind !== "on") expect(await refused({ show })).toEqual({ code: "needs_permission" });
    // Nothing else needs it.
    okOf(await set({ show: { kind: "colour", colour: "#ff7a1a" } }));
  });

  it("while somebody else has the lights, a blink too", async () => {
    app.set.mockImplementation(async () => outputsResult("OUTPUTS_HELD", double.runs));
    expect(await refused({ brightness: 3 })).toEqual({ code: "busy" });
    expect(await refused({ blink: "strip-a41" })).toEqual({ code: "busy" });
    expect(sent()).toEqual([{ brightness: 0.03 }, {}]);
    expect(app.blink).not.toHaveBeenCalled();
  });

  it.each<[string, Parameters<typeof outputsResult>[0], Parameters<typeof outputsResult>[2], Refusal]>([
    ["no strip connected", "OUTPUTS_REFUSED", { applyStatus: { code: "DEVICE_NOT_CONNECTED", message: "", details: null } }, { code: "not_reached" }],
    ["Hue not there", "OUTPUTS_REFUSED", { hueNotStarted: "unreachable" }, { code: "not_reached", about: "hue" }],
    ["a layout that adds up to nothing", "OUTPUTS_REFUSED", { applyStatus: { code: "LIGHTING_MODE_INVALID_CONFIG", message: "", details: "ledCalibration: no such corner" } }, { code: "not_reached", about: "strip-a41" }],
    ["the permission gone since", "OUTPUTS_START_FAILED", { applyStatus: { code: "AMBILIGHT_MODE_START_FAILED", message: "", details: "AMBILIGHT_CAPTURE_PERMISSION_DENIED" } }, { code: "needs_permission" }],
    ["the app quitting", "OUTPUTS_SHUTTING_DOWN", {}, { code: "failed" }],
    ["a light forgotten meanwhile", "OUTPUTS_INVALID_REQUEST", {}, { code: "not_found", about: "hue" }],
  ])("by the app itself: %s", async (_what, code, outcome, no) => {
    app.set.mockImplementation(async () => outputsResult(code, double.runs, outcome));
    expect(await refused(no.code === "not_found" ? { switch: { light: "hue", on: false } } : { brightness: 3 })).toEqual(no);
    app.set.mockImplementation(does);
    okOf(await set({ brightness: 3 }));
  });

  it("but not where the lights went out over it", async () => {
    app.set.mockImplementation(async () => {
      play({ kind: "off" });
      return outputsResult("OUTPUTS_START_FAILED", double.runs);
    });
    expect(okOf(await set({ show: { kind: "effect", effect: "ocean" } })).mode).toEqual({ kind: "off" });
    expect(await refused({ brightness: 3 })).toMatchObject({ code: "too_fast" });
  });
});

describe("a blink", () => {
  it("is the strip's own, after the rest", async () => {
    okOf(await set({ brightness: 40, blink: "strip-a41" }));
    expect(app.blink).toHaveBeenCalledExactlyOnceWith("strip-a41");
    expect(app.set.mock.invocationCallOrder[0]).toBeLessThan(app.blink.mock.invocationCallOrder[0]!);
    expect(await refused({ blink: "strip-a41" })).toEqual({ code: "too_fast", wait_ms: 2000 });
  });

  it("does not come once the user, or a lock, has taken over", async () => {
    const lamp = await lampId();
    app.set.mockImplementation(async () => outputsResult("OUTPUTS_SUPERSEDED", double.runs));
    okOf(await set({ show: { kind: "colour", colour: "#ff7a1a" }, blink: lamp }));
    expect(app.identify).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 2000);
    // Taken over right after the change.
    app.set.mockImplementation(async (request) => (Object.keys(request).length === 0 ? outputsResult("OUTPUTS_HELD", double.runs) : does(request)));
    okOf(await set({ brightness: 40, blink: lamp }));
    expect(app.identify).not.toHaveBeenCalled();
  });

  it("is a lamp's by the lights the bridge has under it", async () => {
    okOf(await set({ blink: await lampId() }));
    expect(app.identify).toHaveBeenCalledExactlyOnceWith("10.0.0.2", "key", ["light-1"]);
    expect(app.blink).not.toHaveBeenCalled();
  });

  it("works on a light that the same call switches on", async () => {
    double.rows = [stripRow("off", { id: "strip-a41" }), hueRow("lit")];
    expect(await refused({ blink: "strip-a41" })).toEqual({ code: "does_not_fit", about: "strip-a41" });
    okOf(await set({ switch: { light: "strip-a41", on: true }, blink: "strip-a41" }));
    expect(app.blink).toHaveBeenCalledOnce();
  });

  it.each([
    ["LIGHT_BUSY", "busy"],
    ["LIGHT_NOT_REACHED", "not_reached"],
    ["LIGHT_NOT_FOUND", "not_found"],
  ] as const)("that did not come is refused alone, and no refusal of what came before it: %s", async (code, no) => {
    app.blink.mockResolvedValue({ status: { code, message: "", details: null }, snapshot: lightsNow() });
    expect(await refused({ blink: "strip-a41" })).toEqual({ code: no, about: "strip-a41" });
    expect(okOf(await set({ brightness: 40, blink: "strip-a41" })).brightness).toBe(40);
  });

  it.each([
    ["HUE_IDENTIFY_BLOCKED_STREAMING", "busy"],
    ["HUE_IDENTIFY_FAILED", "not_reached"],
  ] as const)("of a lamp that did not come: %s", async (code, no) => {
    app.identify.mockResolvedValue({ code, message: "", details: null });
    const lamp = await lampId();
    expect(await refused({ blink: lamp })).toEqual({ code: no, about: lamp });
  });

  it("is offered by no lamp of a bridge that is away", async () => {
    double.rows = [hueRow("unreachable")];
    expect(okOf(await ask<CalledLights>("lights")).lights.find(({ kind }) => kind === "hue_lamp")!.can).toEqual(["place"]);
    expect(await refused({ blink: await lampId() })).toMatchObject({ code: "not_reached" });
  });
});
