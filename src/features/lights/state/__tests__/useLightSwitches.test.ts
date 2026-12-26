import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ApplyOutputsResult, LightingOutputsStatusCode } from "@/shared/contracts/lightingRuntime";
import type { LightRow } from "@/shared/contracts/lights";
import { outputsResult } from "@/test/lightingRuntime";
import { lightsNow, stripRow } from "@/test/lights";

import type * as lightsApi from "../../lightsApi";
import { lightAdded } from "../lightAdded";
import { lightsStore } from "../lightsStore";
import { useLightSwitches, type LightChoice } from "../useLightSwitches";

const { getLights } = vi.hoisted(() => ({ getLights: vi.fn<typeof lightsApi.getLights>() }));
vi.mock("../../lightsApi", () => ({ getLights }));
vi.mock("../../lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

const desk = (on: boolean) => stripRow(on ? "lit" : "off", { id: "desk" });
const door = (on: boolean) => stripRow(on ? "lit" : "off", { id: "door", brand: "wled", address: "10.0.0.6" });
const panel = (on: boolean) => stripRow(on ? "lit" : "off", { id: "panel", brand: "wled", address: "10.0.0.5" });

/** The list Rust has from here on: an answer reads it, an event brings it. */
let saved: LightRow[] = [];
const event = (...rows: LightRow[]) => {
  saved = rows;
  act(() => void lightsStore.ingest(lightsNow(...rows)));
};

function mount(answer: () => Promise<ApplyOutputsResult | null>) {
  const choose = vi.fn<(lights: LightChoice) => Promise<ApplyOutputsResult | null>>(answer);
  return { choose, view: renderHook(() => useLightSwitches(choose)) };
}

beforeEach(() => {
  getLights.mockImplementation(async () => lightsNow(...saved));
  event(door(false), panel(true));
});

describe("useLightSwitches", () => {
  it("says what went off beside the light as soon as the list has it, and not once more with the answer", async () => {
    let answer!: (value: ApplyOutputsResult) => void;
    const { choose, view } = mount(() => new Promise((resolve) => (answer = resolve)));
    let press!: Promise<void>;
    act(() => {
      press = view.result.current.switchLights({ door: true });
    });
    expect(choose).toHaveBeenCalledExactlyOnceWith({ door: true });
    expect(view.result.current.switchedOff).toBeNull();

    // The strip still opens, which a mode with nothing else to run on waits for.
    event(door(true), panel(false));
    const told = view.result.current.switchedOff;
    expect(told).toEqual({ id: "panel" });

    await act(async () => {
      answer(outputsResult());
      await press;
    });
    expect(view.result.current.switchedOff).toBe(told);
  });

  it("drops the line with the next press", async () => {
    const { view } = mount(async () => outputsResult());
    saved = [door(true), panel(false)];
    await act(() => view.result.current.switchLights({ door: true }));
    expect(view.result.current.switchedOff).not.toBeNull();
    saved = [door(false), panel(false)];
    await act(() => view.result.current.switchLights({ door: false }));
    expect(view.result.current.switchedOff).toBeNull();
  });

  it.each<[string, () => Promise<ApplyOutputsResult | null>]>([
    ["was refused by the store", async () => outputsResult("OUTPUTS_REFUSED")],
    ["never reached Rust", async () => null],
  ])("says so when a switch %s", async (_how, answer) => {
    const { view } = mount(answer);
    await act(() => view.result.current.switchLights({ door: true }));
    expect(view.result.current).toMatchObject({ notSaved: true, switchedOff: null });
  });

  // It is switched on, and its row says what is wrong with it.
  it.each<LightingOutputsStatusCode>(["OUTPUTS_REFUSED", "OUTPUTS_START_FAILED", "OUTPUTS_SUPERSEDED"])(
    "takes %s for no failed save where the list has the switch",
    async (code) => {
      const { view } = mount(async () => outputsResult(code));
      saved = [door(true), panel(false)];
      await act(() => view.result.current.switchLights({ door: true }));
      expect(view.result.current.notSaved).toBe(false);
    },
  );

  // A light that is added comes on.
  it("says that a WLED device that was added took another one's place, and nothing beside a cable", async () => {
    const { view } = mount(async () => outputsResult());
    event(panel(false), door(true));
    act(() => lightAdded.emit({ id: "door", before: [panel(true)] }));
    expect(view.result.current.switchedOff).toEqual({ id: "panel" });

    event(desk(true), panel(true));
    act(() => lightAdded.emit({ id: "desk", before: [panel(true)] }));
    expect(view.result.current.switchedOff).toBeNull();
  });
});
