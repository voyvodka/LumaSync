import { describe, expect, it } from "vitest";

import type { HueAreaLight, HueAreaReadResult, HueAreaState } from "@/shared/contracts/hueAreas";

import { changeOf, channelsAtSpots, draftAgainst, isGuess, lightGroups, lightsComeOrGo, missingIn, newAreaOf, openDraft, placeOf, type AreaDraft } from "../hueAreaDraft";

const light = (serviceId: string, patch: Partial<HueAreaLight> = {}): HueAreaLight => ({
  serviceId,
  lightId: `light-${serviceId}`,
  name: serviceId,
  archetype: null,
  roomId: "living",
  roomName: "Living room",
  inArea: false,
  canJoin: true,
  points: [{ x: 0, y: 0.9, z: 0 }],
  spot: "frontMiddle",
  placeFrom: "spread",
  suggested: false,
  ...patch,
});
const area = (name = "TV"): HueAreaState => ({ id: "area-1", name, kind: "screen", revision: "r1", streamer: "none", mayChange: true, channels: [] });
const read = (lights: HueAreaLight[], patch: Partial<HueAreaReadResult> = {}): HueAreaReadResult => ({
  status: { code: "HUE_AREA_READ", message: "", details: null },
  area: null,
  lights,
  rooms: [], suggestedName: null,
  areaIds: [],
  ...patch,
});
const with_ = (draft: AreaDraft, patch: Partial<AreaDraft>): AreaDraft => ({ ...draft, ...patch });

const PLAY = light("play", { inArea: true, placeFrom: "bridge", spot: "frontLeft" });
const LAMP = light("lamp", { inArea: true, placeFrom: "room" });
const CEILING = light("ceiling");
const BED = light("bed", { roomId: "bed", roomName: "Bedroom" });
const edited = read([PLAY, LAMP, CEILING, BED], { area: area() });

describe("a new area", () => {
  const offer = read([light("play", { suggested: true }), light("lamp", { suggested: true }), BED], { rooms: [], suggestedName: "Living room" });

  it("opens with the suggested name and lights", () => {
    const draft = openDraft(offer, "Lights");
    expect(draft.name).toBe("Living room");
    expect([...draft.ticked]).toEqual(["play", "lamp"]);
  });

  it("has a name of the page's own where the ticked lights are in no Hue room", () => {
    expect(openDraft(read([light("play")]), "Lights").name).toBe("Lights");
  });

  it("sends the lights as offered, with a spot only where one was picked", () => {
    const draft = with_(openDraft(offer, ""), { name: " TV ", spots: new Map([["lamp", "backRight"]]) });
    expect(newAreaOf(offer, draft)).toEqual({
      name: "TV",
      lights: [
        { serviceId: "play", points: PLAY.points },
        { serviceId: "lamp", points: LAMP.points, spot: "backRight" },
      ],
    });
  });

  it("needs a name and a light", () => {
    const draft = openDraft(offer, "");
    expect(missingIn(draft)).toBeNull();
    expect(missingIn(with_(draft, { name: "  " }))).toBe("name");
    expect(missingIn(with_(draft, { ticked: new Set() }))).toBe("lights");
  });
});

describe("an edited area", () => {
  it("has nothing to send as it was opened", () => {
    expect(changeOf(edited, openDraft(edited, ""))).toBeNull();
  });

  it("sends only what differs, and no place of a light that goes", () => {
    const draft = with_(openDraft(edited, ""), {
      name: "Salon",
      ticked: new Set(["play", "ceiling"]),
      spots: new Map([["play", "middle"], ["lamp", "middle"], ["ceiling", "backLeft"]]),
    });
    const change = changeOf(edited, draft);
    expect(change).toEqual({
      name: "Salon",
      moved: [{ serviceId: "play", spot: "middle" }],
      added: [{ serviceId: "ceiling", points: CEILING.points, spot: "backLeft" }],
      removed: ["lamp"],
    });
    expect(lightsComeOrGo(change)).toBe(true);
    expect(lightsComeOrGo({ name: "Salon" })).toBe(false);
  });

  it("moves a light to the spot it is only nearest to, once that is picked", () => {
    const draft = with_(openDraft(edited, ""), { spots: new Map([["play", "frontLeft"]]) });
    expect(changeOf(edited, draft)).toEqual({ moved: [{ serviceId: "play", spot: "frontLeft" }] });
  });

  it("says a light stands as in the room until a spot is picked", () => {
    const draft = openDraft(edited, "");
    expect([PLAY, LAMP, CEILING].map((one) => placeOf(one, draft))).toEqual(["frontLeft", "asInRoom", "frontMiddle"]);
    expect([PLAY, LAMP, CEILING].map((one) => isGuess(one, draft))).toEqual([false, false, true]);
    const picked = with_(draft, { spots: new Map([["lamp", "middle"], ["ceiling", "middle"]]) });
    expect([LAMP, CEILING].map((one) => placeOf(one, picked))).toEqual(["middle", "middle"]);
    expect(isGuess(CEILING, picked)).toBe(false);
  });

  it("has nothing left to send once a newer read shows all of it", () => {
    const draft = with_(openDraft(edited, ""), { name: "Salon", spots: new Map([["play", "middle"]]) });
    const landed = read([{ ...PLAY, spot: "middle", points: [{ x: 0, y: 0, z: 0 }] }, LAMP, CEILING, BED], { area: area("Salon") });
    expect(changeOf(landed, draftAgainst(landed, draft))).toBeNull();
    const halfway = read([PLAY, LAMP, CEILING, BED], { area: area("Salon") });
    expect(changeOf(halfway, draftAgainst(halfway, draft))).toEqual({ moved: [{ serviceId: "play", spot: "middle" }] });
  });
});

describe("a move whose end nobody saw", () => {
  const wants = (points: HueAreaLight["points"], spot: "frontLeft" | "backLeft") => {
    const now = read([light("play", { inArea: true, placeFrom: "bridge", spot, points })], { area: area() });
    return changeOf(now, draftAgainst(now, with_(openDraft(now, ""), { spots: new Map([["play", spot]]) })));
  };

  it("is not done where the light is only near the spot", () => {
    expect(wants([{ x: -0.6, y: 0.7, z: 0 }], "frontLeft")).toEqual({ moved: [{ serviceId: "play", spot: "frontLeft" }] });
    expect(wants([{ x: -0.801, y: 0.9, z: 0 }], "frontLeft")).toBeNull();
  });

  it("is done where a long light stands as near as the wall lets it", () => {
    expect(wants([{ x: -1, y: -0.8, z: 0 }, { x: -0.2, y: -0.8, z: 0 }], "backLeft")).toBeNull();
  });
});

describe("the lights shown at once", () => {
  it("are those of the area's rooms, the others fold", () => {
    const { near, far } = lightGroups(edited);
    expect(near).toEqual([PLAY, LAMP, CEILING]);
    expect(far).toEqual([BED]);
  });

  it("do not take in every light without a room for one of them", () => {
    const loose = light("loose", { roomId: null, inArea: true });
    const other = light("other", { roomId: null });
    expect(lightGroups(read([loose, other], { area: area() }))).toEqual({ near: [loose], far: [other] });
  });

  it("are all of them when none is ticked", () => {
    expect(lightGroups(read([CEILING, BED]))).toEqual({ near: [CEILING, BED], far: [] });
  });
});

describe("a spot the bridge did not take", () => {
  it("moves every channel of the light together, and stops it at the wall", () => {
    const strip = light("strip", { points: [{ x: -0.4, y: 0.9, z: 0 }, { x: 0.4, y: 0.9, z: 0 }] });
    const channel = (channelId: number, lightKey: string, positionX: number) => ({ channelId, lightKey, positionX, positionY: 0.9, positionZ: 0 });
    const moved = channelsAtSpots(
      [channel(0, "strip:0", -0.4), channel(1, "strip:1", 0), channel(2, "play:0", 0.5)],
      [strip, PLAY],
      new Map([["strip", "backLeft"]]),
    );
    // Its middle cannot reach -0.8 without an end outside the room.
    expect(moved.map(({ positionX, positionY }) => [positionX, positionY])).toEqual([[-1, -0.8], [-0.6, -0.8], [0.5, 0.9]]);
  });
});
