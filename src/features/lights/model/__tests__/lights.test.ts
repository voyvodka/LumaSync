import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { hueLight, hueRow, stripLight, stripRow } from "@/test/lights";

import { UNSAVED_STRIP_ID, lightName, lightSwitch, lightToFix, lightsOf, noneIsOn } from "../lights";

const strip = stripLight("lit");
const hue = hueLight("lit");
const t = ((key: string) => key) as unknown as TFunction;

describe("lightSwitch", () => {
  it("is each light's own, whatever the others are", () => {
    const desk = stripLight("off", { id: "strip-2" });
    expect(lightSwitch(strip, [strip, desk, hue])).toBe(true);
    // Beside a strip that is on it had nothing to press: the two shared one switch.
    expect(lightSwitch(desk, [strip, desk, hue])).toBe(false);
  });

  // It was held on: the user could end the mode and not say that this light stays dark.
  it("lets go of the last light that is on", () => {
    expect(lightSwitch(strip, [strip])).toBe(true);
    expect(lightSwitch(strip, [strip, hueLight("off")])).toBe(true);
  });

  // It can try for hours: the switch jumped to off by itself, and could not be used.
  it("stays as the user left it while a light is on its way", () => {
    for (const way of [hueLight("waiting"), hueLight("unreachable", { reason: null }), stripLight("connecting")]) {
      expect(lightSwitch(way, [way, strip])).toBe(true);
    }
  });

  it("is not there for a light whose way on is its page", () => {
    const gone = stripLight("notConnected");
    expect(lightSwitch(gone, [gone, hue])).toBeNull();
  });

  // With Hue lit, a strip just plugged in and never laid out locked every mode; leaving it out is the way on.
  it("lets go of a strip with no layout beside another light", () => {
    const bare = stripLight("noLeds");
    expect(lightSwitch(bare, [bare, hue])).toBe(true);
    expect(lightSwitch(bare, [bare])).toBeNull();
  });

  it("is not there for a strip nobody saved, which has no id to switch it by", () => {
    const unsaved = stripLight("ready", { id: UNSAVED_STRIP_ID });
    expect(lightSwitch(unsaved, [unsaved, hue])).toBeNull();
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
