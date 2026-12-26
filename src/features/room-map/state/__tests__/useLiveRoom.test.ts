import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WindowPresence } from "@/features/shell/windowVisibility";
import type { LightId } from "@/shared/contracts/lights";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";

type Colours = { strips: ReadonlyMap<LightId, Uint8Array>; lamps: ReadonlyMap<number, Uint8Array> };
const now = vi.hoisted(() => ({
  mode: null as unknown,
  presence: "visible" as string,
  previewOn: false,
  driven: null as ReadonlySet<string> | null,
  asked: [] as boolean[],
  draw: null as ((colours: { strips: ReadonlyMap<string, Uint8Array>; lamps: ReadonlyMap<number, Uint8Array> } | null) => void) | null,
}));
vi.mock("@/features/mode/state/lightingControl", () => ({ useRunningLightingMode: () => now.mode as LightingModeConfig | null }));
vi.mock("@/features/shell/windowVisibility", () => ({ useWindowPresence: () => now.presence as WindowPresence }));
vi.mock("@/features/preview/state/previewSessionStore", () => ({ usePreviewOn: () => now.previewOn }));
const listen = (draw: (colours: Colours | null) => void) => {
  now.draw = draw;
  return () => {
    now.draw = null;
  };
};
vi.mock("@/features/room-view/state/useRoomLights", () => ({
  useRoomLights: (on: boolean) => {
    now.asked.push(on);
    return { driven: on ? now.driven : null, listen };
  },
}));

import { lightsStore } from "@/features/lights/state/lightsStore";
import { lightsNow, stripRow } from "@/test/lights";

vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}) }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

import { inLamps } from "../../model/hueLamps";
import { useLiveRoom } from "../useLiveRoom";
import { useUsbStripStatus } from "../useUsbStripStatus";

const placed = (stripId: string, portName?: string): UsbStripPlacement => ({ stripId, startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 30, portName });
const STRIPS = [placed("tv", "COM3"), placed("desk", "COM4"), placed("drawn")];

const open = (usbStrips = STRIPS, hueChannels: HueChannelPlacement[] = []) => {
  const config = inLamps({ ...DEFAULT_ROOM_MAP, usbStrips, hueChannels });
  const hook = renderHook(() => useLiveRoom(config, useUsbStripStatus(true).stripStatus));
  return { ...hook, asks: () => now.asked[now.asked.length - 1] };
};

describe("useLiveRoom", () => {
  beforeEach(() => {
    Object.assign(now, { mode: { kind: "ambilight" }, presence: "visible", previewOn: false, driven: null, asked: [], draw: null });
    delete document.documentElement.dataset.reducedMotion;
    act(() => void lightsStore.ingest(lightsNow(stripRow("lit", { id: "a" }), stripRow("lit", { id: "b", address: "COM4" }))));
  });

  it("asks while a mode runs and the room is looked at", () => {
    expect(open().asks()).toBe(true);
  });

  it.each<[string, () => void]>([
    ["the lights are off", () => (now.mode = { kind: "off" })],
    ["what runs is not known", () => (now.mode = null)],
    ["the window is covered", () => (now.presence = "covered")],
    ["the window is hidden", () => (now.presence = "hidden")],
    ["the preview is over the screen", () => (now.previewOn = true)],
    ["nothing is to move", () => (document.documentElement.dataset.reducedMotion = "")],
  ])("stops when %s, and asks again after it", (_, change) => {
    const { rerender, asks } = open();
    change();
    rerender();
    expect(asks()).toBe(false);
    Object.assign(now, { mode: { kind: "ambilight" }, presence: "visible", previewOn: false });
    delete document.documentElement.dataset.reducedMotion;
    rerender();
    expect(asks()).toBe(true);
  });

  it("asks for nothing in a room whose strips are linked to no light", () => {
    expect(open([placed("drawn")]).asks()).toBe(false);
  });

  it("hands each placed strip its light's colours, and none to one that has no light", () => {
    const { result } = open();
    const drawn: unknown[] = [];
    result.current.live.listen((colours) => drawn.push(colours && Object.fromEntries(colours)));
    const own = new Uint8Array(3);
    now.draw!({ strips: new Map([["b", own], ["elsewhere", own]]), lamps: new Map() });
    now.draw!(null);
    expect(drawn).toEqual([{ "usb-desk": own }, null]);
  });

  it("hands each zone of a lamp what its own channel is sent, and asks for a room with lamps alone", () => {
    const zone = (channelIndex: number, channelId: number | undefined, lightKey: string): HueChannelPlacement => ({ channelIndex, channelId, lightKey, x: 0, y: 0, z: 0 });
    const { result, asks } = open([], [zone(0, 7, "tube:0"), zone(1, 4, "tube:1"), zone(2, undefined, "drawn:0")]);
    expect(asks()).toBe(true);
    const drawn: unknown[] = [];
    result.current.live.listen((colours) => drawn.push(colours && Object.fromEntries(colours)));
    const [first, second] = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])];
    now.draw!({ strips: new Map(), lamps: new Map([[4, second], [7, first], [12, first]]) });
    expect(drawn).toEqual([{ "hue-0": first, "hue-1": second }]);
  });

  it("draws dark a strip the run leaves out, once it is known, and never one that has no light", () => {
    const { result, rerender } = open();
    expect([...result.current.unlit]).toEqual([]);
    now.driven = new Set(["a"]);
    rerender();
    expect([...result.current.unlit]).toEqual(["usb-desk"]);
    act(() => void lightsStore.ingest(lightsNow(stripRow("notConnected", { id: "a" }), stripRow("lit", { id: "b", address: "COM4" }))));
    expect([...result.current.unlit].sort()).toEqual(["usb-desk", "usb-tv"]);
    now.previewOn = true;
    rerender();
    expect([...result.current.unlit]).toEqual(["usb-tv"]);
  });

  // A solid colour lights one strip, and the other was drawn lit whenever the room had no live colours.
  it("draws dark a strip the mode leaves out without asking for colours, by how the lights are", () => {
    now.previewOn = true;
    now.mode = { kind: "solid" };
    act(() => void lightsStore.ingest(lightsNow(stripRow("lit", { id: "a" }), stripRow("ready", { id: "b", address: "COM4" }))));
    const { result, asks } = open();
    expect(asks()).toBe(false);
    expect([...result.current.unlit]).toEqual(["usb-desk"]);
  });

  it("leaves every strip the mode's colour while it is not known which it lights", () => {
    now.previewOn = true;
    act(() => void lightsStore.ingest(lightsNow(stripRow("ready", { id: "a" }), stripRow("ready", { id: "b", address: "COM4" }))));
    expect([...open().result.current.unlit]).toEqual([]);
  });

  // It came on with the Off, and went out with the others.
  it.each([["asked for", false], ["not", true]])("keeps it dark as the lights go off, whichever is heard of first, with the colours %s", (_, previewOn) => {
    const rows = (a: "lit" | "ready") => act(() => void lightsStore.ingest(lightsNow(stripRow(a, { id: "a" }), stripRow("ready", { id: "b", address: "COM4" }))));
    now.previewOn = previewOn;
    now.driven = new Set(["a"]);
    for (const rowsFirst of [true, false]) {
      rows("lit");
      now.mode = { kind: "solid" };
      const { result, rerender, unmount } = open();
      expect([...result.current.unlit]).toEqual(["usb-desk"]);
      if (rowsFirst) rows("ready");
      expect([...result.current.unlit]).toEqual(["usb-desk"]);
      now.mode = { kind: "off" };
      rerender();
      expect([...result.current.unlit]).toEqual(["usb-desk"]);
      if (!rowsFirst) rows("ready");
      expect([...result.current.unlit]).toEqual(["usb-desk"]);
      unmount();
    }
  });
});
