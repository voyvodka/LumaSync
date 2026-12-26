import { describe, expect, it } from "vitest";

import { LIGHT_REASON, type LightRow } from "@/shared/contracts/lights";
import fixture from "@/shared/contracts/__tests__/fixtures/lights.json";
import en from "@/locales/en/lights";
import tr from "@/locales/tr/lights";
import { brandRow, hueRow, stripRow } from "@/test/lights";

import { LIGHT_VIEW, leadsOn, lightViewOf, lightWhyOf, needsLeds } from "../lightState";

const view = (row: LightRow) => Object.entries(LIGHT_VIEW).find(([, view]) => view === lightViewOf(row))?.[0];

describe("lightViewOf", () => {
  it.each<[string, LightRow, string]>([
    ["gets light", stripRow("lit"), "lit"],
    ["could get light", stripRow("ready"), "ready"],
    ["the user switched it off", stripRow("off"), "off"],
    // Its switch says on, so "Off" would be a riddle; the way on is its page.
    ["it was let go of", stripRow("off", { on: true }), "notConnected"],
    ["it is unplugged", stripRow("notConnected"), "notConnected"],
    ["its cable is being opened", stripRow("connecting"), "connecting"],
    ["its port is another app's", stripRow("openFailed"), "openFailed"],
    ["its port asks to be plugged in again", stripRow("openFailed", { reason: "replug" }), "openFailed"],
    ["nobody set its LEDs up and it takes none", stripRow("noLeds"), "noLeds"],
    ["nobody set its LEDs up and it is lit in one colour", stripRow("oneColour"), "oneColour"],
    ["it has a layout and no controller", stripRow("noController", { brand: null }), "noController"],
    ["a newer build added it", stripRow("needsUpdate", { brand: null }), "needsUpdate"],
    ["this build does not offer its brand", brandRow(), "notSupported"],
    // A cable can go silent too: the word names no network.
    ["what is sent to it does not arrive", stripRow("unreachable", { reason: null }), "unreachable"],
    ["it did not start", stripRow("stopped"), "stopped"],
    ["the bridge does not answer", hueRow("unreachable"), "unreachable"],
    ["the stream is being got back", hueRow("unreachable", { reason: null }), "connecting"],
    ["the launch waits for a held area", hueRow("waiting"), "waiting"],
    ["the launch gave a held area up", hueRow("usedElsewhere", { state: "blocked", reason: "held" }), "usedElsewhere"],
    ["another app took the area", hueRow("usedElsewhere"), "usedElsewhere"],
    ["the key is refused", hueRow("repair"), "repair"],
    ["no area is chosen, or it is empty", hueRow("noLights"), "noLights"],
    ["the stream stopped", hueRow("streamStopped"), "streamStopped"],
  ])("when %s", (_when, row, expected) => {
    expect(view(row)).toBe(expected);
  });

  it("has a word in both languages for every row Rust can send, and never the word lit for one that is not", () => {
    const rows = fixture.wire.flatMap((entry) => entry.snapshot.lights as unknown as LightRow[]);
    for (const row of rows) {
      const key = lightViewOf(row).word.replace("lights:state.", "") as keyof typeof en.state;
      expect(en.state[key], row.state).toBeTruthy();
      expect(tr.state[key], row.state).toBeTruthy();
      expect(lightViewOf(row).tone === "lit", row.id).toBe(row.state === "lit");
    }
  });

  it("says of a strip nobody laid out that it takes one colour, before a mode runs too", () => {
    expect(lightViewOf(stripRow("ready", { reason: "setZoneCount" }))).toEqual({ word: LIGHT_VIEW.oneColour.word, tone: "rest" });
  });

  // Another brand's light takes none until its count is known, and LED Setup is not where that is said.
  it("keeps the one colour and LED Setup to USB strips and WLED", () => {
    for (const brand of ["lumasync", "adalight", "wled", "govee"] as const) {
      const row = stripRow("oneColour", { brand });
      const isStrip = brand !== "govee";
      expect(needsLeds(row), brand).toBe(isStrip);
      expect(lightViewOf(row), brand).toBe(isStrip ? LIGHT_VIEW.oneColour : LIGHT_VIEW.lit);
      expect(leadsOn({ ...row, ...lightViewOf(row) }), brand).toBe(isStrip);
    }
  });

  it("has one colour for a light of another brand until it has a place, and leads there", () => {
    const device = { called: "Govee", partKind: null, model: null, shape: "chain", sides: null, settings: {}, counts: [], countFrom: null, hint: null, confirmed: true, colorOrder: null } as const;
    const lit = brandRow("lit", { device: { ...device, counts: [] } });
    expect(lightViewOf(lit)).toBe(LIGHT_VIEW.oneColour);
    expect(leadsOn({ ...lit, ...lightViewOf(lit) })).toBe(true);
    expect(lightViewOf({ ...lit, device: { ...device, counts: [], sides: [{ side: "top" }] } })).toBe(LIGHT_VIEW.lit);
    // Off, it takes none at all.
    const off = brandRow("off", { device: { ...device, counts: [] }, on: false });
    expect(leadsOn({ ...off, ...lightViewOf(off) })).toBe(false);
  });

  it("has a word of its own for every way a light can be", () => {
    const words = Object.values(LIGHT_VIEW).map(({ word }) => word);
    expect(new Set(words).size).toBe(words.length);
  });
});

describe("lightWhyOf", () => {
  it("has a sentence for whatever keeps a strip dark, but for what another row of its page says", () => {
    const none = Object.values(LIGHT_REASON).filter((reason) => lightWhyOf({ state: "blocked", reason }) === null);
    expect(none.sort()).toEqual(["held", "needsPairing", "noLights", "otherApp", "setZoneCount"]);
    expect(lightWhyOf({ state: "silent", reason: null })).toBe("lights:why.silent");
    expect(lightWhyOf({ state: "ready", reason: null })).toBeNull();
  });
});
