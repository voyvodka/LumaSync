import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEVICE_COMMANDS } from "@/shared/contracts/device";

const invokeMock = vi.hoisted(() => vi.fn<(command: string, args: unknown) => Promise<unknown>>());
vi.mock("@/shared/ipcApi", () => ({ invokeCommand: invokeMock }));

import { runSerialHealthCheck } from "../deviceConnectionApi";

describe("runSerialHealthCheck", () => {
  beforeEach(() => {
    invokeMock.mockReset().mockResolvedValue({});
  });

  // A speed changes which steps run, so it is never sent by a caller that did not pick one.
  it("sends a speed only when one is given", async () => {
    await runSerialHealthCheck("COM3");
    await runSerialHealthCheck("COM3", 500000);

    expect(invokeMock.mock.calls).toEqual([
      [DEVICE_COMMANDS.RUN_HEALTH_CHECK, { portName: "COM3" }],
      [DEVICE_COMMANDS.RUN_HEALTH_CHECK, { portName: "COM3", baudRate: 500000 }],
    ]);
  });
});
