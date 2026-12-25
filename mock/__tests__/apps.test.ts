import { beforeEach, describe, expect, it } from "vitest";

import { APP_LIGHT_COMMANDS, type OpenAppList } from "../../src/shared/contracts/appLight";
import { LIGHTING_RUNTIME_COMMANDS, type LightingRuntimeSnapshot } from "../../src/shared/contracts/lightingRuntime";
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

  it("offers nothing where the desktop does not say which app is in front", async () => {
    expect(((await dispatch(APP_LIGHT_COMMANDS.LIST_OPEN_APPS)) as OpenAppList).apps.length).toBeGreaterThan(0);
    setWorld(SCENARIOS["apps-unsupported"].build());
    expect(await dispatch(APP_LIGHT_COMMANDS.LIST_OPEN_APPS)).toEqual({ supported: false, apps: [] });
  });
});
