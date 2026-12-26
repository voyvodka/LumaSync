import { describe, expect, it } from "vitest";

import { primaryStripOf, type StripSource } from "@/features/strips/model/stripSelectors";
import type { LightRow } from "@/shared/contracts/lights";
import fixture from "@/shared/contracts/__tests__/fixtures/lights.json";
import { brandRow, hueRow, stripRow } from "@/test/lights";

import { portOf, primaryStripRow, stripRows } from "../stripRows";

describe("primaryStripRow", () => {
  /** Rust makes the rows from what is saved, and picks the same strip there (`led_strips::primary_strip`). */
  it.each(fixture.primary)("is $name", ({ saved, rows, primary }) => {
    const lights = rows.map((row) => stripRow("ready", row as Partial<LightRow>));
    expect(primaryStripRow(lights)?.id ?? null).toBe(primary);
    expect(primaryStripOf(saved as unknown as StripSource)?.id ?? null).toBe(primary);
  });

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

// Taken for a strip it would get a layout, a place in the room and the settings that name no light.
describe("stripRows", () => {
  it("has the strips, one without a device too, and no light of another brand", () => {
    const later = brandRow("needsUpdate", { id: "later", brand: null });
    const waits = stripRow("noController", { id: "waits", brand: null, address: null });
    expect(stripRows([stripRow(), waits, brandRow(), later, hueRow()]).map(({ id }) => id)).toEqual(["strip-1", "waits"]);
    expect(primaryStripRow([brandRow(), later])).toBeNull();
    expect([brandRow(), later].map(portOf)).toEqual([null, null]);
  });
});

describe("portOf", () => {
  it("is a cable's alone", () => {
    expect([stripRow(), stripRow("lit", { brand: "adalight" }), stripRow("lit", { brand: "wled" }), hueRow()].map(portOf)).toEqual(["COM3", "COM3", null, null]);
  });
});
