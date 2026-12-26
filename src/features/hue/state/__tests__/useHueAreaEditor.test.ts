import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HueEntertainmentAreaSummary } from "@/shared/contracts/hue";
import type { HueAreaChangeResult, HueAreaLight, HueAreaReadResult, HueAreaState, HueAreaUndo } from "@/shared/contracts/hueAreas";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { __resetSessionStateForTests } from "@/shared/lib/useSessionState";

import type * as areasApi from "../../hueAreasApi";
import { hueAreaMoves } from "../../hueAreaMoves";
import type * as onboardingApi from "../../hueOnboardingApi";
import type { HueAreaAnswer, HueAreaRow, UseHueOnboardingResult } from "../../model/onboardingTypes";
import { hueState, runtime } from "../../ui/__tests__/hueFixture";
import { useHueAreaChoice } from "../../ui/useHueAreaChoice";
import { useHueAreaEditor } from "../useHueAreaEditor";

const readMock = vi.fn<typeof areasApi.readHueArea>();
const createMock = vi.fn<typeof areasApi.createHueArea>();
const saveMock = vi.fn<typeof areasApi.saveHueArea>();
const deleteMock = vi.fn<typeof areasApi.deleteHueArea>();
const undoMock = vi.fn<typeof areasApi.undoHueAreaChange>();
const allowMock = vi.fn<typeof areasApi.allowHueAreaChange>();
const listMock = vi.fn<typeof onboardingApi.listHueEntertainmentAreas>();

vi.mock("../../hueAreasApi", () => ({
  readHueArea: (...args: Parameters<typeof readMock>) => readMock(...args),
  createHueArea: (...args: Parameters<typeof createMock>) => createMock(...args),
  saveHueArea: (...args: Parameters<typeof saveMock>) => saveMock(...args),
  deleteHueArea: (...args: Parameters<typeof deleteMock>) => deleteMock(...args),
  undoHueAreaChange: (...args: Parameters<typeof undoMock>) => undoMock(...args),
  allowHueAreaChange: (...args: Parameters<typeof allowMock>) => allowMock(...args),
}));
vi.mock("../../hueOnboardingApi", () => ({
  listHueEntertainmentAreas: (...args: Parameters<typeof listMock>) => listMock(...args),
}));

const file = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => file.state,
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      const partial = fn(file.state);
      return (file.state = partial ? { ...file.state, ...partial } : file.state);
    },
  },
}));
const saved = () => file.state as Partial<ShellState>;

const light = (serviceId: string, patch: Partial<HueAreaLight> = {}): HueAreaLight => ({
  serviceId,
  lightId: `light-${serviceId}`,
  name: serviceId,
  archetype: null,
  roomId: "living",
  roomName: "Living room",
  inArea: true,
  canJoin: true,
  points: [{ x: -0.8, y: 0.9, z: 0 }],
  spot: "frontLeft",
  placeFrom: "bridge",
  suggested: false,
  ...patch,
});
const areaState = (patch: Partial<HueAreaState> = {}): HueAreaState => ({
  id: "tv",
  name: "TV",
  kind: "screen",
  revision: "r1",
  streamer: "none",
  mayChange: true,
  channels: [{ channelId: 0, lightKey: "play:0", positionX: -0.8, positionY: 0.9, positionZ: 0 }],
  ...patch,
});
const read = (patch: Partial<HueAreaReadResult> = {}): HueAreaReadResult => ({
  status: { code: "HUE_AREA_READ", message: "", details: null },
  area: areaState(),
  lights: [light("play"), light("lamp", { inArea: false })],
  rooms: [], suggestedName: null,
  areaIds: ["tv"],
  ...patch,
});
const offer = read({ area: null, lights: [light("play", { inArea: false, suggested: true })], rooms: [], suggestedName: "Living room", areaIds: [] });
const silent = read({ status: { code: "HUE_AREA_NOT_REACHED", message: "", details: null }, area: null, lights: [], areaIds: [] });

const summary = (id: string, name = id): HueEntertainmentAreaSummary => ({ id, name, roomName: null, kind: "screen", channelCount: 1, lightCount: 1, activeStreamer: false });
const undoOf = (of: HueAreaUndo["of"], areaId: string, id = 1): HueAreaUndo => ({ id, of, areaId, areaName: areaId.toUpperCase() });
function result<TCode extends string>(code: TCode, patch: Partial<HueAreaChangeResult<TCode>> = {}): HueAreaChangeResult<TCode> {
  return { status: { code, message: "", details: null }, area: null, areas: null, notSaved: [], undo: null, replacedAreaId: null, ...patch };
}
const listed = (...areas: HueEntertainmentAreaSummary[]) => [{ roomName: "", areas: areas as HueAreaRow[] }];
const LIST_FAILED = { status: { code: "HUE_AREA_LIST_FAILED" as const, message: "", details: null }, areas: [] };
const listOk = (...areas: HueEntertainmentAreaSummary[]) => ({
  status: { code: areas.length > 0 ? ("HUE_AREA_LIST_OK" as const) : ("HUE_AREA_LIST_EMPTY" as const), message: "", details: null },
  areas,
});

const pick = vi.fn<(areaId: string) => void>();
/** The page's own state follows an answer as the real one does. */
function editor(start: Partial<UseHueOnboardingResult> = {}, choosing?: boolean) {
  const refreshChannels = vi.fn<UseHueOnboardingResult["refreshChannels"]>(async () => null);
  const world = { hue: hueState({ areaGroups: listed(summary("tv")), selectedAreaId: "tv", refreshChannels, ...start }) };
  world.hue.takeAreaAnswer = ({ areas }: HueAreaAnswer) => {
    if (areas) world.hue = { ...world.hue, areaGroups: areas.length > 0 ? listed(...areas) : [] };
  };
  world.hue.selectArea = (areaId) => {
    world.hue = { ...world.hue, selectedAreaId: areaId };
    file.state = { ...file.state, lastHueAreaId: areaId ?? undefined };
  };
  const view = renderHook(() => {
    const choice = useHueAreaChoice(world.hue, true);
    const picks = (areaId: string) => {
      pick(areaId);
      choice.pick(areaId);
    };
    return useHueAreaEditor({ hue: world.hue, isChoosing: choosing ?? world.hue.selectedAreaId === null, pick: picks, nameless: "Lights" });
  });
  return { ...view, world, refreshChannels };
}
const none = { areaGroups: [], selectedAreaId: null, selectedArea: null };
const placed = (lightKey: string, x: number, y: number): HueChannelPlacement => ({ channelIndex: 0, channelId: 0, lightKey, entertainmentAreaId: "tv", x, y, z: 0.3, zOrigin: "user" });

async function opened(start?: Partial<UseHueOnboardingResult>) {
  const view = editor(start);
  act(() => view.result.current.edit("tv"));
  await waitFor(() => expect(view.result.current.open?.draft).not.toBeNull());
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  readMock.mockResolvedValue(read());
  file.state = { roomMap: { ...DEFAULT_ROOM_MAP, hueChannels: [placed("play:0", -0.5, 0.5)] } };
});

describe("a bridge without an area", () => {
  beforeEach(() => void readMock.mockResolvedValue(offer));

  it("has the new one filled in at once, and makes and chooses it on one press", async () => {
    const { result: view } = editor(none);
    await waitFor(() => expect(view.current.open?.draft?.name).toBe("Living room"));
    expect(view.current.open?.isFirst).toBe(true);
    createMock.mockResolvedValue(result("HUE_AREA_CREATED", { area: areaState({ id: "new" }), areas: [summary("new")], undo: undoOf("create", "new") }));

    await act(async () => view.current.create());

    expect(createMock).toHaveBeenCalledWith(
      { bridgeIp: "192.168.1.10", username: "app-user" },
      { name: "Living room", lights: [{ serviceId: "play", points: light("play").points }] },
      [],
    );
    expect(pick).toHaveBeenCalledExactlyOnceWith("new");
    expect(view.current.open).toBeNull();
    expect(view.current.undo).toMatchObject({ of: "create", areaId: "new", isSure: true });
  });

  it("does not open before the bridge has said that there is none", () => {
    const { result: view } = editor({ ...none, areasRead: false });
    expect(view.current.open).toBeNull();
    expect(readMock).not.toHaveBeenCalled();
  });

  it("shows and chooses the one made on the phone meanwhile, and makes no twin", async () => {
    const { result: view } = editor(none);
    await waitFor(() => expect(view.current.open?.read).not.toBeNull());
    createMock.mockResolvedValue(result("HUE_AREA_LIST_CHANGED", { areas: [summary("phone", "Phone")] }));

    await act(async () => view.current.create());

    expect(pick).toHaveBeenCalledExactlyOnceWith("phone");
    expect(view.current.open).toBeNull();
    expect(view.current.message).toMatchObject({ text: "hue:areaEdit.says.listChanged", name: "Phone" });
  });

  it("offers to read again while the bridge is silent", async () => {
    readMock.mockResolvedValueOnce(silent);
    const { result: view } = editor(none);
    await waitFor(() => expect(view.current.message?.wayOut).toBe("readAgain"));
    await act(async () => view.current.readAgain());
    expect(view.current.open?.draft?.name).toBe("Living room");
    expect(view.current.message).toBeNull();
  });

  it.each([
    ["is there after all", listOk(summary("made", "Living room")), "hue:areaEdit.done.create", ["made"]],
    ["is not there", listOk(), "hue:areaEdit.says.notReached", []],
    ["cannot be told", LIST_FAILED, "hue:areaEdit.says.createUnknown", []],
  ])("reads the list again when a creation's end was not seen, and says that it %s", async (_what, list, text, chosen) => {
    const { result: view } = editor(none);
    await waitFor(() => expect(view.current.open?.read).not.toBeNull());
    createMock.mockResolvedValue(result("HUE_AREA_OUTCOME_UNKNOWN"));
    listMock.mockResolvedValue(list);
    readMock.mockResolvedValue(read({ area: areaState({ id: "made", name: "Living room" }), lights: [light("play")] }));

    await act(async () => view.current.create());

    expect(view.current.message?.text).toBe(text);
    expect(pick.mock.calls.flat()).toEqual(chosen);
  });
});

describe("a new area beside another", () => {
  it("leaves the lit one as it is", async () => {
    readMock.mockResolvedValue({ ...offer, areaIds: ["tv"] });
    const { result: view } = editor({ runtimeStatus: runtime("Running", "HUE_STREAM_RUNNING") });
    act(() => view.current.startNew());
    await waitFor(() => expect(view.current.open?.draft).not.toBeNull());
    createMock.mockResolvedValue(result("HUE_AREA_CREATED", { area: areaState({ id: "desk" }), areas: [summary("tv"), summary("desk")], undo: undoOf("create", "desk") }));

    await act(async () => view.current.create());

    expect(pick).not.toHaveBeenCalled();
    expect(view.current.undo?.areaId).toBe("desk");
  });

  it("keeps what was filled in when another appears, and makes it on the next press", async () => {
    readMock.mockResolvedValue({ ...offer, areaIds: ["tv"] });
    const { result: view } = editor();
    act(() => view.current.startNew());
    await waitFor(() => expect(view.current.open?.draft).not.toBeNull());
    createMock.mockResolvedValueOnce(result("HUE_AREA_LIST_CHANGED", { areas: [summary("tv"), summary("phone")] }));
    await act(async () => view.current.create());
    expect(view.current.open?.draft?.name).toBe("Living room");

    createMock.mockResolvedValueOnce(result("HUE_AREA_CREATED", { area: areaState({ id: "desk" }) }));
    await act(async () => view.current.create());
    expect(createMock.mock.calls[1]?.[2]).toEqual(["tv", "phone"]);
  });
});

describe("saving", () => {
  it("sends only what differs, and takes the bridge's new place into the room", async () => {
    const { result: view, refreshChannels } = await opened();
    act(() => view.current.place("play", "backRight"));
    const area = areaState({ revision: "r2", channels: [{ channelId: 0, lightKey: "play:0", positionX: 0.8, positionY: -0.8, positionZ: 0 }] });
    saveMock.mockResolvedValue(result("HUE_AREA_SAVED", { area, undo: undoOf("edit", "tv") }));

    await act(async () => view.current.save());

    expect(saveMock.mock.calls[0]?.slice(1)).toEqual(["tv", "r1", { moved: [{ serviceId: "play", spot: "backRight" }] }]);
    expect(saved().roomMap?.hueChannels[0]).toMatchObject({ x: 0.8, y: -0.8, z: 0.3 });
    expect(saved().hueBridgeSyncedPositions?.tv).toEqual([{ channelId: 0, positionX: 0.8, positionY: -0.8, positionZ: 0 }]);
    expect(refreshChannels).toHaveBeenCalled();
    expect(view.current.open).toBeNull();

    undoMock.mockResolvedValue(result("HUE_AREA_UNDONE", { area: areaState() }));
    await act(async () => view.current.takeBack());
    expect(undoMock.mock.calls[0]?.[1]).toBe(1);
    // Where the room had it, which was not where the bridge had it.
    expect(saved().roomMap?.hueChannels[0]).toMatchObject({ x: -0.5, y: 0.5 });
    expect(view.current.undo).toBeNull();
    expect(view.current.message).toMatchObject({ text: "hue:areaEdit.undone.edit" });
  });

  it("closes without a word to the bridge when nothing was changed", async () => {
    const { result: view } = await opened();
    await act(async () => view.current.save());
    expect(saveMock).not.toHaveBeenCalled();
    expect(view.current.open).toBeNull();
  });

  // The room is what the lights follow, and it had the light elsewhere.
  it("takes a picked place into the room where the bridge has the light there already", async () => {
    readMock.mockResolvedValue(read({ lights: [light("play", { placeFrom: "room" })] }));
    const { result: view, refreshChannels } = await opened();
    act(() => view.current.place("play", "frontLeft"));
    saveMock.mockResolvedValue(result("HUE_AREA_NOTHING_TO_SAVE", { area: areaState() }));

    await act(async () => view.current.save());

    expect(saveMock.mock.calls[0]?.[3]).toEqual({ moved: [{ serviceId: "play", spot: "frontLeft" }] });
    expect(saved().roomMap?.hueChannels[0]).toMatchObject({ x: -0.8, y: 0.9, z: 0.3 });
    expect(refreshChannels).toHaveBeenCalled();
    expect(view.current.open).toBeNull();
    expect(view.current.message).toMatchObject({ text: "hue:areaEdit.done.places", isGood: true });
  });

  it("asks once for an area not made here, and saves on yes", async () => {
    const { result: view } = await opened();
    act(() => view.current.rename("Salon"));
    saveMock.mockResolvedValueOnce(result("HUE_AREA_ASK_FIRST"));
    await act(async () => view.current.save());
    expect(view.current.asking).toBe("save");
    expect(allowMock).not.toHaveBeenCalled();

    allowMock.mockResolvedValue({ code: "HUE_AREA_ALLOWED", message: "", details: null });
    saveMock.mockResolvedValueOnce(result("HUE_AREA_SAVED", { area: areaState({ name: "Salon" }), undo: undoOf("edit", "tv") }));
    await act(async () => view.current.answer(true));
    expect(allowMock).toHaveBeenCalledExactlyOnceWith("tv");
    expect(saveMock).toHaveBeenCalledTimes(2);
    expect(view.current.open).toBeNull();
  });

  it("writes nothing on no, and keeps what was typed", async () => {
    const { result: view } = await opened();
    act(() => view.current.rename("Salon"));
    saveMock.mockResolvedValueOnce(result("HUE_AREA_ASK_FIRST"));
    await act(async () => view.current.save());
    await act(async () => view.current.answer(false));
    expect(allowMock).not.toHaveBeenCalled();
    expect(view.current.open?.draft?.name).toBe("Salon");
  });

  // The bridge may refuse new places while it streams, but the stream is ours and follows the room.
  it("puts a place the bridge refused while lit into the room all the same", async () => {
    const { result: view } = await opened({ runtimeStatus: runtime("Running", "HUE_STREAM_RUNNING") });
    act(() => view.current.place("play", "backRight"));
    saveMock.mockResolvedValue(result("HUE_AREA_REFUSED", { area: areaState({ streamer: "ours" }), notSaved: ["places"] }));

    await act(async () => view.current.save());

    expect(saved().roomMap?.hueChannels[0]).toMatchObject({ x: 0.8, y: -0.8 });
    expect(saved().hueBridgeSyncedPositions?.tv?.[0]).toMatchObject({ positionX: -0.8, positionY: 0.9 });
    expect(view.current.open).toBeNull();
    expect(view.current.message?.text).toBe("hue:areaEdit.says.placesHere");
  });

  describe("a name the bridge refused with the places, while lit", () => {
    const ours = areaState({ streamer: "ours" });
    const refusing = async (code: "HUE_AREA_REFUSED" | "HUE_AREA_NOT_REACHED") => {
      const view = await opened({ runtimeStatus: runtime("Running", "HUE_STREAM_RUNNING") });
      act(() => {
        view.result.current.rename("Salon");
        view.result.current.place("play", "backRight");
      });
      saveMock.mockResolvedValueOnce(result(code, { area: ours, notSaved: ["name", "places"] }));
      await act(async () => view.result.current.save());
      return view;
    };

    it.each(["HUE_AREA_REFUSED", "HUE_AREA_NOT_REACHED"] as const)("stays in the field and is not called saved (%s)", async (code) => {
      const { result: view } = await refusing(code);
      expect(saved().roomMap?.hueChannels[0]).toMatchObject({ x: 0.8, y: -0.8 });
      expect(view.current.open?.draft?.name).toBe("Salon");
      expect(view.current.message).toMatchObject({ text: "hue:areaEdit.says.notTakenButLit", parts: ["name", "places"], code });
    });

    it("goes with the places on the next press, whose undo puts the light back where it first was", async () => {
      const { result: view } = await refusing("HUE_AREA_REFUSED");
      const area = areaState({ name: "Salon", revision: "r2", channels: [{ channelId: 0, lightKey: "play:0", positionX: 0.8, positionY: -0.8, positionZ: 0 }] });
      saveMock.mockResolvedValueOnce(result("HUE_AREA_SAVED", { area, undo: undoOf("edit", "tv") }));
      await act(async () => view.current.save());
      expect(saveMock.mock.calls[1]?.slice(2)).toEqual(["r1", { name: "Salon", moved: [{ serviceId: "play", spot: "backRight" }] }]);
      expect(view.current.open).toBeNull();

      undoMock.mockResolvedValue(result("HUE_AREA_UNDONE", { area: areaState() }));
      await act(async () => view.current.takeBack());
      expect(saved().roomMap?.hueChannels[0]).toMatchObject({ x: -0.5, y: 0.5 });
    });
  });

  it("sends the rest of a change that landed in part against the area as it then is", async () => {
    const { result: view } = await opened({ runtimeStatus: runtime("Running", "HUE_STREAM_RUNNING") });
    act(() => {
      view.current.rename("Salon");
      view.current.place("play", "backRight");
    });
    const inPart = { area: areaState({ streamer: "ours", revision: "r2" }), notSaved: ["name", "places"] as const, undo: undoOf("edit", "tv") };
    saveMock.mockResolvedValueOnce(result("HUE_AREA_IN_PART", { ...inPart, notSaved: [...inPart.notSaved] }));
    await act(async () => view.current.save());
    expect(view.current.message?.text).toBe("hue:areaEdit.says.notTakenButLit");
    saveMock.mockResolvedValueOnce(result("HUE_AREA_NOT_REACHED"));
    await act(async () => view.current.save());
    expect(saveMock.mock.calls[1]?.slice(2)).toEqual(["r2", { name: "Salon", moved: [{ serviceId: "play", spot: "backRight" }] }]);
  });

  it("does not hand its own places to the undo of an older save when it saved none itself", async () => {
    const { result: view } = await opened({ runtimeStatus: runtime("Running", "HUE_STREAM_RUNNING") });
    const first = undoOf("edit", "tv");
    act(() => view.current.place("play", "backRight"));
    const at = (positionX: number, positionY: number) => areaState({ streamer: "ours", channels: [{ channelId: 0, lightKey: "play:0", positionX, positionY, positionZ: 0 }] });
    saveMock.mockResolvedValueOnce(result("HUE_AREA_SAVED", { area: at(0.8, -0.8), undo: first }));
    await act(async () => view.current.save());
    const { before } = view.current.undo ?? {};
    expect(before).toHaveLength(1);

    await act(async () => view.current.edit("tv"));
    act(() => view.current.place("play", "middle"));
    saveMock.mockResolvedValueOnce(result("HUE_AREA_REFUSED", { area: at(0.8, -0.8), notSaved: ["places"], undo: first }));
    await act(async () => view.current.save());
    expect(view.current.message?.text).toBe("hue:areaEdit.says.placesHere");
    expect(view.current.undo?.before).toEqual(before);
  });

  it("keeps nothing of a change the bridge refused while dark", async () => {
    const { result: view } = await opened();
    act(() => view.current.place("play", "backRight"));
    saveMock.mockResolvedValue(result("HUE_AREA_REFUSED", { area: areaState(), notSaved: ["places"] }));
    await act(async () => view.current.save());
    expect(saved().roomMap?.hueChannels[0]).toMatchObject({ x: -0.5, y: 0.5 });
    expect(view.current.open).not.toBeNull();
    expect(view.current.message?.text).toBe("hue:areaEdit.says.refused");
  });

  it("shows the area as it is by now when somebody else changed it", async () => {
    const { result: view } = await opened();
    act(() => view.current.rename("Salon"));
    saveMock.mockResolvedValue(result("HUE_AREA_CHANGED_ELSEWHERE"));
    readMock.mockResolvedValue(read({ area: areaState({ name: "Phone", revision: "r9" }) }));
    await act(async () => view.current.save());
    expect(view.current.open?.draft?.name).toBe("Phone");
    expect(view.current.message?.text).toBe("hue:areaEdit.says.changed");
  });

  it.each([
    ["it landed", "Salon", "hue:areaEdit.done.edit", null],
    ["it did not", "TV", "hue:areaEdit.says.notReached", "Salon"],
  ])("reads the area again when a save's end was not seen: %s", async (_what, now, text, stillTyped) => {
    const { result: view } = await opened();
    act(() => view.current.rename("Salon"));
    saveMock.mockResolvedValue(result("HUE_AREA_OUTCOME_UNKNOWN"));
    readMock.mockResolvedValue(read({ area: areaState({ name: now, revision: "r2" }) }));
    await act(async () => view.current.save());
    expect(view.current.message?.text).toBe(text);
    expect(view.current.open?.draft?.name ?? null).toBe(stillTyped);
  });

  it("says that nobody knows when that read fails too", async () => {
    const { result: view } = await opened();
    act(() => view.current.rename("Salon"));
    saveMock.mockRejectedValue(new Error("ipc died"));
    readMock.mockResolvedValue(silent);
    await act(async () => view.current.save());
    expect(view.current.message?.text).toBe("hue:areaEdit.says.saveUnknown");
    expect(view.current.open?.draft?.name).toBe("Salon");
  });

  // Hue was off the area for the write, so the bridge's no is one: nothing is kept in the room.
  it("keeps a draft whose lights the bridge refused while Hue was let go of", async () => {
    const { result: view } = await opened({ runtimeStatus: runtime("Running", "HUE_STREAM_RUNNING") });
    act(() => {
      view.current.place("play", "backRight");
      view.current.tick("lamp", true);
    });
    saveMock.mockResolvedValue(result("HUE_AREA_REFUSED", { area: areaState({ streamer: "ours" }), notSaved: ["lights", "places"] }));
    await act(async () => view.current.save());
    expect(saved().roomMap?.hueChannels[0]).toMatchObject({ x: -0.5, y: 0.5 });
    expect(view.current.open?.draft?.ticked.has("lamp")).toBe(true);
    expect(view.current.message?.text).toBe("hue:areaEdit.says.refused");
  });

  it("pauses Hue only for lights that come or go while the area is lit", async () => {
    const { result: view } = await opened({ runtimeStatus: runtime("Starting", "HUE_STREAM_STARTING") });
    expect(view.current.isLit).toBe(true);
    act(() => view.current.place("play", "middle"));
    expect(view.current.pausesHue).toBe(false);
    act(() => view.current.tick("lamp", true));
    expect(view.current.pausesHue).toBe(true);
  });

  it("says that Hue pauses until the save is over, whatever the runtime reads meanwhile", async () => {
    const lit = runtime("Running", "HUE_STREAM_RUNNING");
    const { result: view, rerender, world } = await opened({ runtimeStatus: lit });
    const reads = (runtimeStatus: typeof lit) => {
      world.hue = { ...world.hue, runtimeStatus };
      rerender();
    };
    act(() => view.current.tick("lamp", true));
    expect(view.current.isPausing).toBe(false);
    let answer: (saved: Awaited<ReturnType<typeof saveMock>>) => void = () => {};
    saveMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    act(() => void view.current.save());
    reads(runtime("Idle", "HUE_STREAM_STOPPED"));
    expect(view.current).toMatchObject({ pausesHue: true, isPausing: true });
    reads(lit);
    await act(async () => answer(result("HUE_AREA_SAVED", { area: areaState({ streamer: "ours" }) })));
    expect(view.current).toMatchObject({ open: null, pausesHue: false, isPausing: false });
  });
});

describe("deleting", () => {
  const remove = async (view: Awaited<ReturnType<typeof opened>>["result"]) => {
    const sent = deleteMock.mock.calls.length;
    act(() => view.current.askToDelete());
    expect(deleteMock).toHaveBeenCalledTimes(sent);
    await act(async () => view.current.answer(true));
  };

  it("asks first, then deletes the area as it was shown and offers it back", async () => {
    const { result: view } = await opened();
    deleteMock.mockResolvedValue(result("HUE_AREA_DELETED", { areas: [summary("desk")], undo: undoOf("delete", "tv") }));
    await remove(view);
    expect(deleteMock.mock.calls[0]?.slice(1)).toEqual(["tv", "r1"]);
    expect(view.current.open).toBeNull();
    expect(view.current.undo).toMatchObject({ of: "delete", areaId: "tv", isSure: true });
  });

  it("asks for leave with the same question where the area was not made here", async () => {
    readMock.mockResolvedValue(read({ area: areaState({ mayChange: false }) }));
    const { result: view } = await opened();
    allowMock.mockResolvedValue({ code: "HUE_AREA_ALLOWED", message: "", details: null });
    deleteMock.mockResolvedValue(result("HUE_AREA_DELETED", { areas: [] }));
    await remove(view);
    expect(allowMock).toHaveBeenCalledExactlyOnceWith("tv");
    expect(deleteMock).toHaveBeenCalledOnce();
  });

  it("deletes nothing when the yes could not be saved", async () => {
    readMock.mockResolvedValue(read({ area: areaState({ mayChange: false }) }));
    const { result: view } = await opened();
    allowMock.mockResolvedValue({ code: "HUE_AREA_NOT_KEPT", message: "", details: "disk full" });
    await remove(view);
    expect(deleteMock).not.toHaveBeenCalled();
    expect(view.current.message?.text).toBe("hue:areaEdit.says.answerNotKept");
  });

  const unseen = result("HUE_AREA_OUTCOME_UNKNOWN", { undo: undoOf("delete", "tv") });

  it("reads the list by itself when the end was not seen, and says it is gone", async () => {
    const { result: view } = await opened();
    deleteMock.mockResolvedValue(unseen);
    listMock.mockResolvedValue(listOk(summary("desk")));
    await remove(view);
    expect(view.current.open).toBeNull();
    expect(view.current.undo).toMatchObject({ of: "delete", isSure: true });
  });

  /** Rust lets go of the choice before it asks the bridge, so the page has it before the answer. */
  async function removeUnseen(view: Awaited<ReturnType<typeof opened>>, meanwhile: () => void = () => {}) {
    file.state = { ...file.state, lastHueAreaId: "tv" };
    let answer: (deleted: Awaited<ReturnType<typeof deleteMock>>) => void = () => {};
    deleteMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    listMock.mockResolvedValueOnce(listOk(summary("tv")));
    await remove(view.result);
    view.world.hue.selectArea(null);
    view.rerender();
    meanwhile();
    await act(async () => answer(unseen));
  }

  it("says it stands where the list still has it, chooses it again, and offers nothing back", async () => {
    const view = await opened();
    await removeUnseen(view);
    expect(view.result.current.message?.text).toBe("hue:areaEdit.says.notDeleted");
    expect(view.result.current.undo).toBeNull();
    expect(saved().lastHueAreaId).toBe("tv");
    expect(view.world.hue.selectedAreaId).toBe("tv");
    expect(view.result.current.open?.areaId).toBe("tv");
  });

  it("chooses it again when the page was left meanwhile, but never over another choice", async () => {
    const left = await opened();
    await removeUnseen(left, left.unmount);
    expect(saved().lastHueAreaId).toBe("tv");

    const other = await opened();
    await removeUnseen(other, () => other.world.hue.selectArea("desk"));
    expect(saved().lastHueAreaId).toBe("desk");
  });

  // Rust learns that the area stands by the next list it reads, and a silent bridge gives it none.
  it("does not offer back an area that stands after a later try that failed", async () => {
    const view = await opened();
    await removeUnseen(view);
    deleteMock.mockResolvedValueOnce(result("HUE_AREA_NOT_REACHED", { undo: unseen.undo }));
    await remove(view.result);
    expect(view.result.current.undo).toBeNull();
    act(() => view.result.current.close());
    expect(view.result.current.undo).toBeNull();
  });

  it("keeps a picked place through a delete that did not happen", async () => {
    readMock.mockResolvedValue(read({ lights: [light("play", { placeFrom: "room" })] }));
    const view = await opened();
    act(() => view.result.current.place("play", "frontLeft"));
    await removeUnseen(view);
    expect(view.result.current.open?.draft?.spots.get("play")).toBe("frontLeft");
  });

  it("offers it back as not known only when that read fails too", async () => {
    const { result: view } = await opened();
    deleteMock.mockResolvedValue(unseen);
    listMock.mockResolvedValue(LIST_FAILED);
    await remove(view);
    expect(view.current.undo).toMatchObject({ of: "delete", isSure: false });
    expect(pick).not.toHaveBeenCalled();
  });

  it("keeps the area open when Hue did not let go of it", async () => {
    const { result: view } = await opened();
    deleteMock.mockResolvedValue(result("HUE_AREA_STILL_LIT"));
    await remove(view);
    expect(view.current.open?.areaId).toBe("tv");
    expect(view.current.message?.text).toBe("hue:areaEdit.says.stillLit");
  });

  it("puts the page on a new area once the last one is gone, with the way back under it", async () => {
    const { result: view, world, rerender } = await opened();
    deleteMock.mockResolvedValue(result("HUE_AREA_DELETED", { areas: [], undo: undoOf("delete", "tv") }));
    await remove(view);
    readMock.mockResolvedValue(offer);
    world.hue = { ...world.hue, selectedAreaId: null };
    rerender();
    await waitFor(() => expect(view.current.open?.draft?.name).toBe("Living room"));
    expect(view.current.open?.isFirst).toBe(true);
    expect(view.current.undo?.of).toBe("delete");
  });
});

describe("undoing", () => {
  async function deleted() {
    const view = await opened();
    deleteMock.mockResolvedValue(result("HUE_AREA_DELETED", { areas: [], undo: undoOf("delete", "tv") }));
    act(() => view.result.current.askToDelete());
    await act(async () => view.result.current.answer(true));
    return view;
  }

  it("tells the open room which id a deleted area came back under", async () => {
    const { result: view } = await deleted();
    const moves: unknown[] = [];
    const stop = hueAreaMoves.subscribe((move) => moves.push(move));
    undoMock.mockResolvedValue(result("HUE_AREA_UNDONE", { area: areaState({ id: "tv-again" }), replacedAreaId: "tv" }));
    await act(async () => view.current.takeBack());
    stop();
    expect(moves).toEqual([{ from: "tv", to: "tv-again" }]);
    expect(view.current.message).toMatchObject({ text: "hue:areaEdit.undone.delete", name: "TV" });
  });

  it("works for an area that had never gone and keeps its id", async () => {
    const { result: view } = await deleted();
    const moves: unknown[] = [];
    const stop = hueAreaMoves.subscribe((move) => moves.push(move));
    undoMock.mockResolvedValue(result("HUE_AREA_UNDONE", { area: areaState() }));
    await act(async () => view.current.takeBack());
    stop();
    expect(moves).toEqual([]);
    expect(view.current.undo).toBeNull();
  });

  it("keeps the offer while Rust does, and drops it when Rust has none", async () => {
    const { result: view } = await deleted();
    undoMock.mockResolvedValueOnce(result("HUE_AREA_NOT_REACHED", { undo: undoOf("delete", "tv") }));
    await act(async () => view.current.takeBack());
    expect(view.current.undo).not.toBeNull();
    expect(view.current.message?.text).toBe("hue:areaEdit.says.notReached");
    undoMock.mockResolvedValueOnce(result("HUE_AREA_UNDO_EXPIRED"));
    await act(async () => view.current.takeBack());
    expect(view.current.undo).toBeNull();
  });

  it("names what did not come back", async () => {
    const { result: view } = await deleted();
    undoMock.mockResolvedValue(result("HUE_AREA_IN_PART", { area: areaState(), notSaved: ["relay", "balance"] }));
    await act(async () => view.current.takeBack());
    expect(view.current.message).toMatchObject({ text: "hue:areaEdit.says.undoneInPart.delete", parts: ["relay", "balance"] });
  });

  it("does not say that an area is back whose edit was taken back in part", async () => {
    const { result: view } = await opened();
    act(() => view.current.rename("Salon"));
    saveMock.mockResolvedValue(result("HUE_AREA_SAVED", { area: areaState({ name: "Salon" }), undo: undoOf("edit", "tv") }));
    await act(async () => view.current.save());
    undoMock.mockResolvedValue(result("HUE_AREA_IN_PART", { area: areaState(), notSaved: ["places"] }));
    await act(async () => view.current.takeBack());
    expect(view.current.message).toMatchObject({ text: "hue:areaEdit.says.undoneInPart.edit", parts: ["places"] });
  });

  it.each([
    ["at once", false],
    ["after another creation that failed", true],
  ])("goes back to the area that was chosen before the one that is taken back, %s", async (_when, failsNext) => {
    readMock.mockResolvedValue({ ...offer, areaIds: ["tv"] });
    const { result: view, world, rerender } = editor();
    act(() => view.current.startNew());
    await waitFor(() => expect(view.current.open?.draft).not.toBeNull());
    createMock.mockResolvedValue(result("HUE_AREA_CREATED", { area: areaState({ id: "desk" }), areas: [summary("tv"), summary("desk")], undo: undoOf("create", "desk") }));
    await act(async () => view.current.create());
    rerender();
    expect(world.hue.selectedAreaId).toBe("desk");
    if (failsNext) {
      await act(async () => view.current.startNew());
      createMock.mockResolvedValue(result("HUE_AREA_REFUSED", { areas: [summary("tv"), summary("desk")], undo: undoOf("create", "desk") }));
      await act(async () => view.current.create());
      act(() => view.current.close());
    }
    pick.mockClear();

    undoMock.mockResolvedValue(result("HUE_AREA_UNDONE", { areas: [summary("tv")] }));
    await act(async () => view.current.takeBack());
    expect(pick).toHaveBeenCalledExactlyOnceWith("tv");
  });

  it("is still on offer after the page was left and opened again, for the same bridge only", async () => {
    const first = await deleted();
    first.unmount();
    expect(editor(none, false).result.current.undo?.areaId).toBe("tv");
    expect(editor({ ...none, selectedBridgeId: "other" }, false).result.current.undo).toBeNull();
  });
});
