import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import type { Light } from "../lights";
import { lightName, lightSwitch, lightToFix, lightsOf, targetsAfterToggle } from "../lights";

const strip: Light = { id: "strip-1", kind: "usb", name: null, state: "lit", on: true, target: "usb", page: "strips", sink: null, leds: 164 };
const hue: Light = { id: "area-1", kind: "hue", name: null, state: "lit", on: true, target: "hue", page: "hue", sink: null, leds: null };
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
    // Its page is the way on.
    expect(lightSwitch(gone, [gone, hue])).toBeNull();
  });

  // With Hue lit, a strip just plugged in and never laid out locked every mode; leaving it out is the way on.
  it("lets go of a strip with no layout while another light can light", () => {
    const bare: Light = { ...strip, state: "noLeds" };
    expect(lightSwitch(bare, [bare, hue])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(bare, [bare])).toBeNull();
  });

  it("counts any number of lights, on any output", () => {
    const desk: Light = { ...strip, id: "strip-2" };
    // Two strips on one output go off together, so they are the last light together.
    expect(lightSwitch(strip, [strip, desk])).toEqual({ checked: true, disabled: true });
    expect(lightSwitch(strip, [strip, desk, hue])).toEqual({ checked: true, disabled: false });
  });

  // It can try for hours: the switch jumped to off by itself, and could not be used.
  it("lets go of a Hue the app is getting back, and of the strip beside it", () => {
    const back: Light = { ...hue, state: "connecting" };
    expect(lightSwitch(back, [strip, back])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(strip, [strip, back])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(back, [{ ...strip, on: false, state: "off" }, back])).toEqual({ checked: true, disabled: true });
  });

  it("lets go of a light still on its way, but not of the last one lit beside it", () => {
    const waiting: Light = { ...hue, state: "waiting" };
    expect(lightSwitch(waiting, [strip, waiting])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(strip, [strip, waiting])).toEqual({ checked: true, disabled: true });
    // A mode left on a strip that is still to connect ends.
    const opening: Light = { ...strip, state: "connecting" };
    expect(lightSwitch(opening, [opening, hue])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(hue, [opening, hue])).toEqual({ checked: true, disabled: true });
  });

  it("says what is chosen while it is still looking, and waits for the answer", () => {
    const looking: Light = { ...hue, state: "checking" };
    expect(lightSwitch(looking, [strip, looking])).toEqual({ checked: true, disabled: true });
    expect(lightSwitch({ ...looking, on: false }, [strip, looking])).toEqual({ checked: false, disabled: true });
    expect(lightSwitch({ ...strip, state: "notSetUp" }, [hue])).toEqual({ checked: false, disabled: true });
  });
});

describe("targetsAfterToggle", () => {
  it("adds and leaves out the light's own output only", () => {
    expect(targetsAfterToggle(strip, [strip, hue], ["usb", "hue"])).toEqual(["hue"]);
    const off = { ...strip, on: false };
    expect(targetsAfterToggle(off, [off, hue], ["hue"])).toEqual(["usb", "hue"]);
  });

  // Out of the session for as long as its area is waited for.
  it("keeps a Hue about to join, and leaves it out when that is what is pressed", () => {
    const waiting: Light = { ...hue, state: "waiting" };
    expect(targetsAfterToggle(strip, [strip, waiting], ["usb"])).toEqual(["hue"]);
    expect(targetsAfterToggle(waiting, [strip, waiting], ["usb"])).toEqual(["usb"]);
  });
});

describe("lightsOf", () => {
  it("counts a Hue whose area is waited for as on", () => {
    const facts = {
      id: "hue",
      name: null,
      settled: true,
      paired: true,
      configured: true,
      reachable: true,
      verdict: "reachable",
      on: false,
      missing: true,
      streaming: false,
      reconnecting: false,
      streamFailed: false,
      takenOver: false,
      waiting: false,
      leftOut: "busy",
    } as const;
    expect(lightsOf({ strips: [], hue: [facts] })[0]).toMatchObject({ state: "waiting", on: true });
    expect(lightsOf({ strips: [], hue: [{ ...facts, leftOut: null }] })[0]).toMatchObject({ state: "ready", on: false });
  });
});

describe("lightToFix", () => {
  it("is the chosen light in trouble, before one that is not chosen", () => {
    const gone: Light = { ...strip, on: false, state: "notConnected" };
    const lost: Light = { ...hue, state: "unreachable" };
    expect(lightToFix([gone, lost])).toBe(lost);
    expect(lightToFix([gone, { ...hue, on: false, state: "notSetUp" }])).toBe(gone);
    expect(lightToFix([{ ...strip, state: "notSetUp" }])).toBeNull();
  });
});

describe("lightName", () => {
  it("is the user's, else its kind's", () => {
    expect(lightName(strip, t)).toBe("lights:light.strip");
    expect(lightName({ ...strip, name: "Desk" }, t)).toBe("Desk");
  });
});
