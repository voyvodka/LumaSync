import { beforeEach, describe, expect, it } from "vitest";

import {
  LIGHTING_RUNTIME_COMMANDS,
  type ApplyOutputsRequest,
  type ApplyOutputsResult,
  type LightingTuning,
} from "../../src/shared/contracts/lightingRuntime";
import type { LightingModeConfig } from "../../src/shared/contracts/mode";
import { dispatch } from "../dispatch";
import { __resetMockLightingRuntime, dropLocalOutput } from "../handlers/lighting";
import { SCENARIOS } from "../scenarios";
import { getWorld, mutate, setWorld } from "../state";

const night: LightingModeConfig = { kind: "solid", solid: { r: 255, g: 110, b: 20, brightness: 0.12 } };
const film: LightingModeConfig = { kind: "ambilight", ambilight: { brightness: 0.8 } };

const apply = async (mode: LightingModeConfig, scene?: ApplyOutputsRequest["scene"]) =>
  ((await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { mode, origin: "user", scene } })) as ApplyOutputsResult).snapshot;
const retune = (tuning: LightingTuning) => dispatch(LIGHTING_RUNTIME_COMMANDS.RETUNE_LIGHTING, { tuning });

beforeEach(async () => {
  __resetMockLightingRuntime();
  setWorld(SCENARIOS.furnished.build());
  mutate((w) => {
    w.serial.connectedPort = "COM-MOCK";
  });
  await apply({ kind: "ambilight", ambilight: { brightness: 0.35 } });
});

// The screens are looked at over this mock, so it has to give the user's brightness back as Rust does.
describe("a scene in the mock", () => {
  it("plays at its level and leaves the user's brightness, in what it says and in what it saves", async () => {
    const playing = await apply(night, { level: 0.12 });
    expect(playing.mode).toMatchObject({ level: 0.12, solid: { brightness: 0.12 } });
    expect(playing.brightness).toBe(0.35);
    expect(getWorld().shellState?.lightingMode).toMatchObject({
      solid: { brightness: 0.35 },
      sceneLevel: { level: 0.12, kind: "solid", look: { brightness: 0.35 } },
    });

    const next = await apply(film, { level: null });
    expect(next.mode).toMatchObject({ level: null, ambilight: { brightness: 0.35 } });
    expect(next.brightness).toBe(0.35);
  });

  it("moves the run's level with a dim, and gives the user's back with the next mode", async () => {
    await apply(night, { level: 0.12 });
    await retune({ solid: { ...night.solid!, brightness: 0.2 } });
    expect(getWorld().lighting.mode).toMatchObject({ level: 0.2, solid: { brightness: 0.2 } });
    expect((await apply({ kind: "ambilight" })).mode.ambilight?.brightness).toBe(0.35);
  });

  it("comes back at its level when the lights are turned on again, until another light ran", async () => {
    await apply(night, { level: 0.12 });
    const off = await apply({ kind: "off" });
    expect(off.mode.level).toBeNull();
    expect(getWorld().shellState?.lightingMode).toMatchObject({ kind: "off", sceneLevel: { level: 0.12, kind: "solid" } });

    const on = await apply({ kind: "solid" });
    expect(on.mode).toMatchObject({ level: 0.12, solid: { brightness: 0.12 } });
    expect(on.brightness).toBe(0.35);

    await apply({ kind: "off" });
    await apply({ kind: "ambilight" });
    await apply({ kind: "off" });
    expect((await apply({ kind: "solid" })).mode).toMatchObject({ level: null, solid: { brightness: 0.35 } });
  });

  it("comes back at its level after it went out with its strip", async () => {
    await dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { targets: ["usb"], origin: "user" } });
    await apply(night, { level: 0.12 });
    dropLocalOutput("unplugged");
    expect(getWorld().lighting.mode.kind).toBe("off");
    expect((await apply({ kind: "solid" })).mode).toMatchObject({ level: 0.12, solid: { brightness: 0.12 } });

    dropLocalOutput("released");
    expect((await apply({ kind: "solid" })).mode).toMatchObject({ level: null, solid: { brightness: 0.35 } });
  });
});
