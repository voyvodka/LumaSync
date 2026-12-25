import { beforeEach, describe, expect, it } from "vitest";

import {
  LIGHTING_RUNTIME_COMMANDS,
  type ApplyOutputsRequest,
  type ApplyOutputsResult,
} from "../../src/shared/contracts/lightingRuntime";
import { dispatch } from "../dispatch";
import { __resetMockLightingRuntime } from "../handlers/lighting";
import { SCENARIOS } from "../scenarios";
import { getWorld, mutate, setWorld } from "../state";

const apply = (request: ApplyOutputsRequest) =>
  dispatch(LIGHTING_RUNTIME_COMMANDS.APPLY_OUTPUTS, { request }) as Promise<ApplyOutputsResult>;
const restart = () => dispatch(LIGHTING_RUNTIME_COMMANDS.RESTART_HUE_OUTPUT) as Promise<ApplyOutputsResult>;

describe("restart_hue_output", () => {
  beforeEach(() => {
    __resetMockLightingRuntime();
    setWorld(SCENARIOS.furnished.build());
    mutate((w) => {
      w.serial.connectedPort = "COM-MOCK";
    });
  });

  it("answers that nothing runs while Off, and opens no stream", async () => {
    await apply({ mode: { kind: "off" }, origin: "user" });

    const result = await restart();

    expect(result.status.code).toBe("OUTPUTS_NOTHING_RUNNING");
    expect(getWorld().hue.streaming).toBe(false);
  });

  it("adds Hue to the running mode and saves it", async () => {
    await apply({ mode: { kind: "solid" }, targets: ["usb"], origin: "user" });

    const result = await restart();

    expect(result.status.code).toBe("OUTPUTS_APPLIED");
    expect(result.snapshot.activeTargets).toEqual(["usb", "hue"]);
    expect(getWorld().shellState?.lastOutputTargets).toEqual(["usb", "hue"]);
  });

  it("keeps the strip and names the reason when the bridge refuses", async () => {
    await apply({ mode: { kind: "solid" }, targets: ["usb", "hue"], origin: "user" });
    mutate((w) => {
      w.hue.credentialValid = false;
    });

    const result = await restart();

    expect(result.status.code).toBe("OUTPUTS_APPLIED_PARTIAL");
    expect(result.outcome.hueLeftOut).toBe("auth");
    expect(result.snapshot.activeTargets).toEqual(["usb"]);
    expect(result.snapshot.hueHeldOutReason).toBe("auth");
    expect(result.snapshot.missingTargets).toEqual(["hue"]);

    mutate((w) => {
      w.hue.credentialValid = true;
    });
    expect((await restart()).snapshot.missingTargets).toEqual([]);
  });
});
