import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as lightsApi from "@/features/lights/lightsApi";
import { lightAdded, type LightAdded } from "@/features/lights/state/lightAdded";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { AddLightStatusCode, LightDeviceResult, LightRow, LightsSnapshot, ReplaceLightStatusCode } from "@/shared/contracts/lights";
import type { ShellState } from "@/shared/contracts/shell";
import { hueRow, lightsNow, stripRow } from "@/test/lights";

import type * as roster from "../../model/usbStripRoster";
import { addFound, moveOnto } from "../addLight";

const mocks = vi.hoisted(() => ({
  getLights: vi.fn<typeof lightsApi.getLights>(),
  addLight: vi.fn<typeof lightsApi.addLight>(),
  replaceLight: vi.fn<typeof lightsApi.replaceLight>(),
  findLightAt: vi.fn<typeof lightsApi.findLightAt>(),
  retryLight: vi.fn<typeof lightsApi.retryLight>(),
  ensure: vi.fn<typeof roster.ensureStripForPort>(async () => []),
  move: vi.fn<typeof roster.moveStripToPort>(async () => {}),
  off: vi.fn<typeof roster.moveStripOffPort>(async () => {}),
  load: vi.fn<() => Promise<ShellState>>(),
}));
vi.mock("@/features/lights/lightsApi", () => mocks);
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: mocks.load } }));
vi.mock("../../model/usbStripRoster", () => ({ ensureStripForPort: mocks.ensure, moveStripToPort: mocks.move, moveStripOffPort: mocks.off }));

const desk = stripRow("lit", { id: "desk", address: "COM3" });
const shelf = stripRow("oneColour", { id: "shelf", address: "COM4", brand: "adalight" });

const answer = <T extends string>(code: T, snapshot: LightsSnapshot, rest: Partial<LightDeviceResult<T>> = {}): LightDeviceResult<T> => ({
  status: { code, message: "", details: null },
  lightId: null,
  reason: null,
  snapshot,
  ...rest,
});
const added = (light: LightRow) => answer<AddLightStatusCode>("LIGHT_ADDED", lightsNow(desk, light), { lightId: light.id });

const heard: LightAdded[] = [];
lightAdded.subscribe((event) => heard.push(event));

beforeEach(() => {
  vi.clearAllMocks();
  heard.length = 0;
  mocks.load.mockResolvedValue({} as ShellState);
  lightsStore.ingest(lightsNow(desk));
});

describe("adding what was found", () => {
  it("makes a second strip beside the first, puts it in the room, and tells who listens", async () => {
    mocks.addLight.mockResolvedValue(added(shelf));
    expect(await addFound("usb:COM4")).toEqual({ kind: "added", id: "shelf" });
    expect(mocks.addLight).toHaveBeenCalledExactlyOnceWith("usb:COM4");
    // A placement without a port belongs to the strip that was there first.
    expect(mocks.ensure).toHaveBeenCalledExactlyOnceWith("COM4", false);
    expect(heard).toEqual([{ id: "shelf" }]);
    expect(lightsStore.store.get().snapshot?.lights.map(({ id }) => id)).toEqual(["desk", "shelf"]);
  });

  // A drawing without a port was the WLED light's, and became the new strip's.
  it.each<[string, LightRow, boolean]>([
    ["a WLED light", stripRow("lit", { id: "panel", brand: "wled", address: "10.0.0.7" }), false],
    ["a light without a controller", stripRow("noController", { id: "wall", brand: null, address: null }), false],
    ["Hue alone", hueRow(), true],
  ])("lets it take a drawing without a port only when it is the first strip light: beside %s", async (_, before, itsOwn) => {
    lightsStore.ingest(lightsNow(before));
    mocks.addLight.mockResolvedValue(answer<AddLightStatusCode>("LIGHT_ADDED", lightsNow(before, shelf), { lightId: "shelf" }));
    await addFound("usb:COM4");
    expect(mocks.ensure).toHaveBeenCalledExactlyOnceWith("COM4", itsOwn);
  });

  it.each([
    ["LIGHT_GONE", null, null, "setup:notAdded", "device:strip.add.gone", "LIGHT_GONE"],
    ["LIGHT_LIMIT_REACHED", null, null, "setup:notAdded", "device:strip.add.tooMany", "LIGHT_LIMIT_REACHED"],
    ["LIGHT_NOT_SAVED", null, "disk full", "setup:notAdded", "device:strip.add.notSaved", "LIGHT_NOT_SAVED"],
    ["LIGHT_NOT_OPENED", "portInUse", "CONNECT_IO_ERROR", "lights:state.openFailed", "lights:why.portInUse", "CONNECT_IO_ERROR"],
    // Linux alone, where the group is what helps.
    ["LIGHT_NOT_OPENED", "permissionDenied", null, "lights:state.needsPermission", "device:healthCheck.serialHealthCodes.CONNECT_PERMISSION_DENIED.hint", "LIGHT_NOT_OPENED"],
    ["LIGHT_NOT_OPENED", "noAnswer", null, "lights:state.unreachable", "lights:why.noAnswer", "LIGHT_NOT_OPENED"],
  ] as const)("says why with %s (%s), and touches nothing", async (code, reason, details, word, message, shown) => {
    mocks.addLight.mockResolvedValue({ ...answer<AddLightStatusCode>(code, lightsNow(desk), { reason }), status: { code, message: "", details } });
    expect(await addFound("usb:COM4")).toEqual({ kind: "problem", problem: { word, message, code: shown } });
    expect(mocks.ensure).not.toHaveBeenCalled();
    expect(heard).toEqual([]);
  });
});

describe("giving a light another device", () => {
  it("moves its place in the room to the new port", async () => {
    mocks.replaceLight.mockResolvedValue(
      answer<ReplaceLightStatusCode>("LIGHT_REPLACED", lightsNow({ ...desk, address: "COM9" }), { lightId: "desk" }),
    );
    expect(await moveOnto("desk", "usb:COM9")).toEqual({ kind: "added", id: "desk" });
    expect(mocks.replaceLight).toHaveBeenCalledExactlyOnceWith("desk", "usb:COM9");
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith("COM3", "COM9", true);
    expect(mocks.ensure).not.toHaveBeenCalled();
  });

  it("leaves a drawing without a port to the other light", async () => {
    const wall = stripRow("noController", { id: "wall", brand: null, address: null });
    lightsStore.ingest(lightsNow(stripRow("lit", { id: "panel", brand: "wled", address: "10.0.0.7" }), wall));
    mocks.replaceLight.mockResolvedValue(
      answer<ReplaceLightStatusCode>("LIGHT_REPLACED", lightsNow({ ...shelf, id: "wall" }), { lightId: "wall" }),
    );
    await moveOnto("wall", "usb:COM4");
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith(null, "COM4", false);
  });

  it("lets go of the port in the room for a WLED device, and leaves the room alone for one that would not open", async () => {
    mocks.replaceLight.mockResolvedValueOnce(
      answer<ReplaceLightStatusCode>("LIGHT_REPLACED", lightsNow({ ...desk, brand: "wled", address: "10.0.0.7" }), { lightId: "desk" }),
    );
    await moveOnto("desk", "wled:10.0.0.7");
    expect(mocks.off).toHaveBeenCalledExactlyOnceWith("COM3", "desk");
    lightsStore.ingest(lightsNow(desk));
    mocks.replaceLight.mockResolvedValueOnce(answer<ReplaceLightStatusCode>("LIGHT_NOT_OPENED", lightsNow(desk), { reason: "noAnswer" }));
    expect(await moveOnto("desk", "wled:10.0.0.7")).toMatchObject({ problem: { message: "lights:why.noAnswer" } });
    expect(mocks.move).not.toHaveBeenCalled();
    expect(mocks.off).toHaveBeenCalledOnce();
  });
});

