import { describe, expect, it } from "vitest";

import type { LightRow } from "@/shared/contracts/lights";
import { stripRow } from "@/test/lights";

import { STRIP_PAGE_VIEW, stripViewOf, type StripPageFacts } from "../stripState";

const facts: StripPageFacts = { trying: false, unlit: false, firmwareMismatch: false, out: null };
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
    expect(view(stripRow("noLeds"))).toBe(STRIP_PAGE_VIEW.connected);
    expect(view(stripRow("ready"), { unlit: true })).toBe(STRIP_PAGE_VIEW.unlit);
    expect(view(stripRow("ready"), { unlit: true, firmwareMismatch: true })).toBe(STRIP_PAGE_VIEW.firmwareMismatch);
    // What the user said of a blink is old news once it is gone.
    expect(view(stripRow("notConnected"), { unlit: true })).toBe(STRIP_PAGE_VIEW.unplugged);
  });

  it("offers a blink on one that is switched off, and a connect on one that was let go of", () => {
    expect(view(stripRow("off"))).toMatchObject({ word: "lights:state.off", action: "flash" });
    expect(view(stripRow("off", { on: true }))).toMatchObject({ word: "lights:state.notConnected", action: "connect" });
  });

  // Blink could only fail there, and nothing else was offered.
  it("offers the way back, and no blink, on one that is off and cannot be reached", () => {
    const off = stripRow("off");
    expect(view(off, { out: "away" })).toMatchObject({ word: "lights:state.off", action: "connect" });
    expect(view(off, { out: "refused", unlit: true })).toMatchObject({ word: "lights:state.off", action: "retry" });
    // Rust opens it when the cable is back.
    expect(view(off, { out: "unplugged" })).toMatchObject({ word: "lights:state.off", action: null });
    expect(view(off, { out: "away", trying: true })).toBe(STRIP_PAGE_VIEW.connecting);
  });

  // Rust opens it when the cable is back.
  it("waits for a cable that is out, and says when it has to be plugged in again", () => {
    expect(view(stripRow("notConnected"))).toMatchObject({ word: "device:strip.state.reconnecting", action: null });
    expect(view(stripRow("openFailed", { reason: "replug" }))).toMatchObject({ word: "device:strip.state.replug", action: "retry" });
  });

  it.each<[string, LightRow, string]>([
    ["another app's port", stripRow("openFailed"), "lights:state.openFailed"],
    ["a port of no permission", stripRow("openFailed", { reason: "permissionDenied" }), "lights:state.openFailed"],
    ["one that did not start", stripRow("stopped"), "lights:state.stopped"],
    ["one whose sends fail", stripRow("unreachable", { reason: null }), "lights:state.unreachable"],
    ["a WLED device that never answered", stripRow("unreachable", { brand: "wled", state: "blocked" }), "lights:state.unreachable"],
  ])("says %s in the word Lights has, with another try", (_what, row, word) => {
    expect(view(row)).toEqual({ word, tone: "warn", action: "retry" });
  });
});
