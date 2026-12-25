import { beforeEach, describe, expect, it } from "vitest";

import {
  LIGHTING_RUNTIME_COMMANDS,
  type ApplyOutputsRequest,
  type ApplyOutputsResult,
  type LightingRuntimeSnapshot,
} from "../../src/shared/contracts/lightingRuntime";
import { LIGHTS_COMMANDS, type LightCommandResult, type RetryLightStatusCode } from "../../src/shared/contracts/lights";
import { dispatch } from "../dispatch";
import { __resetMockLightingRuntime } from "../handlers/lighting";
import { SCENARIOS } from "../scenarios";
import { getWorld, mutate, setWorld } from "../state";

const apply = (request: Omit<ApplyOutputsRequest, "origin">) =>
  dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request: { ...request, origin: "user" } }) as Promise<ApplyOutputsResult>;
const retry = async () =>
  ((await dispatch(LIGHTS_COMMANDS.RETRY_LIGHT, { id: "hue" })) as LightCommandResult<RetryLightStatusCode>).status.code;
const runtime = () => dispatch(LIGHTING_RUNTIME_COMMANDS.GET_LIGHTING_RUNTIME) as Promise<LightingRuntimeSnapshot>;

describe("retry_light, on Hue", () => {
  beforeEach(() => {
    __resetMockLightingRuntime();
    setWorld(SCENARIOS.furnished.build());
    mutate((w) => {
      w.serial.connectedPort = "COM-MOCK";
    });
  });

  it("opens no stream while Off, and none for a Hue that is switched off", async () => {
    await apply({ mode: { kind: "off" } });
    expect(await retry()).toBe("LIGHT_RETRYING");
    expect(getWorld().hue.streaming).toBe(false);

    await apply({ mode: { kind: "solid" }, lights: { hue: false } });
    expect(await retry()).toBe("LIGHT_SWITCHED_OFF");
    expect((await runtime()).activeTargets).toEqual(["usb"]);
  });

  it("brings Hue back into the mode that goes on without it, once the bridge takes it", async () => {
    mutate((w) => {
      w.hue.streaming = false;
      w.hue.credentialValid = false;
    });
    await apply({ mode: { kind: "solid" } });
    expect(await runtime()).toMatchObject({ activeTargets: ["usb"], hueHeldOutReason: "auth", missingTargets: ["hue"] });

    await retry();
    expect(await runtime()).toMatchObject({ activeTargets: ["usb"], hueHeldOutReason: "auth", missingTargets: ["hue"] });

    mutate((w) => {
      w.hue.credentialValid = true;
    });
    await retry();
    expect(await runtime()).toMatchObject({ activeTargets: ["usb", "hue"], hueHeldOutReason: null, missingTargets: [] });
  });
});
