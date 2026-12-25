import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { hueLight, hueRow, stripLight, stripRow } from "@/test/lights";

import { lightName, lightSwitch, lightToFix, lightsOf, targetsAfterToggle } from "../lights";

const strip = stripLight("lit");
const hue = hueLight("lit");
const t = ((key: string) => key) as unknown as TFunction;

describe("lightSwitch", () => {
  it("follows the choice while more than one can light", () => {
    expect(lightSwitch(strip, [strip, hue])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(hueLight("off"), [strip, hueLight("off")])).toEqual({ checked: false, disabled: false });
  });

  // The strip is chosen and unplugged: turning Hue off would leave nothing lit.
  it("keeps the last light that can light on", () => {
    const gone = stripLight("notConnected");
    expect(lightSwitch(hue, [gone, hue])).toEqual({ checked: true, disabled: true });
    // Its page is the way on.
    expect(lightSwitch(gone, [gone, hue])).toBeNull();
  });

  // With Hue lit, a strip just plugged in and never laid out locked every mode; leaving it out is the way on.
  it("lets go of a strip with no layout while another light can light", () => {
    const bare = stripLight("noLeds");
    expect(lightSwitch(bare, [bare, hue])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(bare, [bare])).toBeNull();
  });

  it("counts any number of lights, on any output", () => {
    const desk = stripLight("lit", { id: "strip-2" });
    // Two strips on one output go off together, so they are the last light together.
    expect(lightSwitch(strip, [strip, desk])).toEqual({ checked: true, disabled: true });
    expect(lightSwitch(strip, [strip, desk, hue])).toEqual({ checked: true, disabled: false });
  });

  // The output is on already: a press would have changed nothing.
  it("has no press to offer for a strip that is off beside one on the same output", () => {
    const desk = stripLight("off", { id: "strip-2" });
    expect(lightSwitch(desk, [strip, desk, hue])).toEqual({ checked: false, disabled: true });
    expect(lightSwitch(desk, [stripLight("off"), desk, hue])).toEqual({ checked: false, disabled: false });
  });

  // It can try for hours: the switch jumped to off by itself, and could not be used.
  it("lets go of a Hue the app is getting back, and of the strip beside it", () => {
    const back = hueLight("unreachable", { reason: null });
    expect(lightSwitch(back, [strip, back])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(strip, [strip, back])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(back, [stripLight("off"), back])).toEqual({ checked: true, disabled: true });
  });

  it("lets go of a light still on its way, but not of the last one lit beside it", () => {
    const waiting = hueLight("waiting");
    expect(lightSwitch(waiting, [strip, waiting])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(strip, [strip, waiting])).toEqual({ checked: true, disabled: true });
    // A mode left on a strip that is still to connect ends.
    const opening = stripLight("connecting");
    expect(lightSwitch(opening, [opening, hue])).toEqual({ checked: true, disabled: false });
    expect(lightSwitch(hue, [opening, hue])).toEqual({ checked: true, disabled: true });
  });
});

describe("targetsAfterToggle", () => {
  it("adds and leaves out the light's own output only", () => {
    expect(targetsAfterToggle(strip, [strip, hue], ["usb", "hue"])).toEqual(["hue"]);
    const off = stripLight("off");
    expect(targetsAfterToggle(off, [off, hue], ["hue"])).toEqual(["usb", "hue"]);
  });

  // Out of the session for as long as its area is waited for.
  it("keeps a Hue about to join, and leaves it out when that is what is pressed", () => {
    const waiting = hueLight("waiting");
    expect(targetsAfterToggle(strip, [strip, waiting], ["usb"])).toEqual(["hue"]);
    expect(targetsAfterToggle(waiting, [strip, waiting], ["usb"])).toEqual(["usb"]);
  });
});

describe("lightsOf", () => {
  // Nothing puts Hue back by itself, so one press has to be enough.
  it("has the switch of a light the session lost by itself off, but not one it waits for", () => {
    const [ready, waiting, lost] = (["ready", "waiting", "unreachable"] as const).map((way) => lightsOf([hueRow(way)], ["hue"])[0]);
    expect(ready).toMatchObject({ on: false, word: "lights:state.ready" });
    expect(waiting).toMatchObject({ on: true, word: "lights:state.waiting" });
    expect(lost).toMatchObject({ on: true, word: "lights:state.unreachable" });
    expect(lightsOf([stripRow("ready"), hueRow("ready")], ["hue"])[0]).toMatchObject({ on: true });
  });

  it("says what each is connected as, whatever it is", () => {
    const rows = [
      stripRow("lit", { id: "tv", deviceName: "CH340 USB Serial" }),
      stripRow("ready", { id: "shelf", brand: "wled", address: "10.0.0.5", deviceName: null }),
      hueRow("lit", { deviceName: "Hue Bridge" }),
    ];
    expect(lightsOf(rows).map(({ kind, target, page, device }) => ({ kind, target, page, device }))).toEqual([
      { kind: "usb", target: "usb", page: "strips", device: "CH340 USB Serial" },
      { kind: "wled", target: "usb", page: "strips", device: "10.0.0.5" },
      { kind: "hue", target: "hue", page: "hue", device: null },
    ]);
  });
});

describe("lightToFix", () => {
  it("is the chosen light in trouble, before one that is not chosen", () => {
    const gone = stripLight("noController", { on: false });
    const lost = hueLight("unreachable");
    expect(lightToFix([gone, lost])).toBe(lost);
    expect(lightToFix([gone, hueLight("off")])).toBe(gone);
    expect(lightToFix([stripLight("off")])).toBeNull();
    expect(lightToFix([])).toBeNull();
  });
});

describe("lightName", () => {
  it("is the user's, else its kind's, numbered where there are several", () => {
    expect(lightName(strip, t)).toBe("lights:light.strip");
    const rows = [stripRow("lit", { id: "a" }), hueRow(), stripRow("lit", { id: "b" }), stripRow("lit", { id: "c", name: "Desk" })];
    expect(lightsOf(rows).map((light) => lightName(light, t))).toEqual(["lights:light.strip 1", "lights:light.hue", "lights:light.strip 2", "Desk"]);
  });
});
