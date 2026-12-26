import { describe, expect, it } from "vitest";

import type { LightRow } from "@/shared/contracts/lights";
import { stripRow } from "@/test/lights";

import { STRIP_PAGE_VIEW, stripViewOf, type StripPageFacts } from "../stripState";

const facts: StripPageFacts = { trying: false, unlit: false, firmwareMismatch: false };
const view = (row: LightRow, page: Partial<StripPageFacts> = {}) => stripViewOf(row, { ...facts, ...page });

describe("stripViewOf", () => {
  it("reads a try in flight first, whoever asked for it", () => {
    expect(view(stripRow("lit"), { trying: true })).toBe(STRIP_PAGE_VIEW.connecting);
    expect(view(stripRow("connecting"))).toBe(STRIP_PAGE_VIEW.connecting);
  });

  it("reads a strip that is there, lit or not, as connected, with what the page knows of it by itself", () => {
    expect(view(stripRow("lit"))).toBe(STRIP_PAGE_VIEW.connected);
    expect(view(stripRow("ready"))).toBe(STRIP_PAGE_VIEW.connected);
    // Its Layout row says what is missing.
    expect(view(stripRow("oneColour"))).toBe(STRIP_PAGE_VIEW.connected);
    expect(view(stripRow("ready"), { unlit: true })).toBe(STRIP_PAGE_VIEW.unlit);
    expect(view(stripRow("ready"), { unlit: true, firmwareMismatch: true })).toBe(STRIP_PAGE_VIEW.firmwareMismatch);
    // What the user said of a blink is old news once it is gone.
    expect(view(stripRow("notConnected"), { unlit: true })).toBe(STRIP_PAGE_VIEW.unplugged);
  });

  // Blink could only fail there: LumaSync holds no port of it.
  it("leaves one that is switched off to its switch, whatever its page knows", () => {
    for (const page of [{}, { unlit: true }, { firmwareMismatch: true }]) {
      expect(view(stripRow("off"), page)).toMatchObject({ word: "lights:state.off", action: null });
    }
  });

  it("offers a connect on one that was let go of while it is on", () => {
    expect(view(stripRow("off", { on: true }))).toMatchObject({ word: "lights:state.notConnected", action: "connect" });
  });

  // Rust opens it when the cable is back.
  it("waits for a cable that is out, and says when it has to be plugged in again", () => {
    expect(view(stripRow("notConnected"))).toMatchObject({ word: "device:strip.state.reconnecting", action: null });
    expect(view(stripRow("openFailed", { reason: "replug" }))).toMatchObject({ word: "device:strip.state.replug", action: "retry" });
  });

  it.each<[string, LightRow, string]>([
    ["another app's port", stripRow("openFailed"), "lights:state.openFailed"],
    ["a port of no permission", stripRow("openFailed", { reason: "permissionDenied" }), "lights:state.needsPermission"],
    ["one that did not start", stripRow("stopped"), "lights:state.stopped"],
    ["one whose sends fail", stripRow("unreachable", { reason: null }), "lights:state.unreachable"],
    ["a WLED device that never answered", stripRow("unreachable", { brand: "wled", state: "blocked" }), "lights:state.unreachable"],
  ])("says %s in the word Lights has, with another try", (_what, row, word) => {
    expect(view(row)).toEqual({ word, tone: "warn", action: "retry" });
  });
});
