import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as lightsApi from "@/features/lights/lightsApi";
import { lightAdded, type LightAdded } from "@/features/lights/state/lightAdded";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { AddLightStatusCode, FindLightStatusCode, LightDeviceResult, LightRow, LightsSnapshot, ReplaceLightStatusCode } from "@/shared/contracts/lights";
import type { ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";
import { brandRow, foundWled, hueRow, lightsFound, lightsNow, stripRow } from "@/test/lights";

import type * as roster from "../../model/usbStripRoster";
import { addAt, addFound, moveOnto } from "../addLight";
import { firmwareAssumed } from "../assumedFirmware";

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
const found = (code: FindLightStatusCode, snapshot: LightsSnapshot, foundId: string | null = null) => ({
  status: { code, message: "", details: null },
  foundId,
  snapshot,
});

const heard: LightAdded[] = [];
lightAdded.subscribe((event) => heard.push(event));

beforeEach(() => {
  vi.clearAllMocks();
  heard.length = 0;
  mocks.load.mockResolvedValue({} as ShellState);
  lightsStore.ingest(lightsNow(desk));
});

describe("adding what was found", () => {
  it.each([
    ["LIGHT_SECRET_NOT_SAVED", "device:strip.add.keyNotSaved"],
  ] as const)("says what %s asks of the user", async (code, message) => {
    mocks.addLight.mockResolvedValue(answer<AddLightStatusCode>(code, lightsNow(desk)));
    expect(await addFound("usb:COM4")).toMatchObject({ kind: "problem", problem: { message, code } });
    expect(heard).toEqual([]);
  });

  it.each([
    [answer<AddLightStatusCode>("LIGHT_HAS_PARTS", lightsNow(desk)), { kind: "parts", parts: [] }],
    [answer<AddLightStatusCode>("LIGHT_NOT_OPENED", lightsNow(desk), { reason: "needsPairing" }), { kind: "needs", what: "pairing", foundId: "usb:COM4" }],
    [answer<AddLightStatusCode>("LIGHT_NOT_OPENED", lightsNow(desk), { reason: "allowLocalControl" }), { kind: "needs", what: "permission", foundId: "usb:COM4" }],
    [{ ...answer<AddLightStatusCode>("LIGHT_NEEDS_SETTING", lightsNow(desk)), status: { code: "LIGHT_NEEDS_SETTING", message: "", details: "zones" } } as const, { kind: "needs", what: "zones", foundId: "usb:COM4" }],
    // A word this build does not know is no step it could open.
    [{ ...answer<AddLightStatusCode>("LIGHT_NEEDS_SETTING", lightsNow(desk)), status: { code: "LIGHT_NEEDS_SETTING", message: "", details: "colour" } } as const, { kind: "problem" }],
  ])("says what a light needs before it can be one: %#", async (result, outcome) => {
    mocks.addLight.mockResolvedValue(result);
    expect(await addFound("usb:COM4")).toMatchObject(outcome);
    expect(heard).toEqual([]);
  });

  it("knows a light that can never say that it is lit", async () => {
    const box = brandRow("lit", { id: "box", brand: "ddp", device: { called: "DDP", partKind: null, model: null, shape: "chain", sides: null, settings: {}, counts: [], countFrom: "user", hint: null, confirmed: false, colorOrder: null } });
    mocks.addLight.mockResolvedValue(added(box));
    expect(await addFound("ddp:10.0.0.9")).toEqual({ kind: "added", id: "box", unsure: true });
    expect(mocks.ensure).not.toHaveBeenCalled();
  });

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

  it("says a silent controller was taken for Adalight, and not one that answered", async () => {
    mocks.addLight.mockResolvedValue(added(shelf));
    await addFound("usb:COM4");
    expect(firmwareAssumed("COM4")).toBe(true);
    const firmware = { version: "1.4", versionRaw: 0x0104, profile: "adalight", pixelLayout: "rgb" } as const;
    mocks.addLight.mockResolvedValue(added({ ...shelf, firmware }));
    await addFound("usb:COM4");
    expect(firmwareAssumed("COM4")).toBe(false);
  });

  it("opens the light it is already", async () => {
    mocks.addLight.mockResolvedValue(answer("LIGHT_ALREADY_ADDED", lightsNow(desk), { lightId: "desk" }));
    expect(await addFound("usb:COM3")).toEqual({ kind: "opened", id: "desk" });
    expect(heard).toEqual([]);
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

  it("comes back with a line when the call itself breaks", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    mocks.addLight.mockRejectedValue(new Error("IPC dropped"));
    expect(await addFound("usb:COM4")).toMatchObject({ kind: "problem", problem: { message: "device:strip.add.failed" } });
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

  const bare = stripRow("noController", { id: "wall", brand: null, address: null });
  const heardFrom = { version: "1.4", versionRaw: 0x0104, profile: "adalight", pixelLayout: "rgb" } as const;
  it.each<[string, LightRow, LedStrip["hardware"], Partial<LightRow>, boolean]>([
    ["a first controller that says nothing", bare, {}, {}, true],
    ["a first controller that answered", bare, {}, { firmware: heardFrom }, false],
    ["a light saved with Adalight before it had one", bare, { firmwareProfile: "adalight" }, {}, false],
    ["a light that had another", desk, {}, {}, false],
  ])("says whether Adalight was assumed for %s", async (_, before, hardware, patch, assumed) => {
    lightsStore.ingest(lightsNow(before));
    const saved: LedStrip = { id: before.id, enabled: true, transport: null, hardware };
    mocks.load.mockResolvedValue({ ledStrips: [saved] } as unknown as ShellState);
    const now = { ...shelf, id: before.id, ...patch };
    mocks.replaceLight.mockResolvedValue(answer<ReplaceLightStatusCode>("LIGHT_REPLACED", lightsNow(now), { lightId: before.id }));
    await moveOnto(before.id, "usb:COM4");
    expect(firmwareAssumed("COM4")).toBe(assumed);
    expect(heard).toEqual([{ id: before.id, replaced: before.brand !== null }]);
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

describe("a typed address", () => {
  const panel = foundWled("10.0.0.7");

  it("adds what answers there, or gives it to the light it was typed for", async () => {
    mocks.findLightAt.mockResolvedValue(found("LIGHT_FOUND", lightsFound([panel], [desk]), panel.foundId));
    mocks.addLight.mockResolvedValue(added(shelf));
    await addAt("10.0.0.7", null, { brand: "wled" });
    expect(mocks.findLightAt).toHaveBeenCalledWith("wled", "10.0.0.7", undefined);
    expect(mocks.addLight).toHaveBeenCalledExactlyOnceWith(panel.foundId);

    mocks.findLightAt.mockResolvedValue(found("LIGHT_FOUND", lightsFound([panel], [desk]), panel.foundId));
    mocks.replaceLight.mockResolvedValue(answer<ReplaceLightStatusCode>("LIGHT_REPLACED", lightsNow(desk), { lightId: "desk" }));
    await addAt("10.0.0.7", "desk");
    expect(mocks.replaceLight).toHaveBeenCalledExactlyOnceWith("desk", panel.foundId);
  });

  it("adds nothing while it may be the one that is missing: its row asks", async () => {
    const maybe = { ...panel, maybeLightId: "shelf" };
    mocks.findLightAt.mockResolvedValue(found("LIGHT_FOUND", lightsFound([maybe], [desk]), panel.foundId));
    expect(await addAt("10.0.0.7", null)).toEqual({ kind: "asked" });
    expect(mocks.addLight).not.toHaveBeenCalled();
  });

  it("leaves what a question has to be asked about in the list", async () => {
    mocks.findLightAt.mockResolvedValue(found("LIGHT_FOUND", lightsFound([panel], [desk]), panel.foundId));
    const asksFirst = vi.fn<(each: typeof panel) => boolean>(() => true);
    expect(await addAt("10.0.0.7", "desk", { asksFirst })).toEqual({ kind: "asked" });
    expect(asksFirst).toHaveBeenCalledExactlyOnceWith(panel);
    expect(mocks.replaceLight).not.toHaveBeenCalled();
  });

  // Typing the address of a device that is there made a second strip of it.
  it("opens the light it is already, and refuses it to another one", async () => {
    const own = { ...panel, lightId: "shelf" };
    mocks.findLightAt.mockImplementation(async () => found("LIGHT_FOUND", lightsFound([own], [desk, shelf]), panel.foundId));
    mocks.retryLight.mockImplementation(async () => ({ status: { code: "LIGHT_RETRYING", message: "", details: null }, snapshot: lightsNow(desk, shelf) }));
    expect(await addAt("10.0.0.7", null)).toEqual({ kind: "opened", id: "shelf" });
    expect(await addAt("10.0.0.7", "shelf")).toEqual({ kind: "opened", id: "shelf" });
    expect(await addAt("10.0.0.7", "desk")).toMatchObject({ problem: { message: "device:strip.add.already" } });
    expect(mocks.addLight).not.toHaveBeenCalled();
    expect(mocks.replaceLight).not.toHaveBeenCalled();
  });

  it.each([
    ["LIGHT_ADDRESS_INVALID", "device:page.wled.status.invalidIp"],
    ["LIGHT_NO_ANSWER", "device:page.wled.status.discoveryTimeout"],
    ["LIGHT_OTHER_DEVICE", "device:page.wled.status.protocolMismatch"],
  ] as const)("says what %s means", async (code, message) => {
    mocks.findLightAt.mockResolvedValue(found(code, lightsNow(desk)));
    expect(await addAt("10.0.0.7", null)).toEqual({ kind: "problem", problem: { word: "setup:notAdded", message, code } });
  });
});
