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
  event(desk(false), panel(true));
});

describe("useLightSwitches", () => {
  it("says what went off beside the light as soon as the list has it, and not once more with the answer", async () => {
    let answer!: (value: ApplyOutputsResult) => void;
    const { choose, view } = mount(() => new Promise((resolve) => (answer = resolve)));
    let press!: Promise<void>;
    act(() => {
      press = view.result.current.switchLights({ desk: true });
    });
    expect(choose).toHaveBeenCalledExactlyOnceWith({ desk: true });
    expect(view.result.current.switchedOff).toBeNull();

    // The strip still opens, which a mode with nothing else to run on waits for.
    event(desk(true), panel(false));
    const told = view.result.current.switchedOff;
    expect(told).toEqual({ ids: ["panel"], why: "usbOrWled" });

    await act(async () => {
      answer(outputsResult());
      await press;
    });
    expect(view.result.current.switchedOff).toBe(told);
  });

  it("drops the line with the next press", async () => {
    const { view } = mount(async () => outputsResult());
    saved = [desk(true), panel(false)];
    await act(() => view.result.current.switchLights({ desk: true }));
    expect(view.result.current.switchedOff).not.toBeNull();
    saved = [desk(false), panel(false)];
    await act(() => view.result.current.switchLights({ desk: false }));
    expect(view.result.current.switchedOff).toBeNull();
  });

  it.each<[string, () => Promise<ApplyOutputsResult | null>]>([
    ["was refused by the store", async () => outputsResult("OUTPUTS_REFUSED")],
    ["never reached Rust", async () => null],
  ])("says so when a switch %s", async (_how, answer) => {
    const { view } = mount(answer);
    await act(() => view.result.current.switchLights({ desk: true }));
    expect(view.result.current).toMatchObject({ notSaved: true, switchedOff: null });
  });

  // It is switched on, and its row says what is wrong with it.
  it.each<LightingOutputsStatusCode>(["OUTPUTS_REFUSED", "OUTPUTS_START_FAILED", "OUTPUTS_SUPERSEDED"])(
    "takes %s for no failed save where the list has the switch",
    async (code) => {
      const { view } = mount(async () => outputsResult(code));
      saved = [desk(true), panel(false)];
      await act(() => view.result.current.switchLights({ desk: true }));
      expect(view.result.current.notSaved).toBe(false);
    },
  );

  // A WLED device that is added comes on, and the strips that cannot run beside it go off.
  it("says what went off beside a light that was added, and nothing beside one that goes with the others", async () => {
    const { view } = mount(async () => outputsResult());
    const before = [desk(true)];
    event(desk(false), panel(true));
    act(() => lightAdded.emit({ id: "panel", before }));
    expect(view.result.current.switchedOff).toEqual({ ids: ["desk"], why: "usbOrWled" });

    const shelf = stripRow("lit", { id: "shelf", address: "COM4" });
    event(desk(true), shelf);
    act(() => lightAdded.emit({ id: "shelf", before: [desk(true)] }));
    expect(view.result.current.switchedOff).toBeNull();
  });
});
