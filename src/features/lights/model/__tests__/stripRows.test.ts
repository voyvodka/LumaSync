import { describe, expect, it } from "vitest";

import { hueRow, stripRow } from "@/test/lights";

import { portOf, primaryStripRow } from "../stripRows";

describe("primaryStripRow", () => {
  it("is the first strip switched on, else the first, and never Hue", () => {
    const [off, on] = [stripRow("off", { id: "a", enabled: false }), stripRow("lit", { id: "b" })];
    expect(primaryStripRow([hueRow(), off, on])?.id).toBe("b");
    expect(primaryStripRow([off, stripRow("off", { id: "b", enabled: false })])?.id).toBe("a");
    expect(primaryStripRow([hueRow()])).toBeNull();
  });

  // Every strip reads off then, and the first of them was taken for the one Rust goes by.
  it("stays the same strip while the outputs leave the strips out", () => {
    const [other, chosen] = [stripRow("off", { id: "a", enabled: false }), stripRow("off", { id: "b" })];
    expect(primaryStripRow([other, chosen])?.id).toBe("b");
    // One with a layout and no device is on by itself, and never by its switch.
    expect(primaryStripRow([stripRow("noController", { id: "c", on: false }), stripRow("lit", { id: "b" })])?.id).toBe("c");
  });
});

describe("portOf", () => {
  it("is a cable's alone", () => {
    expect([stripRow(), stripRow("lit", { brand: "adalight" }), stripRow("lit", { brand: "wled" }), hueRow()].map(portOf)).toEqual(["COM3", "COM3", null, null]);
  });
});
