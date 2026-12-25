import { describe, expect, it } from "vitest";

import { hueRow, stripRow } from "@/test/lights";

import { portOf, primaryStripRow } from "../stripRows";

describe("primaryStripRow", () => {
  it("is the first strip switched on, else the first, and never Hue", () => {
    const [off, on] = [stripRow("off", { id: "a" }), stripRow("lit", { id: "b" })];
    expect(primaryStripRow([hueRow(), off, on])?.id).toBe("b");
    expect(primaryStripRow([off, stripRow("off", { id: "b" })])?.id).toBe("a");
    expect(primaryStripRow([hueRow()])).toBeNull();
  });
});

describe("portOf", () => {
  it("is a cable's alone", () => {
    expect([stripRow(), stripRow("lit", { brand: "adalight" }), stripRow("lit", { brand: "wled" }), hueRow()].map(portOf)).toEqual(["COM3", "COM3", null, null]);
  });
});
