import { describe, expect, it } from "vitest";

import { outputAvailability, type OutputAvailabilityInput } from "../outputAvailability";

const strip = (on: boolean) => ({ kind: "usb" as const, on });
const hue = (on: boolean) => ({ kind: "hue" as const, on });
const says = (patch: Partial<OutputAvailabilityInput>) =>
  outputAvailability({
    lights: [],
    localOutputConnected: false,
    hueConfigured: false,
    hueReachable: false,
    hueProbeVerdict: null,
    bootstrapDone: true,
    ...patch,
  });
const BRIDGE = { hueConfigured: true, hueReachable: true, hueProbeVerdict: "reachable" as const };

describe("outputAvailability", () => {
  // It read as "no output", which asks for a strip to a user who has two.
  it("says that every light is off, whatever is connected", () => {
    expect(says({ lights: [strip(false), hue(false)], ...BRIDGE })).toBe("off");
    expect(says({ lights: [strip(false)], localOutputConnected: true })).toBe("off");
    expect(says({})).toBe("none");
  });

  it("counts a bridge that answers only while Hue is on", () => {
    expect(says({ lights: [strip(true), hue(true)], ...BRIDGE })).toBe("ready");
    expect(says({ lights: [strip(true), hue(false)], ...BRIDGE })).toBe("none");
    expect(says({ lights: [strip(true), hue(false)], ...BRIDGE, localOutputConnected: true })).toBe("ready");
  });

  it("waits for the launch and for the bridge's first answer", () => {
    expect(says({ bootstrapDone: false })).toBe("checking");
    expect(says({ lights: [hue(true)], hueConfigured: true })).toBe("checking");
  });
});
