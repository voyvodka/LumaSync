import { describe, expect, it } from "vitest";

import { stripRow } from "@/test/lights";

import { hardwareChange, hardwareOf } from "../lightHardware";

describe("a strip's hardware beside its row", () => {
  it("reads the firmware from the brand", () => {
    expect(hardwareOf(stripRow("lit", { hardware: { colorOrder: "grb" } }))).toEqual({ colorOrder: "grb", firmwareProfile: "lumasync-v1" });
    expect(hardwareOf(stripRow("lit", { brand: "adalight" }))).toEqual({ firmwareProfile: "adalight" });
  });

  it("asks for the firmware as the brand, and for a field to be cleared by its null", () => {
    expect(hardwareChange({ firmwareProfile: "adalight" })).toEqual({ brand: "adalight" });
    expect(hardwareChange({ colorOrder: undefined, chipType: "sk6812-rgbw" })).toEqual({ hardware: { colorOrder: null, chipType: "sk6812-rgbw" } });
    expect(hardwareChange({ firmwareProfile: "lumasync-v1", serialBaud: 500_000 })).toEqual({ brand: "lumasync", hardware: { serialBaud: 500_000 } });
  });
});
