import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import type { LightRow } from "@/shared/contracts/lights";
import { brandRow, hueLight, hueRow, stripLight, stripRow } from "@/test/lights";

import { hasOwnLight, lightName, lightSwitch, lightToFix, lightsOf, noneIsOn, paintedCount, savedStripId, type Light } from "../lights";

const strip = stripLight("lit");
const hue = hueLight("lit");
const t = ((key: string) => key) as unknown as TFunction;

const [bars, later] = lightsOf([brandRow(), brandRow("needsUpdate", { id: "later", brand: null })]) as [Light, Light];

describe("lightSwitch", () => {
  it("is each light's own, whatever the others are", () => {
    const desk = stripLight("off", { id: "strip-2" });
    expect(lightSwitch(strip)).toBe(true);
    // Beside a strip that is on it had nothing to press: the two shared one switch.
    expect(lightSwitch(desk)).toBe(false);
  });

  // It was held on: the user could end the mode and not say that this light stays dark.
  it("lets go of the last light that is on", () => {
    expect(lightSwitch(strip)).toBe(true);
  });

  // It can try for hours: the switch jumped to off by itself, and could not be used.
  it("stays as the user left it while a light is on its way", () => {
    for (const way of [hueLight("waiting"), hueLight("unreachable", { reason: null }), stripLight("connecting")]) {
      expect(lightSwitch(way)).toBe(true);
    }
  });

  it("is not there for a light whose way on is its page", () => {
    const gone = stripLight("notConnected");
    expect(lightSwitch(gone)).toBeNull();
  });

  // It locked every mode while it was on, so alone it had none.
  it("is there for a strip with no layout, which is lit in one colour", () => {
    expect(lightSwitch(stripLight("oneColour"))).toBe(true);
    expect(lightSwitch(stripLight("ready", { reason: "setZoneCount" }))).toBe(true);
  });

  it("is not there for a light this build does not drive", () => {
    expect([bars, later].map((light) => lightSwitch(light))).toEqual([null, null]);
  });
});

describe("noneIsOn", () => {
  it("is so with lights that are all switched off, and not without any", () => {
    expect(noneIsOn([stripLight("off"), hueLight("off")])).toBe(true);
    expect(noneIsOn([stripLight("off"), hue])).toBe(false);
    // Unplugged and still on: that one is missing, not switched off.
    expect(noneIsOn([stripLight("notConnected"), hueLight("off")])).toBe(false);
    expect(noneIsOn([])).toBe(false);
  });

  // A bridge that was just paired: the guide went on to "turn on Ambilight", which no switch makes work.
  it("does not count a Hue whose setup is not finished", () => {
    const [bridge] = lightsOf([hueRow("off")], [], null, false);
    expect(noneIsOn([bridge!])).toBe(false);
    expect(noneIsOn([bridge!, stripLight("off")])).toBe(true);
    // Switched on, its own word says what is missing.
    expect(lightsOf([hueRow("noLights")], [], null, false)[0]).toMatchObject({ unfinished: null, tone: "fault" });
  });
});

// "Every light is off" over lights that have no switch left nothing to press.
describe("lights this build does not drive", () => {
  it("are none that are switched off, and none it could light", () => {
    expect(noneIsOn([bars, later])).toBe(false);
    expect(noneIsOn([bars, stripLight("off")])).toBe(true);
    expect(hasOwnLight([bars, later])).toBe(false);
    expect(hasOwnLight([bars, stripLight("notConnected")])).toBe(true);
  });

  it("are put right last, by an update, and not at all where that may not help", () => {
    const [bridge] = lightsOf([hueRow("off")], [], null, false);
    expect(lightToFix([bars, later, bridge!])).toMatchObject({ id: "hue" });
    expect(lightToFix([bars, later])).toBe(later);
    expect(lightToFix([bars])).toBeNull();
  });

  it("go by their brand, numbered by it, and open their own page", () => {
    const rows = [stripRow(), brandRow(), brandRow("notSupported", { id: "b" }), brandRow("notSupported", { id: "c", brand: "beelight" }), brandRow("needsUpdate", { id: "d", brand: null })];
    const lights = lightsOf(rows);
    expect(lights.map((light) => lightName(light, t))).toEqual(["lights:light.strip", "Govee 1", "Govee 2", "Lytmi", "lights:light.other"]);
    expect(lights[1]).toMatchObject({ kind: "brand", page: "strips", device: "10.0.0.7", on: false, tone: "fault" });
    expect(savedStripId(lights[1]!)).toBe("bars");
    // A name of its own is told by its maker, and its maker's name by what it calls itself.
    const own = { brand: "nanoleaf", deviceName: "Shapes", address: "10.0.0.8" } as const;
    expect(lightsOf([brandRow("lit", { ...own, name: "Wall" }), brandRow("lit", { ...own, id: "b" })]).map(({ device }) => device)).toEqual(["Nanoleaf", "Shapes"]);
    // Two drivers of one maker.
    const twins = lightsOf([brandRow("notSupported", { brand: "robobloq" }), brandRow("notSupported", { id: "b", brand: "robobloq_serial" })]);
    expect(twins.map((light) => lightName(light, t))).toEqual(["Robobloq 1", "Robobloq 2"]);
  });

  it("go by what Rust says each is called: one of several on a device by its own name, a controller by what it runs", () => {
    const device = { partKind: null, model: null, shape: "chain", sides: null, settings: {}, counts: [], countFrom: null, hint: null, confirmed: true, colorOrder: null } as const;
    const part = (id: string, name: string) => brandRow("lit", { id, brand: "openrgb", deviceName: name, device: { ...device, counts: [], called: name } });
    const runs = { ...device, counts: [], called: "ESPHome", settings: { variant: "drgb" } } as const;
    const box = (patch: Partial<LightRow>) => brandRow("lit", { brand: "ddp", device: { ...runs, counts: [] }, ...patch });
    const lights = lightsOf([part("a", "Corsair Vengeance"), part("b", "Logitech G915"), part("c", "Corsair Vengeance"), box({ id: "d" }), box({ id: "e", name: "Shelf" })]);
    expect(lights.map((light) => lightName(light, t))).toEqual(["Corsair Vengeance 1", "Logitech G915", "Corsair Vengeance 2", "ESPHome 1", "Shelf"]);
    expect(lights.map((light) => light.device)).toEqual(["OpenRGB", "OpenRGB", "OpenRGB", null, "ESPHome"]);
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
    expect(lightsOf(rows).map(({ kind, page, device }) => ({ kind, page, device }))).toEqual([
      { kind: "usb", page: "strips", device: "CH340 USB Serial" },
      { kind: "wled", page: "strips", device: "10.0.0.5" },
      { kind: "hue", page: "hue", device: null },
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

  it("is a Hue whose setup is not finished, where no light is in trouble", () => {
    const [desk, bridge] = lightsOf([stripRow("off"), hueRow("off")], [], null, false);
    expect(lightToFix([desk!, bridge!])).toMatchObject({ id: "hue", page: "hue", word: "lights:state.notSetUp" });
    expect(bridge).toMatchObject({ word: "lights:state.off", tone: "rest" });
    const gone = stripLight("notConnected");
    expect(lightToFix([gone, bridge!])).toBe(gone);
  });
});

describe("lightName", () => {
  it("is the user's, else its kind's, numbered where there are several", () => {
    expect(lightName(strip, t)).toBe("lights:light.strip");
    const rows = [stripRow("lit", { id: "a" }), hueRow(), stripRow("lit", { id: "b" }), stripRow("lit", { id: "c", name: "Desk" })];
    expect(lightsOf(rows).map((light) => lightName(light, t))).toEqual(["lights:light.strip 1", "lights:light.hue", "lights:light.strip 2", "Desk"]);
  });
});

it("counts the painted lights that are there, the lamps of the area on show among them", () => {
  const one = [{ from: 0, to: 10_000, r: 1, g: 2, b: 3 }];
  const painted = { "strip-1": one, gone: one, "hue:a": one, "hue:left": one };
  expect(paintedCount(painted, [stripLight()], new Set())).toBe(1);
  expect(paintedCount(painted, [stripLight(), hueLight()], new Set(["hue:a", "hue:b"]))).toBe(2);
  expect(paintedCount(undefined, [stripLight()], new Set(["hue:a"]))).toBe(0);
});
