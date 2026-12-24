import { describe, expect, it } from "vitest";

import { frameHandles, handleCursor, handleTargets, rotationToward } from "../SelectionFrame";

describe("handleCursor", () => {
  it("turns with the piece", () => {
    expect(handleCursor("e", 0)).toBe("ew-resize");
    expect(handleCursor("e", 90)).toBe("ns-resize");
    expect(handleCursor("n", 45)).toBe("nesw-resize");
    expect(handleCursor("ne", 45)).toBe("ew-resize");
  });
});

describe("rotationToward", () => {
  it("reads up as unturned and steps by 15° unless free", () => {
    expect(rotationToward(0, -10, false)).toBe(0);
    expect(rotationToward(10, 0, false)).toBe(90);
    expect(rotationToward(10, -1, false)).toBe(90);
    expect(rotationToward(10, -1, true)).toBe(84);
  });
});

describe("frameHandles", () => {
  it("draws every handle while both sides hold two apart", () => {
    expect(frameHandles(200, 24)).toHaveLength(8);
    expect(frameHandles(24, 200)).toHaveLength(8);
  });

  // Paired corner and middle marks overlapped over a TV 8 cm deep and hid it.
  it("keeps one handle at each end of a thin piece, whichever way it is long", () => {
    expect(frameHandles(200, 23)).toEqual(["w", "e"]);
    expect(frameHandles(23, 200)).toEqual(["n", "s"]);
    expect(frameHandles(20, 12)).toEqual(["w", "e"]);
  });
});

describe("handleTargets", () => {
  it("gives a thin piece's end the full 32 px, with no corner beside it", () => {
    expect(handleTargets(200, 8, false)).toEqual({ "--mid-x": "32px", "--mid-y": "32px" });
    expect(handleTargets(12, 200, true)).toMatchObject({ "--mid-x": "32px" });
  });

  it("gives a middle handle the full 32 px only where the side leaves it beside the corners", () => {
    expect(handleTargets(200, 24, false)).toEqual({ "--mid-x": "32px", "--mid-y": "16px" });
  });

  // The knob sits 18 px above the front handle.
  it("turns the front handle into a deep piece, and keeps its height on a shallow one", () => {
    expect(handleTargets(100, 64, true)).toMatchObject({ "--front-top": "calc(50% + -8px)", "--front-h": "32px" });
    expect(handleTargets(100, 63, true)).toMatchObject({ "--front-top": "calc(50% + -12px)", "--front-h": "24px" });
  });
});
