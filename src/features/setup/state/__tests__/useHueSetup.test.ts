import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as areasApi from "@/features/hue/hueAreasApi";
import type * as onboardingApi from "@/features/hue/hueOnboardingApi";
import type { HueAreaAnswer, HueAreaRow, UseHueOnboardingResult } from "@/features/hue/model/onboardingTypes";
import { hueState } from "@/features/hue/ui/__tests__/hueFixture";
import { lightAdded } from "@/features/lights/state/lightAdded";
import type { HueEntertainmentAreaSummary } from "@/shared/contracts/hue";
import type { HueAreaChangeResult, HueAreaLight, HueAreaReadResult, HueAreaRoom, HueAreaState } from "@/shared/contracts/hueAreas";
import { __resetSessionStateForTests } from "@/shared/lib/useSessionState";

const api = vi.hoisted(() => ({
  readHueArea: vi.fn<typeof areasApi.readHueArea>(),
  createHueArea: vi.fn<typeof areasApi.createHueArea>(),
  saveHueArea: vi.fn<typeof areasApi.saveHueArea>(),
  deleteHueArea: vi.fn<typeof areasApi.deleteHueArea>(),
  allowHueAreaChange: vi.fn<typeof areasApi.allowHueAreaChange>(),
}));
const list = vi.hoisted(() => vi.fn<typeof onboardingApi.listHueEntertainmentAreas>());
vi.mock("@/features/hue/hueOnboardingApi", () => ({ listHueEntertainmentAreas: list }));
vi.mock("@/features/hue/hueAreasApi", () => api);
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { load: async () => ({}), update: async () => ({}) } }));

import { useHueSetup } from "../useHueSetup";

const lamp = (serviceId: string, roomId: string | null, patch: Partial<HueAreaLight> = {}): HueAreaLight => ({
  serviceId,
  lightId: serviceId,
  name: serviceId,
  archetype: null,
  roomId,
  roomName: roomId,
  inArea: false,
  canJoin: true,
  points: [{ x: 0, y: 0.9, z: 0 }],
  spot: "frontMiddle",
  placeFrom: "name",
  suggested: false,
  ...patch,
});
const room = (roomId: string, serviceIds: string[], patch: Partial<HueAreaRoom> = {}): HueAreaRoom => ({
  roomId,
  name: roomId,
  areaName: roomId,
  serviceIds,
  lightCount: serviceIds.length,
  ...patch,
});
const LIVING = room("Living", ["play", "floor"]);
const BEDROOM = room("Bedroom", ["bed"]);
const summary = (id: string, patch: Partial<HueEntertainmentAreaSummary> = {}): HueEntertainmentAreaSummary => ({
  id,
  name: id,
  roomName: null,
  kind: "screen",
  channelCount: 1,
  lightCount: 1,
  activeStreamer: false,
  ...patch,
});
const ok = <C extends string>(code: C) => ({ code, message: "", details: null });
const stateOf = (id: string, revision = "r1"): HueAreaState => ({ id, name: id, kind: "screen", revision, streamer: "none", mayChange: true, channels: [] });
const changed = <C extends string>(code: C, patch: Partial<HueAreaChangeResult<C>> = {}): HueAreaChangeResult<C> => ({
  status: ok(code),
  area: null,
  areas: null,
  notSaved: [],
  undo: null,
  replacedAreaId: null,
  ...patch,
});

/** What the bridge has; a change to it is answered with the list as it is by then. */
let bridge: { areas: HueEntertainmentAreaSummary[]; rooms: HueAreaRoom[]; lights: HueAreaLight[] };
const steps: string[] = [];
const lit: string[] = [];
lightAdded.subscribe(({ id }) => lit.push(id));

const grouped = (areas: HueEntertainmentAreaSummary[]) => (areas.length === 0 ? [] : [{ roomName: "", areas: areas as HueAreaRow[] }]);

function mount(selectedAreaId: string | null = null) {
  const onLit = vi.fn<() => void>();
  const world = { hue: hueState({ areaGroups: grouped(bridge.areas), selectedAreaId, selectedArea: null }) };
  const patch = (next: Partial<UseHueOnboardingResult>) => {
    world.hue = { ...world.hue, ...next };
  };
  patch({
    takeAreaAnswer: ({ areas }: HueAreaAnswer) => areas && patch({ areaGroups: grouped(areas) }),
    selectArea: (areaId) => {
      steps.push(`choose ${areaId}`);
      patch({ selectedAreaId: areaId });
    },
  });
  const view = renderHook(() => useHueSetup({ hue: world.hue, nameless: "Lights", onLit }));
  const begin = async (mayTake: boolean) => {
    act(() => view.result.current.begin(mayTake, true));
    // What is taken by itself is lit, and the list gone, before a look at it.
    await waitFor(() => expect(view.result.current.isRead || onLit.mock.calls.length > 0).toBe(true));
    await act(async () => {});
  };
  const take = async (key: string) => {
    const choice = view.result.current.choices.find((each) => each.key === key)!;
    await act(async () => view.result.current.take(choice));
    view.rerender();
  };
  return { ...view, onLit, world, begin, take };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  steps.length = 0;
  lit.length = 0;
  bridge = {
    areas: [],
    rooms: [LIVING, BEDROOM],
    lights: [lamp("play", "Living"), lamp("floor", "Living", { placeFrom: "spread" }), lamp("bed", "Bedroom", { placeFrom: "spread", spot: "frontLeft" })],
  };
  api.readHueArea.mockImplementation(async (_bridge, areaId): Promise<HueAreaReadResult> => {
    const area = areaId === null ? null : stateOf(areaId, "now");
    const lights = area ? bridge.lights.map((light) => ({ ...light, inArea: true })) : bridge.lights;
    return { status: ok("HUE_AREA_READ"), area, lights, rooms: area ? [] : bridge.rooms, suggestedName: null, areaIds: bridge.areas.map(({ id }) => id) };
  });
  api.createHueArea.mockImplementation(async (_bridge, draft) => {
    steps.push(`create ${draft.name}`);
    bridge.areas = [...bridge.areas, summary(`made-${draft.name}`, { name: draft.name })];
    return changed("HUE_AREA_CREATED", { area: stateOf(`made-${draft.name}`), areas: bridge.areas });
  });
  api.allowHueAreaChange.mockImplementation(async (areaId) => {
    steps.push(`allow ${areaId}`);
    return ok("HUE_AREA_ALLOWED");
  });
  list.mockImplementation(async () => ({ status: ok("HUE_AREA_LIST_OK"), areas: bridge.areas }));
  api.deleteHueArea.mockImplementation(async (_bridge, areaId, revision) => {
    steps.push(`delete ${areaId} ${revision}`);
    bridge.areas = bridge.areas.filter(({ id }) => id !== areaId);
    return changed("HUE_AREA_DELETED", { areas: bridge.areas });
  });
});

describe("what is lit without asking", () => {
  it("is the only area, when it is one for a screen", async () => {
    bridge.areas = [summary("tv")];
    const { begin, onLit } = mount();
    await begin(true);
    expect(steps).toEqual(["choose tv"]);
    expect(lit).toEqual(["hue"]);
    expect(onLit).toHaveBeenCalledTimes(1);
  });

  it("is the only room of a bridge without areas", async () => {
    bridge.rooms = [LIVING, room("Bath", [])];
    const { begin, onLit } = mount();
    await begin(true);
    expect(steps).toEqual(["create Living", "choose made-Living"]);
    expect(onLit).toHaveBeenCalledTimes(1);
  });

  // The lamps of another room came on, for want of a question.
  it.each<[string, () => void, boolean]>([
    ["one area for music", () => (bridge.areas = [summary("music", { kind: "music" })]), true],
    ["two areas", () => (bridge.areas = [summary("tv"), summary("desk")]), true],
    ["two areas, one of them held", () => (bridge.areas = [summary("tv"), summary("desk", { activeStreamer: true })]), true],
    ["an area another app holds", () => (bridge.areas = [summary("tv", { activeStreamer: true })]), true],
    ["two rooms", () => {}, true],
    ["a list the user opened to change it", () => (bridge.areas = [summary("tv")]), false],
  ])("is nothing with %s", async (_what, set, mayTake) => {
    set();
    const { begin, onLit } = mount();
    await begin(mayTake);
    expect(steps).toEqual([]);
    expect(onLit).not.toHaveBeenCalled();
  });
});

describe("the list", () => {
  it("has the areas for a screen first, then the others, then the rooms", async () => {
    bridge.areas = [summary("music", { kind: "music" }), summary("tv"), summary("held", { activeStreamer: true }), summary("empty", { lightCount: 0 })];
    bridge.rooms = [LIVING, room("Bath", [])];
    const { begin, result, take } = mount();
    await begin(true);
    expect(result.current.choices.map(({ key, blocked }) => [key, blocked])).toEqual([
      ["area:tv", null],
      ["area:held", "held"],
      ["area:empty", "noLights"],
      ["area:music", null],
      ["room:Living", null],
      ["room:Bath", "noLights"],
    ]);
    await take("area:held");
    await take("room:Bath");
    expect(steps).toEqual([]);
  });

  it("makes an area of the room's lights where they most likely stand, and asks about a guess afterwards", async () => {
    const { begin, result, take } = mount();
    await begin(true);
    await take("room:Living");
    expect(api.createHueArea).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      { name: "Living", lights: ["play", "floor"].map((serviceId) => ({ serviceId, points: [{ x: 0, y: 0.9, z: 0 }] })) },
      [],
    );
    expect(result.current.guessed.map(({ serviceId }) => serviceId)).toEqual(["floor"]);
  });

  it("stays, and says why, when the bridge does not take the area", async () => {
    api.createHueArea.mockResolvedValue(changed("HUE_AREA_BRIDGE_FULL"));
    const { begin, result, take, onLit } = mount();
    await begin(true);
    await take("room:Living");
    expect(result.current.editor.message?.text).toBe("hue:areaEdit.says.full");
    expect(result.current.choices).toHaveLength(2);
    expect(onLit).not.toHaveBeenCalled();
    expect(lit).toEqual([]);
  });
});

describe("put right afterwards", () => {
  async function living() {
    const view = mount();
    await view.begin(true);
    await view.take("room:Living");
    steps.length = 0;
    await view.begin(false);
    return view;
  }

  // Each wrong room left an area of its own on the bridge and in the Hue app.
  it("takes the area it made away before it makes another", async () => {
    const { take, result } = await living();
    expect(result.current.choices.map(({ key, isCurrent }) => [key, isCurrent])).toEqual([["room:Living", true], ["room:Bedroom", false]]);
    await take("room:Bedroom");
    // By the revision it was made with, so what somebody changed since is seen.
    expect(steps).toEqual(["delete made-Living r1", "create Bedroom", "choose made-Bedroom"]);
    expect(result.current.guessed.map(({ serviceId }) => serviceId)).toEqual(["bed"]);
  });

  it("goes back to what is lit for the same room, and changes nothing", async () => {
    const { take, onLit } = await living();
    onLit.mockClear();
    await take("room:Living");
    expect(onLit).toHaveBeenCalledTimes(1);
    expect(steps).toEqual([]);
  });

  it("keeps what is lit when the area it made cannot be taken away", async () => {
    const { take, result, onLit } = await living();
    onLit.mockClear();
    api.deleteHueArea.mockResolvedValue(changed("HUE_AREA_STILL_LIT"));
    await take("room:Bedroom");
    expect(steps).toEqual([]);
    expect(result.current.editor.message).not.toBeNull();
    expect(onLit).not.toHaveBeenCalled();
  });

  // Not made here, so it is not this page's to delete.
  it("leaves an area that was there before", async () => {
    bridge.areas = [summary("tv"), summary("desk")];
    const { begin, take } = mount();
    await begin(true);
    await take("area:tv");
    await begin(false);
    await take("area:desk");
    expect(steps).toEqual(["choose tv", "choose desk"]);
  });

  it("keeps the area that somebody has worked on since, and makes the other beside it", async () => {
    const { take } = await living();
    api.deleteHueArea.mockResolvedValue(changed("HUE_AREA_CHANGED_ELSEWHERE"));
    await take("room:Bedroom");
    expect(steps).toEqual(["create Bedroom", "choose made-Bedroom"]);
  });

  // It was put away on the Hue page meanwhile, and went with the next press here.
  it("does not count an area as made here once another one is chosen", async () => {
    const { take, world, rerender, begin } = await living();
    bridge.areas = [...bridge.areas, summary("tv")];
    world.hue = { ...world.hue, selectedAreaId: "tv", areaGroups: grouped(bridge.areas) };
    rerender();
    await begin(false);
    await take("room:Bedroom");
    expect(api.deleteHueArea).not.toHaveBeenCalled();
    expect(steps).toEqual(["create Bedroom", "choose made-Bedroom"]);
  });

  it("looks the list up when nobody saw how the delete ended", async () => {
    const { take, result, world } = await living();
    api.deleteHueArea.mockResolvedValueOnce(changed("HUE_AREA_OUTCOME_UNKNOWN"));
    await take("room:Bedroom");
    expect(steps, "it stands").toEqual([]);
    expect(result.current.editor.message?.text).toBe("hue:areaEdit.says.notReached");
    api.deleteHueArea.mockImplementationOnce(async () => {
      bridge.areas = [];
      return changed("HUE_AREA_OUTCOME_UNKNOWN");
    });
    await take("room:Bedroom");
    expect(steps, "it is gone").toEqual(["create Bedroom", "choose made-Bedroom"]);
    expect(world.hue.selectedAreaId).toBe("made-Bedroom");
  });

  it("shows a lamp where the user says once it stands there, and takes two quick answers in turn", async () => {
    const { result } = await living();
    const [floor] = result.current.guessed;
    let land!: () => void;
    api.saveHueArea.mockReturnValueOnce(new Promise((resolve) => (land = () => resolve(changed("HUE_AREA_SAVED", { area: stateOf("made-Living", "r2") })))));
    await act(async () => {
      result.current.place(floor!, "backMiddle");
      result.current.place(floor!, "middleLeft");
    });
    expect(api.saveHueArea).toHaveBeenCalledExactlyOnceWith(expect.anything(), "made-Living", "now", { moved: [{ serviceId: "floor", spot: "backMiddle" }] });
    expect(result.current.spots).toEqual({});
    api.saveHueArea.mockResolvedValueOnce(changed("HUE_AREA_NOT_REACHED"));
    await act(async () => land());
    expect(api.saveHueArea).toHaveBeenCalledTimes(2);
    expect(result.current.spots, "the second was not taken").toEqual({ floor: "backMiddle" });
    expect(result.current.editor.message).not.toBeNull();
  });
});

describe("an area nobody saw being made", () => {
  const unseen = (lights: string[]) => {
    api.createHueArea.mockImplementation(async (_bridge, draft) => {
      steps.push(`create ${draft.name}`);
      bridge.areas = [summary("found", { name: draft.name })];
      bridge.lights = bridge.lights.map((light) => ({ ...light, inArea: lights.includes(light.serviceId) }));
      return changed("HUE_AREA_OUTCOME_UNKNOWN");
    });
    api.readHueArea.mockImplementation(async (_bridge, areaId) => ({
      status: ok("HUE_AREA_READ"),
      area: areaId === null ? null : { ...stateOf(areaId, "r7"), mayChange: false },
      lights: bridge.lights,
      rooms: areaId === null ? bridge.rooms : [],
      suggestedName: null,
      areaIds: [],
    }));
  };

  it("is the one with its name and its lights", async () => {
    unseen(["play", "floor"]);
    const { begin, take, onLit } = mount();
    await begin(true);
    await take("room:Living");
    expect(steps).toEqual(["create Living", "allow found", "choose found"]);
    expect(onLit).toHaveBeenCalledTimes(1);
  });

  // Somebody's own area of that name was chosen, and the next press on another room deleted it.
  it("is not one with other lights", async () => {
    unseen(["bed"]);
    const { begin, take, onLit, result } = mount();
    await begin(true);
    await take("room:Living");
    expect(steps).toEqual(["create Living"]);
    expect(onLit).not.toHaveBeenCalled();
    expect(result.current.editor.message?.text).toBe("hue:areaEdit.says.listChanged");
  });
});

describe("leaving", () => {
  // The bridge answered after "back", and the lamps of a room nobody had pressed came on.
  it("takes nothing once the page is left while the bridge is read", async () => {
    let answer!: () => void;
    bridge.areas = [summary("tv")];
    const said = await api.readHueArea({ bridgeIp: "", username: "" }, null);
    api.readHueArea.mockReturnValueOnce(new Promise((resolve) => (answer = () => resolve(said))));
    const { result, onLit } = mount();
    act(() => result.current.begin(true, true));
    expect(result.current.isReading).toBe(true);
    act(() => result.current.leave());
    await act(async () => answer());
    expect(steps).toEqual([]);
    expect(onLit).not.toHaveBeenCalled();
    expect(result.current.editor.open).toBeNull();
    expect(result.current.isReading).toBe(false);
  });

  it("holds nothing open once an area is taken", async () => {
    bridge.areas = [summary("tv"), summary("desk")];
    const { begin, take, result } = mount();
    await begin(true);
    await take("area:desk");
    expect(result.current.editor.open).toBeNull();
  });
});
