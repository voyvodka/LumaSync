import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { __setMissingHueAreaForTests } from "@/features/hue/state/missingHueArea";
import { hueRow, lightsNow, stripRow } from "@/test/lights";

import { lightsStore } from "../lightsStore";
import { useShellLights, type ShellLightsInput } from "../useShellLights";

vi.mock("../../lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("../../lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

const input: ShellLightsInput = { missingTargets: [], hueConfigured: true };
const lights = (patch: Partial<ShellLightsInput> = {}) => renderHook(() => useShellLights({ ...input, ...patch })).result;

beforeEach(() =>
  act(() => {
    lightsStore.store.set({ snapshot: null });
    __setMissingHueAreaForTests(null);
  }),
);

describe("useShellLights", () => {
  it("is Rust's list, and follows it", () => {
    act(() => void lightsStore.ingest(lightsNow(stripRow("lit"), stripRow("notConnected", { id: "shelf", name: "Shelf" }), hueRow("repair"))));
    const list = lights();
    expect(list.current.map(({ id, word }) => [id, word])).toEqual([
      ["strip-1", "lights:state.lit"],
      ["shelf", "lights:state.notConnected"],
      ["hue", "lights:state.repair"],
    ]);
    act(() => void lightsStore.ingest(lightsNow(stripRow("ready"))));
    expect(list.current.map(({ word }) => word)).toEqual(["lights:state.ready"]);
  });

  it("tells a Hue that lacks something from one that is only switched off", () => {
    act(() => void lightsStore.ingest(lightsNow(hueRow("off"))));
    const off = (patch: Partial<ShellLightsInput> = {}) => lights(patch).current[0]!;
    expect(off()).toMatchObject({ word: "lights:state.off", unfinished: null });
    // A bridge whose key is gone, with its area.
    expect(off({ hueConfigured: false })).toMatchObject({ word: "lights:state.off", unfinished: { word: "lights:state.notSetUp" } });
    act(() => __setMissingHueAreaForTests("create"));
    expect(off({ hueConfigured: false })).toMatchObject({ word: "lights:state.off", unfinished: { word: "lights:state.noArea" } });
  });

  // "No lights" is an area without any, not a bridge without an area.
  it.each([
    ["create", "lights:state.noArea"],
    ["choose", "lights:state.noAreaChosen"],
    [null, "lights:state.noLights"],
  ] as const)("says what a paired bridge lacks: %s", (missing, word) => {
    __setMissingHueAreaForTests(missing);
    act(() => void lightsStore.ingest(lightsNow(hueRow("noLights"), stripRow("lit"))));
    expect(lights().current.map((light) => light.word)).toEqual([word, "lights:state.lit"]);
  });

  it("says nothing before the first answer", () => {
    expect(lights().current).toEqual([]);
  });

  it("changes nothing for a snapshot that comes late or twice", () => {
    const late = lightsNow(stripRow("connecting"));
    const now = lightsNow(stripRow("lit"));
    act(() => void lightsStore.ingest(now));
    const list = lights();
    const first = list.current;
    act(() => void lightsStore.ingest(now));
    act(() => void lightsStore.ingest(late));
    expect(list.current).toBe(first);
  });

  it("keeps the list it gave while a new snapshot says the same of every light", () => {
    act(() => void lightsStore.ingest(lightsNow(stripRow("lit"))));
    const list = lights();
    const first = list.current;
    act(() => void lightsStore.ingest(lightsNow(stripRow("lit", { firmware: null, deviceZones: 60 }))));
    expect(list.current).toBe(first);
  });

  // What forgetting a WLED device left behind until now: a layout nobody misses, which stood as a fault
  // on every page of a user who had gone on with Hue alone.
  it("leaves out a strip that has a layout and no device, and does not count it", () => {
    const left = stripRow("noController", { id: "left", brand: null, address: null, on: false });
    act(() => void lightsStore.ingest(lightsNow(left, hueRow("lit"))));
    const list = lights();
    expect(list.current.map(({ id }) => id)).toEqual(["hue"]);
    act(() => void lightsStore.ingest(lightsNow(left, stripRow("lit"), hueRow("lit"))));
    expect(list.current.map(({ id, ordinal }) => [id, ordinal])).toEqual([["strip-1", null], ["hue", null]]);
  });
});
