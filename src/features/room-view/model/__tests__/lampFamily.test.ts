import { describe, expect, it } from "vitest";

import { HUE_FIXTURES } from "@/shared/contracts/roomMap";

import archetypes from "../../../../../src-tauri/src/commands/hue/fixtures/lamp_archetypes.json";

import { channelLampFamily, FIXTURE_ORDER, lampFamily } from "../lampFamily";

describe("lampFamily", () => {
  it("groups the bridge's archetypes by shape", () => {
    expect(lampFamily("hue_play")).toBe("playBar");
    expect(lampFamily("floor_shade")).toBe("floorLamp");
    expect(lampFamily("pendant_round")).toBe("pendant");
    expect(lampFamily("hue_go")).toBe("go");
    expect(lampFamily("hue_iris")).toBe("iris");
    expect(lampFamily("hue_bloom")).toBe("bloom");
  });

  // Every archetype CLIP v2 gives a light; `areas/place.rs` holds the heights to the same table.
  it.each(Object.entries(archetypes).flatMap(([look, words]) => words.map((word) => [word, look])))("draws %s as %s", (word, look) => {
    expect(lampFamily(word)).toBe(look);
  });

  it("draws a light of several colours as a strip when its word says nothing", () => {
    for (const word of ["something_new", "unknown_archetype", "", null, undefined]) expect(lampFamily(word, 5)).toBe("lightstrip");
    // A word it knows stands, however many colours the light has.
    expect(lampFamily("hue_signe", 5)).toBe("signe");
    expect(lampFamily("candle_bulb", 5)).toBe("bulb");
  });

  it("draws a word it does not know, or none, as a bulb", () => {
    expect(lampFamily("sultan_bulb")).toBe("bulb");
    expect(lampFamily("something_new")).toBe("bulb");
    expect(lampFamily(null)).toBe("bulb");
  });

  it("takes a channel's shape from the first light that names a fixture", () => {
    expect(channelLampFamily(["a", "b"], { a: "sultan_bulb", b: "hue_play" })).toBe("playBar");
    expect(channelLampFamily(["a"], {})).toBe("bulb");
    expect(channelLampFamily(["a"], { a: "something_new" }, new Map([["a", 3]]))).toBe("lightstrip");
  });

  it("lists every fixture in the picker, once", () => {
    expect([...FIXTURE_ORDER].sort()).toEqual(Object.values(HUE_FIXTURES).sort());
  });
});
