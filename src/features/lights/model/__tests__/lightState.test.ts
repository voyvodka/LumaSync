import { describe, expect, it } from "vitest";

import { HUE_LEFT_OUT_REASON } from "@/shared/contracts/lighting";

import { LIGHT_STATE, LIGHT_STATE_VIEW, hueLightState, stripLightState, type HueFacts, type StripFacts } from "../lightState";

const STRIP: StripFacts = {
  settled: true,
  known: true,
  sink: { transport: "serial", id: "COM3" },
  restoring: null,
  refused: false,
  failing: false,
  laidOut: true,
  on: true,
  missing: false,
  driven: true,
};

const HUE: HueFacts = {
  settled: true,
  paired: true,
  configured: true,
  reachable: true,
  verdict: "reachable",
  on: true,
  missing: false,
  streaming: true,
  reconnecting: false,
  streamFailed: false,
  takenOver: false,
  waiting: false,
  leftOut: null,
};
const HUE_IDLE: HueFacts = { ...HUE, streaming: false };

describe("stripLightState", () => {
  it.each<[string, Partial<StripFacts>, string]>([
    ["gets light", {}, "lit"],
    ["could get light", { driven: false }, "ready"],
    ["the user switched it off", { on: false, driven: false }, "off"],
    ["nothing is read yet", { settled: false, sink: null, known: false }, "checking"],
    ["it is unplugged", { sink: null, driven: false }, "notConnected"],
    ["the launch could not open its port", { sink: null, driven: false, on: false, refused: true }, "openFailed"],
    ["it has no layout", { laidOut: false, driven: false }, "noLeds"],
    ["its WLED device is silent", { sink: { transport: "wled", id: "10.0.0.2", reachable: false } }, "unreachable"],
    ["the launch still looks for its WLED device", { sink: null, driven: false, restoring: "trying" }, "connecting"],
    ["the launch gave its WLED device up", { sink: null, driven: false, restoring: "failed" }, "unreachable"],
    // The mode still counts it as driven, and the light says otherwise.
    ["what is sent does not arrive", { failing: true }, "unreachable"],
    ["none was ever added", { sink: null, driven: false, known: false }, "notSetUp"],
  ])("when %s", (_when, facts, state) => {
    expect(stripLightState({ ...STRIP, ...facts })).toBe(state);
  });

  // An unplugged strip leaves the session's outputs, so its switch reads off through no choice of the user's.
  it("never calls a strip that is gone switched off", () => {
    expect(stripLightState({ ...STRIP, sink: null, on: false, driven: false })).toBe("notConnected");
    // Still connected, and left behind when its own start failed beside Hue.
    expect(stripLightState({ ...STRIP, on: false, missing: true, driven: false })).toBe("ready");
  });
});

describe("hueLightState", () => {
  it.each<[string, Partial<HueFacts>, string]>([
    ["gets light", { streaming: true }, "lit"],
    ["could get light", {}, "ready"],
    ["the user switched it off", { on: false }, "off"],
    ["nothing is read yet", { settled: false, paired: false }, "checking"],
    ["the first probe is out", { reachable: false, verdict: null }, "checking"],
    ["no bridge was ever paired", { paired: false, configured: false }, "notSetUp"],
    ["the bridge does not answer", { reachable: false, verdict: "unreachable" }, "unreachable"],
    ["the key is refused", { reachable: false, verdict: "credentialRejected" }, "repair"],
    ["no area is chosen", { configured: false, verdict: null, reachable: false }, "noArea"],
    ["Rust is getting the session back", { reconnecting: true, reachable: false, verdict: "unreachable" }, "connecting"],
    ["the launch waits for a held area", { waiting: true }, "waiting"],
    ["the stream stopped", { streamFailed: true }, "streamStopped"],
    ["another app took the area", { streamFailed: true, takenOver: true }, "usedElsewhere"],
  ])("when %s", (_when, facts, state) => {
    expect(hueLightState({ ...HUE_IDLE, ...facts })).toBe(state);
  });

  // A left-out Hue drops from the session's outputs: "Off" would blame the user for it.
  it.each([
    [HUE_LEFT_OUT_REASON.UNREACHABLE, "unreachable"],
    [HUE_LEFT_OUT_REASON.AUTH, "repair"],
    [HUE_LEFT_OUT_REASON.CONFIG, "noArea"],
    [HUE_LEFT_OUT_REASON.BUSY, "waiting"],
    [HUE_LEFT_OUT_REASON.BUSY_GAVE_UP, "usedElsewhere"],
    [HUE_LEFT_OUT_REASON.IN_USE, "usedElsewhere"],
    [HUE_LEFT_OUT_REASON.NO_LIGHTS, "noLights"],
  ] as const)("says why a mode goes on without it: %s", (leftOut, state) => {
    const reachable = leftOut !== HUE_LEFT_OUT_REASON.UNREACHABLE;
    expect(hueLightState({ ...HUE_IDLE, on: false, missing: true, leftOut, reachable, verdict: reachable ? "reachable" : "unreachable" })).toBe(state);
  });

  it("is ready once a bridge that did not answer the start answers again", () => {
    expect(hueLightState({ ...HUE_IDLE, on: false, missing: true, leftOut: HUE_LEFT_OUT_REASON.UNREACHABLE })).toBe("ready");
  });

  // The next choice of a mode drops the reason, and Off has none.
  it("is not switched off once the reason it was left out for is gone", () => {
    expect(hueLightState({ ...HUE_IDLE, on: false, missing: true })).toBe("ready");
  });

  // A probe since the start knows more than the start did.
  it("asks for a new key once the bridge has refused it, whatever the start said", () => {
    const facts = { ...HUE_IDLE, on: false, reachable: false, verdict: "credentialRejected", leftOut: HUE_LEFT_OUT_REASON.UNREACHABLE } as const;
    expect(hueLightState(facts)).toBe("repair");
  });

  it("is lit whatever was said before it joined", () => {
    expect(hueLightState({ ...HUE, leftOut: HUE_LEFT_OUT_REASON.IN_USE })).toBe("lit");
  });
});

describe("LIGHT_STATE_VIEW", () => {
  it("has a word of its own for every state", () => {
    const words = Object.values(LIGHT_STATE).map((state) => LIGHT_STATE_VIEW[state].word);
    expect(new Set(words).size).toBe(words.length);
  });
});
