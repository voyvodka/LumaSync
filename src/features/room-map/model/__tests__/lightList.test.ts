import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { lightsOf } from "@/features/lights/model/lights";
import type { LightRow } from "@/shared/contracts/lights";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";
import { hueRow, stripRow } from "@/test/lights";

import type { LightNow } from "../../state/useUsbStripStatus";
import { lightNow } from "../../ui/dock/__tests__/renderCard";
import { groupLights, type LightListSources, listLights } from "../lightList";
import type { ViewLight } from "../viewLights";

const t = ((key: string) => key) as unknown as TFunction;

const light = (over: Pick<ViewLight, "id" | "kind" | "name"> & Partial<ViewLight>): ViewLight => ({
  zone: null,
  family: null,
  lightCount: null,
  lightIds: [],
  ghost: false,
  unread: false,
  unmatched: false,
  stripId: null,
  ...over,
});
const place = (stripId: string, portName?: string): UsbStripPlacement => ({ stripId, startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 60, portName });

const ROWS: LightRow[] = [
  hueRow("lit"),
  stripRow("lit", { id: "tv", address: "COM3", name: "Screen strip" }),
  stripRow("off", { id: "hall", address: "COM4", name: "Hall" }),
  stripRow("noController", { id: "waiting", address: null }),
  stripRow("notSupported", { id: "bars", brand: "govee", address: "192.0.2.4" }),
];
const nowOf = (id: string): LightNow => ({ ...lightNow("connected", "COM4"), id });
const sources = (over: Partial<LightListSources> = {}): LightListSources => ({
  lights: [
    light({ id: "hue-0", kind: "hue", name: "Reading lamp", family: "floorLamp" }),
    light({ id: "decor-a", kind: "decor", name: "Pendant" }),
    light({ id: "usb-s1", kind: "usb", name: "LED 60", stripId: "s1" }),
    light({ id: "usb-s2", kind: "usb", name: "LED 30", stripId: "s2" }),
  ],
  strips: [place("s1", "COM3"), place("s2")],
  stripStatus: ({ portName }) => (portName ? { ...lightNow("connected", portName), id: "tv" } : lightNow("unlinked", null)),
  hueNow: { ...lightNow("connected", null), id: "hue" },
  owned: lightsOf(ROWS),
  nowOf,
  ...over,
});

describe("listLights", () => {
  it("lists what LumaSync drives in the room, then what has no place there, and leaves out a layout that waits for its strip", () => {
    const listed = listLights(sources(), t);
    expect(listed.map(({ id, group }) => [id, group])).toEqual([
      ["hue-0", "hue"],
      ["usb-s1", "strips"],
      ["usb-s2", "strips"],
      ["light-hall", "apart"],
      ["light-bars", "apart"],
    ]);
  });

  it("calls a strip in the room what every page calls it, and one drawn for no light by its LEDs", () => {
    expect(listLights(sources(), t).map((one) => one.light.name)).toEqual(["Reading lamp", "Screen strip", "LED 30", "Hall", "Govee"]);
  });

  it("switches a Hue lamp with all of Hue, a strip by itself, and a drawing not at all", () => {
    expect(listLights(sources(), t).map(({ lightId }) => lightId)).toEqual(["hue", "tv", null, "hall", "bars"]);
  });

  it("says a word only of what cannot be lit", () => {
    const words = (over: Partial<LightListSources>) => listLights(sources(over), t).map(({ word }) => word);
    expect(words({})).toEqual([null, null, null, null, null]);
    const off = { ...lightNow("connected", null), word: "lights:state.off", away: true, off: true, on: false } as const;
    expect(words({ hueNow: off })[0]).toBe("lights:state.off");
    expect(words({ stripStatus: () => ({ ...off, id: "tv" }) }).slice(1, 3)).toEqual(["lights:state.off", "lights:state.off"]);
    expect(words({ lights: [light({ id: "hue-9", kind: "hue", name: "Gone", ghost: true })] })[0]).toBe("roomMap:inspector.hueGhostShort");
  });

  it("puts nothing outside the room before the lights are read", () => {
    expect(listLights(sources({ owned: [] }), t).some(({ group }) => group === "apart")).toBe(false);
  });
});

it("groups them by Hue, the strips and what has no place, and names no empty group", () => {
  const groups = groupLights(listLights(sources(), t), t);
  expect(groups.map(({ label, lights }) => [label, lights.length])).toEqual([["Philips Hue", 1], ["roomMap:view.list.strips", 2], ["roomMap:view.list.unplaced", 2]]);
  expect(groupLights([], t)).toEqual([]);
});
