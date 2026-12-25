/**
 * The mock's areas against the contract the Rust half answers in: the page is built on these.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { HUE_COMMANDS, type HueAreaChannelListResponse, type HueEntertainmentAreaListResponse } from "../../src/shared/contracts/hue";
import {
  HUE_AREA_COMMANDS,
  HUE_AREA_SPOT,
  type HueAreaChange,
  type HueAreaChangeResult,
  type HueAreaPlacedLight,
  type HueAreaReadResult,
} from "../../src/shared/contracts/hueAreas";
import { DEFAULT_ROOM_MAP } from "../../src/shared/contracts/roomMap";
import type { ShellState } from "../../src/shared/contracts/shell";
import { handlerFor } from "../handlers";
import { movedTo } from "../hueAreas";
import { SCENARIOS, type ScenarioId } from "../scenarios";
import { getWorld, mutate, setWorld } from "../state";

const BRIDGE = { bridgeIp: "192.168.1.180", username: "" };
const call = <T>(command: string, args: Record<string, unknown> = {}) => handlerFor(command)?.({ ...BRIDGE, ...args }) as T;
const open = (id: ScenarioId) => setWorld(SCENARIOS[id].build());
const read = (areaId: string | null) => call<HueAreaReadResult>(HUE_AREA_COMMANDS.READ, { areaId });
const revision = (areaId: string) => read(areaId).area?.revision ?? "";
const save = (areaId: string, change: HueAreaChange, seen = revision(areaId)) =>
  call<HueAreaChangeResult<string>>(HUE_AREA_COMMANDS.SAVE, { areaId, revision: seen, change });
const remove = (areaId: string) => call<HueAreaChangeResult<string>>(HUE_AREA_COMMANDS.DELETE, { areaId, revision: revision(areaId) });
const undo = (after: HueAreaChangeResult<string>) => call<HueAreaChangeResult<string>>(HUE_AREA_COMMANDS.UNDO, { undoId: after.undo?.id });
const kept = (): Partial<ShellState> => getWorld().shellState;

/** The first setup: what is ticked, sent as it was offered. */
function createSuggested(): HueAreaChangeResult<string> {
  const offer = read(null);
  const lights: HueAreaPlacedLight[] = offer.lights.filter(({ suggested }) => suggested).map(({ serviceId, points }) => ({ serviceId, points }));
  const draft = { name: offer.suggestedName ?? "", lights };
  return call(HUE_AREA_COMMANDS.CREATE, { draft, seenAreaIds: offer.areaIds });
}

describe("a bridge with no area", () => {
  beforeEach(() => open("hue-no-area"));

  it("offers the lights of one Hue room, named after it", () => {
    const offer = read(null);
    expect(offer.status.code).toBe("HUE_AREA_READ");
    expect(offer.suggestedName).toBe("Oturma odası");
    expect(offer.lights.filter(({ suggested }) => suggested)).toHaveLength(4);
    expect(offer.lights).toHaveLength(10);
    expect(offer.lights.find(({ name }) => name === "Ayaklı lamba")?.placeFrom).toBe("spread");
  });

  it("makes the area, lists it with its lights, and takes it back", () => {
    const made = createSuggested();
    expect(made.status.code).toBe("HUE_AREA_CREATED");
    const id = made.area?.id ?? "";
    expect(kept().hueChangeableAreas).toEqual([id]);
    const list = call<HueEntertainmentAreaListResponse>(HUE_COMMANDS.LIST_ENTERTAINMENT_AREAS);
    // The TV strip is one light on three channels.
    expect(list.areas).toMatchObject([{ id, lightCount: 4, channelCount: 6 }]);
    const { channels } = call<HueAreaChannelListResponse>(HUE_COMMANDS.GET_AREA_CHANNELS, { areaId: id });
    expect(channels.map(({ lightKey }) => lightKey)).toContain("entertainment-tv-strip:2");

    const undone = undo(made);
    expect(undone.status.code).toBe("HUE_AREA_UNDONE");
    expect(getWorld().hue.areas).toEqual([]);
    expect(undo(made).status.code).toBe("HUE_AREA_UNDO_EXPIRED");
  });

  it("makes none when one has appeared since", () => {
    const offer = read(null);
    createSuggested();
    const late = call<HueAreaChangeResult<string>>(HUE_AREA_COMMANDS.CREATE, {
      draft: { name: "TV", lights: [{ serviceId: "entertainment-hall", points: [{ x: 0, y: 0, z: 0 }] }] },
      seenAreaIds: offer.areaIds,
    });
    expect(late.status.code).toBe("HUE_AREA_LIST_CHANGED");
    expect(late.areas).toHaveLength(1);
  });
});

describe("one area, made here", () => {
  beforeEach(() => open("hue-one-area"));

  it("saves a name and a spot, and puts both back", () => {
    const saved = save("area-tv", { name: "TV", moved: [{ serviceId: "entertainment-tv-strip", spot: HUE_AREA_SPOT.BACK_MIDDLE }] });
    expect(saved.status.code).toBe("HUE_AREA_SAVED");
    expect(saved.area?.name).toBe("TV");
    expect(saved.area?.channels.filter(({ lightKey }) => lightKey?.includes("tv-strip")).map(({ positionX, positionY }) => [positionX, positionY])).toEqual([
      [-0.4, -0.8],
      [0, -0.8],
      [0.4, -0.8],
    ]);
    expect(undo(saved).area?.name).toBe("Oturma odası");
  });

  it("does not write over a change made elsewhere", () => {
    const seen = revision("area-tv");
    mutate((w) => {
      w.hue.areas[0].name = "Phone";
    });
    const stopped = save("area-tv", { name: "TV" }, seen);
    expect(stopped.status.code).toBe("HUE_AREA_CHANGED_ELSEWHERE");
    expect(stopped.area?.name).toBe("Phone");
  });

  it("moves what was kept for a deleted area to the one an undo makes", () => {
    mutate((w) => {
      w.shellState.hueBridgeSyncedPositions = { "area-tv": [{ channelId: 0, positionX: 0.1, positionY: 0.2 }] };
    });
    const deleted = remove("area-tv");
    expect(deleted.status.code).toBe("HUE_AREA_DELETED");
    expect(kept().lastHueAreaId).toBeUndefined();
    const undone = undo(deleted);
    const id = undone.area?.id ?? "";
    expect(undone.replacedAreaId).toBe("area-tv");
    expect(id).not.toBe("area-tv");
    expect(kept()).toMatchObject({ lastHueAreaId: id, hueChangeableAreas: [id] });
    expect(Object.keys(kept().hueBridgeSyncedPositions ?? {})).toEqual([id]);
  });
});

describe("an ending the panel asks for", () => {
  beforeEach(() => open("hue-one-area"));
  const force = (command: string, code: string | null) =>
    mutate((w) => {
      w.forcedCodes = code === null ? {} : { [command]: code };
    });

  it("leaves the area where a delete nobody saw the end of came to nothing, and chooses it again by the next change", () => {
    force(HUE_AREA_COMMANDS.DELETE, "HUE_AREA_OUTCOME_UNKNOWN");
    const lost = remove("area-tv");
    expect(lost).toMatchObject({ status: { code: "HUE_AREA_OUTCOME_UNKNOWN" }, areas: null, undo: { of: "delete" } });
    expect(kept().lastHueAreaId).toBeUndefined();
    expect(undo(lost)).toMatchObject({ status: { code: "HUE_AREA_UNDONE" }, area: { id: "area-tv" }, replacedAreaId: null, undo: null });
    expect(kept().lastHueAreaId).toBe("area-tv");

    remove("area-tv");
    force(HUE_AREA_COMMANDS.DELETE, "HUE_AREA_REFUSED");
    expect(remove("area-tv")).toMatchObject({ status: { code: "HUE_AREA_REFUSED" }, undo: null });
    expect(kept().lastHueAreaId).toBe("area-tv");
  });

  it("writes nothing where the bridge refuses, and names what is not saved", () => {
    const before = revision("area-tv");
    force(HUE_AREA_COMMANDS.SAVE, "HUE_AREA_REFUSED");
    const refused = save("area-tv", { name: "TV", moved: [{ serviceId: "entertainment-floor", spot: HUE_AREA_SPOT.MIDDLE }] });
    expect(refused).toMatchObject({ status: { code: "HUE_AREA_REFUSED" }, notSaved: ["name", "places"], undo: null });
    expect(revision("area-tv")).toBe(before);
  });
});

it("says of a light the user has moved in the room that it stands as the room has it", () => {
  open("hue-one-area");
  const at = (x: number) =>
    mutate((w) => {
      const place = { channelIndex: 0, channelId: 0, lightKey: "entertainment-floor:0", entertainmentAreaId: "area-tv", x, y: 0.9, z: 0 };
      w.shellState.roomMap = { ...DEFAULT_ROOM_MAP, hueChannels: [place] };
    });
  const from = () => read("area-tv").lights.find(({ serviceId }) => serviceId === "entertainment-floor")?.placeFrom;
  at(0);
  expect(from()).toBe("bridge");
  at(0.5);
  expect(from()).toBe("room");
});

describe("several areas", () => {
  beforeEach(() => open("hue-areas"));

  it("asks once about another app's area", () => {
    expect(read("area-music").area).toMatchObject({ mayChange: false, kind: "music" });
    expect(save("area-music", { name: "TV" }).status.code).toBe("HUE_AREA_ASK_FIRST");
    call(HUE_AREA_COMMANDS.ALLOW, { areaId: "area-music" });
    expect(save("area-music", { name: "TV" }).status.code).toBe("HUE_AREA_SAVED");
  });

  it("leaves one alone that another app streams to", () => {
    expect(read("area-held").area?.streamer).toBe("otherApp");
    expect(save("area-held", { name: "TV" }).status.code).toBe("HUE_AREA_IN_USE");
    expect(remove("area-held").status.code).toBe("HUE_AREA_IN_USE");
  });

  it("changes the lights of a lit area and leaves it lit, and ends Hue before it goes", () => {
    expect(read("area-tv").area?.streamer).toBe("ours");
    const saved = save("area-tv", { name: "TV", removed: ["entertainment-play-left"] });
    expect(saved.status.code).toBe("HUE_AREA_SAVED");
    expect(saved.area?.streamer).toBe("ours");
    expect(undo(saved).status.code).toBe("HUE_AREA_UNDONE");
    expect(remove("area-tv").status.code).toBe("HUE_AREA_DELETED");
    expect(getWorld().hue.streaming).toBe(false);
  });

  it("answers for a bridge that is away or refuses the key", () => {
    mutate((w) => {
      w.hue.reachable = false;
    });
    expect(read("area-tv").status.code).toBe("HUE_AREA_NOT_REACHED");
    mutate((w) => {
      Object.assign(w.hue, { reachable: true, credentialValid: false });
    });
    expect(remove("area-tv").status.code).toBe("AUTH_INVALID_RE_PAIR_REQUIRED");
  });
});

it("stops a long light at the wall, as long as it was", () => {
  const strip = [
    { x: -0.4, y: 0.9, z: -0.2 },
    { x: 0.4, y: 0.9, z: -0.2 },
  ];
  expect(movedTo(strip, HUE_AREA_SPOT.FRONT_LEFT).map(({ x }) => x)).toEqual([-1, -0.2]);
});
