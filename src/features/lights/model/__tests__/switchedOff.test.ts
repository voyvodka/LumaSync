import { describe, expect, it } from "vitest";

import { hueRow, stripRow } from "@/test/lights";

import { switchedOffBeside } from "../switchedOff";

const desk = (on: boolean) => stripRow(on ? "lit" : "off", { id: "desk" });
const panel = (on: boolean) => stripRow(on ? "lit" : "off", { id: "panel", brand: "wled", address: "10.0.0.5" });
const door = (on: boolean) => stripRow(on ? "lit" : "off", { id: "door", brand: "wled", address: "10.0.0.6" });
const hue = (on: boolean) => hueRow(on ? "lit" : "off");

describe("switchedOffBeside", () => {
  it("names the WLED device whose place another one took", () => {
    expect(switchedOffBeside({ door: true }, [desk(true), panel(true), door(false)], [desk(true), panel(false), door(true)])).toBe("panel");
  });

  it("says nothing of a cable or Hue: they run beside it, so another window switched them", () => {
    expect(switchedOffBeside({ panel: true }, [desk(true), panel(false)], [desk(false), panel(true)])).toBeNull();
    expect(switchedOffBeside({ desk: true }, [desk(false), panel(true)], [desk(true), panel(false)])).toBeNull();
    expect(switchedOffBeside({ door: true }, [door(false), hue(true)], [door(true), hue(false)])).toBeNull();
  });

  it("says nothing of what the choice named, of what was off, and of a change that is not there yet", () => {
    expect(switchedOffBeside({ door: true, panel: false }, [panel(true), door(false)], [panel(false), door(true)])).toBeNull();
    expect(switchedOffBeside({ door: true }, [panel(false), door(false)], [panel(false), door(true)])).toBeNull();
    expect(switchedOffBeside({ door: true }, [panel(true), door(false)], [panel(true), door(false)])).toBeNull();
  });
});
