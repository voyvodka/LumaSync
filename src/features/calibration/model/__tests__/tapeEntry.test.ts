import { beforeEach, describe, expect, it } from "vitest";
import i18next from "i18next";

import { entryLeds, entryOf, pickDensity, typeLeds, typeMetres } from "../tapeEntry";

const read = ({ leds, metres }: ReturnType<typeof entryOf>) => [leds, metres];

describe("a strip's length being typed", () => {
  beforeEach(() => i18next.init({ lng: "en" }));

  it("works out metres from LEDs and LEDs from metres", () => {
    expect(read(entryOf(180, 60))).toEqual(["180", "3.0"]);
    expect(read(typeLeds(entryOf(180, 60), "165"))).toEqual(["165", "2.75"]);
    expect(read(typeMetres(entryOf(180, 60), "5"))).toEqual(["300", "5"]);
    expect(read(typeMetres(entryOf(null, 60), "2,75"))).toEqual(["165", "2,75"]);
  });

  it("needs a density for metres and none for LEDs", () => {
    expect(read(typeLeds(entryOf(null, undefined), "180"))).toEqual(["180", ""]);
    const metres = typeMetres(entryOf(null, undefined), "3");
    expect(entryLeds(metres)).toBeNull();
    expect(read(pickDensity(metres, 60))).toEqual(["180", "3"]);
    // A count a device said stays right beside metres that say nothing yet.
    expect(read(typeMetres(entryOf(150, undefined), "3"))).toEqual(["150", "3"]);
  });

  it("keeps what was typed last when another density is picked", () => {
    expect(read(pickDensity(entryOf(180, 60), 30))).toEqual(["180", "6.0"]);
    expect(read(pickDensity(typeMetres(entryOf(180, 60), "3"), 144))).toEqual(["432", "3"]);
  });

  it("takes nothing that is no number, and no metres of nothing", () => {
    expect(typeLeds(entryOf(null, 60), "12a").leds).toBe("12");
    expect(typeMetres(entryOf(180, 60), "").leds).toBe("");
    expect(typeMetres(entryOf(180, 60), "0").leds).toBe("");
    expect(entryLeds(typeMetres(entryOf(180, 60), "1.2.3"))).toBeNull();
  });
});
