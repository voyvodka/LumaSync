import { describe, expect, it } from "vitest";

import { lightsOf } from "@/features/lights/model/lights";
import { brandRow, hueLight, hueRow, stripLight } from "@/test/lights";

import { outputAvailability, type OutputAvailabilityInput } from "../outputAvailability";

const strip = (on: boolean) => stripLight(on ? "ready" : "off");
const hue = (on: boolean) => hueLight(on ? "ready" : "off");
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

  // A port takes two seconds to open, and for that long the only strip was "No lights connected yet".
  it("waits for a strip that is on and still opening", () => {
    const opening = stripLight("connecting");
    expect(says({ lights: [opening] })).toBe("checking");
    expect(says({ lights: [opening, hue(false)], ...BRIDGE })).toBe("checking");
    expect(says({ lights: [opening, hue(true)], ...BRIDGE })).toBe("ready");
    // Let go of while it opens, and one that has answered, are not waited for.
    expect(says({ lights: [stripLight("connecting", { on: false })] })).toBe("off");
    expect(says({ lights: [stripLight("openFailed")] })).toBe("none");
    // Hue's own answer is the probe's.
    expect(says({ lights: [hueLight("waiting")], ...BRIDGE, hueReachable: false, hueProbeVerdict: "unreachable" })).toBe("none");
  });

  it("says of a paired bridge with no area that nothing is there, not that it is off", () => {
    const [unfinished] = lightsOf([hueRow("off")], [], null, false);
    expect(says({ lights: [unfinished!] })).toBe("none");
    expect(says({ lights: [strip(false), unfinished!] })).toBe("off");
  });

  it("says of a light this build does not drive that nothing is there: it has no switch to press", () => {
    const [bars] = lightsOf([brandRow()]);
    expect(says({ lights: [bars!] })).toBe("none");
    expect(says({ lights: [bars!, strip(false)] })).toBe("off");
  });

  it("waits for the launch and for the bridge's first answer", () => {
    expect(says({ bootstrapDone: false })).toBe("checking");
    expect(says({ lights: [hue(true)], hueConfigured: true })).toBe("checking");
  });
});
