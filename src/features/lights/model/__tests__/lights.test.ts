import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import type { Light } from "../lights";
import { lightName, lightSwitch, targetsAfterToggle } from "../lights";

const strip: Light = { id: "strip-1", kind: "usb", name: null, state: "lit", on: true, target: "usb", page: "strips" };
const hue: Light = { id: "area-1", kind: "hue", name: null, state: "lit", on: true, target: "hue", page: "hue" };
const t = ((key: string) => key) as unknown as TFunction;

describe("lightSwitch", () => {
  it("follows the choice while more than one can light", () => {
    expect(lightSwitch(strip, [strip, hue])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch({ ...hue, on: false, state: "off" }, [strip, hue])).toEqual({ checked: false, disabled: false });
  });

  // The strip is chosen and unplugged: turning Hue off would leave nothing lit.
  it("keeps the last light that can light on", () => {
    const gone: Light = { ...strip, state: "notConnected" };
    expect(lightSwitch(hue, [gone, hue])).toEqual({ checked: true, disabled: true });
    expect(lightSwitch(gone, [gone, hue])).toEqual({ checked: false, disabled: true });
  });

  // With Hue lit, a strip just plugged in and never laid out locked every mode; leaving it out is the way on.
  it("lets go of a strip with no layout while another light can light", () => {
    const bare: Light = { ...strip, state: "noLeds" };
    expect(lightSwitch(bare, [bare, hue])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(bare, [bare]).disabled).toBe(true);
  });

  it("counts any number of lights, on any output", () => {
    const desk: Light = { ...strip, id: "strip-2" };
    // Two strips on one output go off together, so they are the last light together.
    expect(lightSwitch(strip, [strip, desk]).disabled).toBe(true);
    expect(lightSwitch(strip, [strip, desk, hue]).disabled).toBe(false);
  });
});

describe("targetsAfterToggle", () => {
  it("adds and leaves out the light's own output only", () => {
    expect(targetsAfterToggle(strip, ["usb", "hue"])).toEqual(["hue"]);
    expect(targetsAfterToggle({ ...strip, on: false }, ["hue"])).toEqual(["usb", "hue"]);
  });
});

describe("lightName", () => {
  it("is the user's, else its kind's", () => {
    expect(lightName(strip, t)).toBe("lights:light.strip");
    expect(lightName({ ...strip, name: "Desk" }, t)).toBe("Desk");
  });
});
