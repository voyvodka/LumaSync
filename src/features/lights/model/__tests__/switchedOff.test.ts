import { describe, expect, it } from "vitest";

import { hueRow, stripRow } from "@/test/lights";

import { switchedOffBeside } from "../switchedOff";

const desk = (on: boolean) => stripRow(on ? "lit" : "off", { id: "desk" });
const shelf = (on: boolean) => stripRow(on ? "lit" : "off", { id: "shelf", address: "COM4" });
const panel = (on: boolean) => stripRow(on ? "lit" : "off", { id: "panel", brand: "wled", address: "10.0.0.5" });
const door = (on: boolean) => stripRow(on ? "lit" : "off", { id: "door", brand: "wled", address: "10.0.0.6" });
const hue = (on: boolean) => hueRow(on ? "lit" : "off");

describe("switchedOffBeside", () => {
  it("names the WLED device that a cable switched off, and the cables that a WLED device did", () => {
    expect(switchedOffBeside({ desk: true }, [desk(false), panel(true), hue(true)], [desk(true), panel(false), hue(true)])).toEqual({
      ids: ["panel"],
      why: "usbOrWled",
    });
    expect(switchedOffBeside({ panel: true }, [desk(true), shelf(true), panel(false)], [desk(false), shelf(false), panel(true)])).toEqual({
      ids: ["desk", "shelf"],
      why: "usbOrWled",
    });
  });

  it("knows a WLED device in another one's place, where no cable has a part in it", () => {
    expect(switchedOffBeside({ door: true }, [panel(true), door(false)], [panel(false), door(true)])).toEqual({ ids: ["panel"], why: "oneWled" });
  });

  it("says nothing of what the choice named, of what was off, and of a change that is not there yet", () => {
    expect(switchedOffBeside({ desk: false }, [desk(true), panel(false)], [desk(false), panel(false)])).toBeNull();
    expect(switchedOffBeside({ desk: true }, [desk(false), panel(true)], [desk(false), panel(true)])).toBeNull();
    // Hue runs beside either, so its switch was another window's.
    expect(switchedOffBeside({ desk: true }, [desk(false), hue(true)], [desk(true), hue(false)])).toBeNull();
  });
});
