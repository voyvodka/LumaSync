import { describe, expect, it } from "vitest";

import { outputsResult } from "@/test/lightingRuntime";
import { mockCommands } from "@/test/mockCommands";
import { acquireHueForTest, applyOutputs, releaseHueAfterTest } from "../modeApi";

const APPLIED = outputsResult();

describe("modeApi wrappers", () => {
  it("sends a choice as its kind and only the payload the caller has", async () => {
    const invokeMock = mockCommands({ apply_outputs: APPLIED });

    await applyOutputs({ mode: { kind: "solid" }, origin: "tray" }, invokeMock);
    await applyOutputs(
      { mode: { kind: "solid", solid: { r: 300, g: 1, b: 2, brightness: 0.5 } }, origin: "user" },
      invokeMock,
    );

    // Absent keeps the last colour in Rust; a default filled in here would
    // overwrite it with white.
    expect(invokeMock.mock.calls[0]).toEqual([
      "apply_outputs",
      { request: { mode: { kind: "solid" }, origin: "tray" } },
    ]);
    expect(invokeMock.mock.calls[1]?.[1]).toMatchObject({
      request: { mode: { kind: "solid", solid: { r: 255, g: 1, b: 2, brightness: 0.5 } } },
    });
  });

  it("borrows Hue for a test only when the test targets it, and always hands it back", async () => {
    const invokeMock = mockCommands({ apply_outputs: APPLIED });

    await acquireHueForTest(["usb"], invokeMock);
    expect(invokeMock).not.toHaveBeenCalled();

    await acquireHueForTest(["usb", "hue"], invokeMock);
    await releaseHueAfterTest(invokeMock);

    expect(invokeMock.mock.calls).toEqual([
      ["apply_outputs", { request: { targets: ["hue"], origin: "leaseHue", mode: undefined } }],
      ["apply_outputs", { request: { targets: [], origin: "leaseHue", mode: undefined } }],
    ]);
  });
});
