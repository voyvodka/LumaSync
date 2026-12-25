import { beforeEach, describe, expect, it } from "vitest";

import { APP_LIGHT_COMMANDS, type OpenAppList } from "../../src/shared/contracts/appLight";
import {
  LIGHTING_RUNTIME_COMMANDS,
  type ApplyOutputsRequest,
  type ApplyOutputsResult,
  type LightingRuntimeSnapshot,
} from "../../src/shared/contracts/lightingRuntime";
import { SHELL_COMMANDS } from "../../src/shared/contracts/shell";
import { appLightsSnapshot, appRows } from "../apps";
import { dispatch } from "../dispatch";
import { __resetMockLightingRuntime, appCloses, appOpens } from "../handlers/lighting";
import { SCENARIOS } from "../scenarios";
import { getWorld, setWorld } from "../state";

const runs = () => dispatch(LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME) as Promise<LightingRuntimeSnapshot>;
const opens = (id: string) => {
  const row = appRows().find((entry) => entry.row === id)!;
  appOpens(row.row, row.light);
};

beforeEach(() => {
  __resetMockLightingRuntime();
  setWorld(SCENARIOS.apps.build());
});

// Lights, compact and the page are looked at over this mock, so it has to say what Rust says.
describe("an app's light in the mock", () => {
  it("runs the scene with its own response over the user's, and gives that back", async () => {
    opens("game");
    expect(appLightsSnapshot().on).toBe("game");
    expect(await runs()).toMatchObject({ forApp: true, mode: { kind: "ambilight", ambilight: { lightingSmoothingPreset: "intense" } } });

    const patch = { set: { lightingIntensityPreset: "subtle" as const }, remove: [], writerId: "window" };
    await dispatch(SHELL_COMMANDS.PATCH_SHELL_STATE, { patch });
    expect((await runs()).mode.ambilight?.lightingSmoothingPreset).toBe("subtle");
    expect(getWorld().shellState.lightingIntensityPreset).toBeUndefined();

    appCloses();
    expect(appLightsSnapshot().on).toBeNull();
    expect(await runs()).toMatchObject({ forApp: false, mode: { kind: "ambilight" } });
    expect((await runs()).mode.ambilight?.lightingSmoothingPreset).toBeUndefined();
  });

  it("ends with a mode chosen by hand", async () => {
    opens("game");
    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { mode: { kind: "off" }, origin: "user" } });
    expect(appLightsSnapshot().on).toBeNull();
    expect(await runs()).toMatchObject({ forApp: false, mode: { kind: "off" } });
  });

  it("goes on over a light that is switched off, and with the last one leaves the user's own to be turned on", async () => {
    const applies = (request: Omit<ApplyOutputsRequest, "origin">) =>
      dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { ...request, origin: "user" } }) as Promise<ApplyOutputsResult>;
    const night = { r: 255, g: 110, b: 20, brightness: 0.12 };
    await applies({ mode: { kind: "solid", solid: night }, scene: { level: 0.12 } });
    opens("game");
    await applies({ lights: { "strip-1": false } });
    expect(await runs()).toMatchObject({ forApp: true, active: true, activeTargets: ["hue"] });

    await applies({ lights: { hue: false } });
    expect(appLightsSnapshot().on).toBeNull();
    expect(getWorld().shellState.lightingMode?.kind).toBe("off");
    opens("game");
    expect(appLightsSnapshot().refused?.why.status.code).toBe("OUTPUTS_NO_LIGHTS");

    await applies({ lights: { hue: true } });
    expect((await applies({ mode: { kind: "solid" } })).snapshot).toMatchObject({ forApp: false, mode: { kind: "solid", level: 0.12, solid: { r: 255 } } });
  });

  it("goes on through an edit, which is that run's, and ends with a scene that is picked", async () => {
    opens("game");
    const before = await runs();
    const saved = structuredClone(getWorld().shellState);
    const ambilight = { ...before.mode.ambilight!, saturation: 1.8 };
    await dispatch(LIGHTING_RUNTIME_COMMANDS.RETUNE_LIGHTING, { tuning: { ambilight, scene: { level: 0.4, adjusts: true } } });
    expect(await runs()).toMatchObject({ forApp: true, mode: { level: 0.4, ambilight: { saturation: 1.8 } } });
    const solid = { r: 1, g: 2, b: 3, brightness: 0.5 };
    const step = { mode: { kind: "solid" as const, solid }, origin: "user" as const, scene: { level: 0.5, adjusts: true } };
    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: step });
    expect(await runs()).toMatchObject({ forApp: true, mode: { kind: "solid", solid } });
    // The notice's Restart: the running kind alone, which keeps its level.
    const again = { mode: { kind: "solid" as const }, origin: "user" as const, scene: { level: null, adjusts: true } };
    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: again });
    expect(await runs()).toMatchObject({ forApp: true, mode: { kind: "solid", level: 0.5 } });
    expect(getWorld().shellState).toEqual(saved);
    appCloses();
    expect((await runs()).mode.ambilight?.saturation).not.toBe(1.8);

    opens("game");
    await dispatch(LIGHTING_RUNTIME_COMMANDS.RETUNE_LIGHTING, { tuning: { ambilight, scene: { level: null } } });
    expect(appLightsSnapshot().on).toBeNull();
    expect(await runs()).toMatchObject({ forApp: false, mode: { ambilight: { saturation: 1.8 } } });
  });

  it("offers nothing where the desktop does not say which app is in front", async () => {
    expect(((await dispatch(APP_LIGHT_COMMANDS.LIST_OPEN_APPS)) as OpenAppList).apps.length).toBeGreaterThan(0);
    setWorld(SCENARIOS["apps-unsupported"].build());
    expect(await dispatch(APP_LIGHT_COMMANDS.LIST_OPEN_APPS)).toEqual({ supported: false, apps: [] });
  });
});
