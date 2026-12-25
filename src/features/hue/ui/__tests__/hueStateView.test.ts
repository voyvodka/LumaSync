// The Hue card's sixteen states used to be dispatched by hand in 22 places
// (96 `hueBridgeState ===` comparisons), so a new state compiled and rendered
// a card with no pill text, no body and no footer. One exhaustive table now.

import { describe, expect, it } from "vitest";

import type { HueBridgeCardState } from "@/features/hue/model/hueBridgeCardState";
import { HUE_RUNTIME_STATUS } from "@/shared/contracts/hue";
import { LIGHT_VIEW, type LightView } from "@/features/lights/model/lightState";
import type { Equals } from "@/test/typeEquals";

import { HUE_ACTIONS, HUE_STATE_VIEW, hueWordOf, type HueContext, type HueStateView } from "../hueStateView";

const STATES = [
  "stopPartial",
  "gateBlocked",
  "gateCleared",
  "streaming",
  "reconnecting",
  "streamFailed",
  "offline",
  "pairingLinkButton",
  "pairingTimedOut",
  "pairingDeferred",
  "pairingFailed",
  "authError",
  "pairing",
  "unpaired",
  "checkingCredentials",
  "areaSelect",
  "areaBusy",
  "statusUnknown",
  "stale",
  "idle",
  "leftOut",
] as const satisfies readonly HueBridgeCardState[];

function wordOf(state: HueBridgeCardState, { light = null, code }: { light?: LightView | null; code?: string }) {
  return hueWordOf(HUE_STATE_VIEW[state], { hue: { runtimeStatus: code ? { code } : null }, light } as unknown as HueContext).word;
}

// Lights said "Left out", the status bar "Idle" and this page "Ready" for one refused Hue.
describe("the page's word beside the one on Lights", () => {
  it("is Lights' own for a Hue the run left out, whatever it was left out for", () => {
    for (const light of [LIGHT_VIEW.usedElsewhere, LIGHT_VIEW.noLights, LIGHT_VIEW.repair, LIGHT_VIEW.off]) {
      expect(wordOf("leftOut", { light })).toBe(light.word);
    }
    // Not listed yet: nothing is known against it.
    expect(wordOf("leftOut", {})).toBe("lights:state.ready");
  });

  // The rail beside it said Off, and the page Ready.
  it("is Off at rest for one that is switched off, and Ready otherwise", () => {
    for (const state of ["idle", "gateCleared"] as const) {
      expect(wordOf(state, { light: LIGHT_VIEW.off }), state).toBe("lights:state.off");
      expect(wordOf(state, { light: LIGHT_VIEW.ready }), state).toBe("lights:state.ready");
      // A fault the page has not heard of yet is not its word to take: its note would say something else.
      expect(wordOf(state, { light: LIGHT_VIEW.unreachable }), state).toBe("lights:state.ready");
      expect(wordOf(state, {}), state).toBe("lights:state.ready");
    }
  });

  // The rail beside the page said Off, and the page Key refused.
  it("is Off for one that is switched off, in every state Lights knows, with the reason left to the note", () => {
    const off = (state: HueBridgeCardState) => hueWordOf(HUE_STATE_VIEW[state], { hue: { runtimeStatus: null }, light: LIGHT_VIEW.off } as unknown as HueContext);
    const own = STATES.filter((state) => off(state).word !== "lights:state.off");
    expect(own).toEqual([
      // What only the page knows, a stream that is up or being got back, and the steps of setting Hue up.
      "stopPartial", "gateBlocked", "streaming", "reconnecting", "pairingLinkButton", "pairingTimedOut", "pairingDeferred",
      "pairingFailed", "pairing", "unpaired", "checkingCredentials", "areaSelect", "statusUnknown", "stale",
    ]);
    for (const state of ["authError", "offline", "streamFailed", "areaBusy"] as const) {
      expect(off(state)).toEqual({ word: "lights:state.off", tone: "idle" });
      expect(HUE_STATE_VIEW[state].note, state).not.toBeNull();
      expect(HUE_STATE_VIEW[state].primary, state).not.toBeNull();
      const { word, tone } = hueWordOf(HUE_STATE_VIEW[state], { hue: { runtimeStatus: null }, light: LIGHT_VIEW.repair } as unknown as HueContext);
      expect(word, state).not.toBe("lights:state.off");
      expect(tone, state).toBe(HUE_STATE_VIEW[state].tone);
    }
  });

  it("tells a stream that another app ended from one that stopped", () => {
    expect(wordOf("streamFailed", { code: HUE_RUNTIME_STATUS.AREA_TAKEN_OVER })).toBe("lights:state.usedElsewhere");
    expect(wordOf("streamFailed", { code: HUE_RUNTIME_STATUS.TRANSIENT_RETRY_EXHAUSTED })).toBe("lights:state.streamStopped");
  });
});

describe("HUE_STATE_VIEW", () => {
  it("has exactly one row per bridge state", () => {
    const listed: Equals<(typeof STATES)[number], HueBridgeCardState> = true;
    const covered: Equals<keyof typeof HUE_STATE_VIEW, HueBridgeCardState> = true;
    expect(listed && covered).toBe(true);
    expect(Object.keys(HUE_STATE_VIEW).sort()).toEqual([...STATES].sort());
  });

  it("does not compile with a state missing", () => {
    const { offline: _offline, ...withoutOffline } = HUE_STATE_VIEW;
    // @ts-expect-error — an unreachable bridge would have no word.
    const incomplete = withoutOffline satisfies Record<HueBridgeCardState, HueStateView>;
    expect(Object.keys(incomplete)).not.toContain("offline");
  });

  it("does not compile with a field missing from a row", () => {
    const { primary: _primary, ...idleWithoutPrimary } = HUE_STATE_VIEW.idle;
    // @ts-expect-error — a state has to say whether it has a thing to do next.
    const row = idleWithoutPrimary satisfies HueStateView;
    expect(row).not.toHaveProperty("primary");
  });

  it("gives every state a word and names only actions that exist", () => {
    for (const state of STATES) {
      const view: HueStateView = HUE_STATE_VIEW[state];
      const words = typeof view.word === "function" ? [wordOf(state, {}), wordOf(state, { light: LIGHT_VIEW.usedElsewhere })] : [view.word];
      for (const word of words) expect(word, state).toMatch(/^(hue|lights):state\./);
      for (const id of [view.primary, ...view.secondary, ...view.more]) {
        if (id !== null) expect(HUE_ACTIONS, `${state} → ${id}`).toHaveProperty(id);
      }
    }
  });

  // One amber at rest: the primary is not offered a second time beside it or behind "…".
  it("never lists the primary again in the same state", () => {
    for (const state of STATES) {
      const view: HueStateView = HUE_STATE_VIEW[state];
      if (view.primary === null) continue;
      expect([...view.secondary, ...view.more], state).not.toContain(view.primary);
    }
  });

  // Choosing an area lives on the area row; a state that asks for it has to show that row.
  it("puts an area primary only on a state with an area row to change", () => {
    for (const state of STATES) {
      const view: HueStateView = HUE_STATE_VIEW[state];
      if (view.primary === "changeArea") expect(view.area, state).toBe("change");
    }
  });

  it("leaves every state a way out: an action, or something behind …", () => {
    for (const state of STATES) {
      const view: HueStateView = HUE_STATE_VIEW[state];
      const ways = [view.primary, ...view.secondary, ...view.more].filter((id) => id !== null);
      expect(ways.length, state).toBeGreaterThan(0);
    }
  });
});
