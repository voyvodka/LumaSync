import { describe, expect, it } from "vitest";

import { classifyFurniture, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { tvMountHeight } from "@/features/room-view/model/roomSpace";
import { screenHold } from "@/features/room-view/model/screenHold";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, stripCentre, type TvAnchorPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { initialRoomMapState, roomMapReducer, type RoomMapState } from "../../state/roomMapReducer";
import { backlightOf } from "../backlight";
import { canFollow, followMonitor, takenOver } from "../followedScreen";
import { landCarried } from "../carryLanding";
import { furnitureEdited } from "../deskEdit";
import { moveGroup } from "../groupMove";
import { removeGroup } from "../groupRemove";
import { ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { drawnStripPath } from "../stripPath";
import { sizedContents } from "../sizedRoom";

const dims = { widthMeters: 6, depthMeters: 5, heightMeters: 2.5 };
const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1.6, y: 0, width: 2.2, height: 0.7 };
const first = (over: Partial<TvAnchorPlacement> = {}): TvAnchorPlacement => ({ x: 2, y: 0.115, width: 0.6, height: 0.05, screenKind: "monitor", ...over });
const second = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "m", type: "other", variant: "monitor", x: 2.62, y: 0.14, width: 0.5, height: 0.2, rotation: 200, ...over });
const strip = (stripId: string, middle: number, over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId, startX: middle - 0.25, startY: 0.1, endX: middle + 0.25, endY: 0.1, ledCount: 30, ...over });
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: first(), furniture: [desk, second()], ...over });

const ref = { kind: "furniture" as const, furnitureId: "m" };
const L = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 5], [0, 5]].map(([x, y]) => ({ x: x!, y: y! }));

/** The room as the app holds it once it is opened, and after a change: every write settles the strips. */
const opened = (config: RoomMapConfig): RoomMapState => roomMapReducer(initialRoomMapState(), { type: "hydrate", roomId: "r", config });
const changed = (state: RoomMapState, patch: Partial<RoomMapConfig> | null): RoomMapState => {
  if (!patch) throw new Error("nothing changed");
  return roomMapReducer(state, { type: "apply", patch });
};
const followed = (state: RoomMapState, id = "m") => changed(state, followMonitor(state.config, id));

/** Where the two stand and how they look, whichever of them is followed. */
const bodies = (config: RoomMapConfig) => {
  const hold = screenHold(config)!;
  const models = classifyFurniture(config);
  return [
    { x: hold.x, y: hold.y, mount: hold.mount, width: hold.width, height: hold.height, style: hold.style, name: config.tvAnchor!.label, locked: !!config.tvAnchor!.locked },
    ...config.furniture.flatMap((f) => {
      const model = models.get(f.id)!;
      return model.kind === "monitor"
        ? [{ x: f.x + f.width / 2, y: f.y + f.height / 2, mount: model.base + model.mount, width: f.width, height: model.tall, style: model.style, name: f.label, locked: !!f.locked }]
        : [];
    }),
  ].sort((a, b) => a.x - b.x);
};
const near = (of: ReturnType<typeof bodies>) => of.map((body) => ({ ...body, x: expect.closeTo(body.x, 2), y: expect.closeTo(body.y, 2), mount: expect.closeTo(body.mount, 2), height: expect.closeTo(body.height, 3) }));
/** What Rust reads of the screen (`ResolvedRoom` in `room_affinity.rs`). */
const sampled = ({ tvAnchor: tv, dimensions }: RoomMapConfig) => ({ x: tv!.x + tv!.width / 2, y: tv!.y, width: tv!.width, mount: tvMountHeight(tv, dimensions) });
const at = (config: RoomMapConfig, stripId: string) => stripCentre(config.usbStrips.find((s) => s.stripId === stripId)!);

describe("following the other monitor", () => {
  const cases: [string, Partial<RoomMapConfig>][] = [
    ["both on the desk at their stands' height", {}],
    ["one of them raised", { tvAnchor: first({ mountHeightMeters: 1.25 }) }],
    ["the other raised, in another shape and on another foot", { furniture: [desk, second({ topMeters: 0.7, screenAspect: "9:16", screenStyle: "disc", width: 0.34 })] }],
    ["the followed one hung on the wall by no desk, with no height of its own", { tvAnchor: first({ x: 4.6, y: 0 }) }],
    ["the other on a nightstand", { furniture: [desk, { id: "n", type: "storage", variant: "nightstand", x: 4.5, y: 0, width: 0.6, height: 0.4 }, second({ x: 4.55, y: 0.1 })] }],
    ["both named and one locked", { tvAnchor: first({ label: "Film", locked: true }), furniture: [desk, second({ label: "Chat" })] }],
  ];

  it.each(cases)("leaves both where they stand, each with its own look, name and lock: %s", (_name, over) => {
    const before = opened(room(over));
    const after = followed(before);
    expect(bodies(after.config)).toEqual(near(bodies(before.config)));
    expect(after.past).toHaveLength(1);
    // Each goes on facing where it did: the first had no angle, which is 180 for a piece.
    expect(after.config.tvAnchor!.rotation).toBe(200);
    expect(after.config.furniture.find((f) => f.id === "m")!.rotation).toBe(180);
  });

  it.each(cases)("is the first room again once the first is followed again, for the lights as well: %s", (_name, over) => {
    const before = opened(room(over)).config;
    const after = followed(followed(opened(before))).config;
    expect(bodies(after)).toEqual(near(bodies(before)));
    const [was, now] = [sampled(before), sampled(after)];
    expect(now).toEqual({ x: expect.closeTo(was.x, 2), y: expect.closeTo(was.y, 1), width: was.width, mount: expect.closeTo(was.mount, 1) });
  });

  // 0.20 m of foot at the piece's own corner moved the screen the lights go by 7 cm toward the wall.
  it("puts the screen the lights go by at the monitor's middle, thin as a panel", () => {
    const { tvAnchor } = followed(opened(room())).config;
    expect(tvAnchor).toMatchObject({ x: 2.62, y: expect.closeTo(0.215), width: 0.5, height: 0.05, screenKind: "monitor" });
    expect(tvAnchor).not.toHaveProperty("mountHeightMeters", expect.anything());
  });

  it("writes a height wherever the two do not both stand on a desk, and none over the ceiling", () => {
    const wall = followed(opened(room({ tvAnchor: first({ x: 4.6, y: 0 }) }))).config;
    // It hung at 40% of the room, and would have dropped to the floor.
    expect(classifyFurniture(wall).get("m")).toMatchObject({ base: 0, mount: expect.closeTo(1) });
    expect(wall.tvAnchor!.mountHeightMeters).toBeCloseTo(0.855 + (0.5 * 9) / 32);
    const low = room({ dimensions: { ...dims, heightMeters: 1.9 }, furniture: [{ ...desk, topMeters: 1.6 }, second({ topMeters: 0.8 })] });
    expect(followed(opened(low)).config.tvAnchor!.mountHeightMeters).toBeLessThanOrEqual(1.9);
  });

  // Its foot is 20 cm deep and its panel 5: held in by the foot, the next step threw it 7.5 cm off its wall.
  it.each([
    ["stepped along", (s: RoomMapState) => ROOM_OBJECT_KINDS.furniture.nudge!(s.config, ref, { x: 1, y: 0, coarse: false })],
    ["stepped in a group", (s: RoomMapState) => moveGroup(s.config, new Set(["furniture-m"]), null, 0.1, 0)],
    ["put down beside", (s: RoomMapState) => landCarried(s.config, "furniture-m", 5, 0.025, 0, { hueAreaId: null })],
    ["typed a place", (s: RoomMapState) => ROOM_OBJECT_KINDS.furniture.moveTo(s.config, ref, 4.5, s.config.furniture[1]!.y)],
    ["sized", (s: RoomMapState) => furnitureEdited(s.config, "m", { width: 0.7 })],
    ["in a wider room", (s: RoomMapState) => ({ ...sizedContents(s.config, { dimensions: { ...dims, widthMeters: 7 } }), dimensions: { ...dims, widthMeters: 7 } })],
    ["in an L-shaped room, sized", (s: RoomMapState) => furnitureEdited({ ...s.config, footprint: L }, "m", { width: 0.7 })],
  ] as const)("leaves one that hung on the wall on it: %s", (_name, edit) => {
    const once = followed(opened(room({ tvAnchor: first({ x: 4.6, y: 0, mountHeightMeters: 1.4 }) })));
    expect(once.config.furniture[1]).toMatchObject({ y: -0.075, height: 0.2 });
    const after = changed(once, edit(once) as Partial<RoomMapConfig>).config.furniture[1]!;
    expect(after.y + after.height / 2).toBeCloseTo(0.025, 1);
    expect(Math.abs(after.y + 0.075)).toBeLessThanOrEqual(0.0051);
    expect(after.height).toBe(0.2);
  });

  it("keeps a shape and a stand a later build gave either", () => {
    const later = { screenAspect: "1:1", screenStyle: "rail" } as unknown as Pick<TvAnchorPlacement, "screenAspect" | "screenStyle">;
    const once = followed(opened(room({ furniture: [desk, second(later)] })));
    expect(once.config.tvAnchor).toMatchObject(later);
    expect(followed(once).config.furniture.find((f) => f.id === "m")).toMatchObject(later);
  });

  it("is offered while a monitor is followed or nothing is, and not while a TV is", () => {
    expect(canFollow(room())).toBe(true);
    expect(canFollow(room({ tvAnchor: undefined }))).toBe(true);
    expect(canFollow(room({ tvAnchor: first({ screenKind: "tv" }) }))).toBe(false);
    expect(followMonitor(room({ tvAnchor: first({ screenKind: "tv" }) }), "m")).toBeNull();
  });

  // An older build deletes the screen and leaves the monitor, with the lights going by one on the front wall.
  it("makes the followed screen of a monitor in a room with none", () => {
    const { config } = followed(opened(room({ tvAnchor: undefined, furniture: [desk, second({ label: "Chat" })] })));
    expect(config.furniture.map((f) => f.id)).toEqual(["d"]);
    expect(config.tvAnchor).toMatchObject({ width: 0.5, height: 0.05, screenKind: "monitor", label: "Chat" });
    expect(screenHold(config)).toMatchObject({ x: expect.closeTo(2.87), desk: { id: "d" } });
  });
});

describe("the strips once the lights go by another monitor", () => {
  const without = (state: RoomMapState) => changed(state, removeGroup(state.config, ["tv"], { hueAreaId: null }));
  /** The same desk at the TV wall and in the middle of the room, where a strip on a port lies as a connect left it. */
  const deskAt = (y: number, over: Partial<UsbStripPlacement>, backlightStripId: string | null | undefined, ids: string): RoomMapConfig => {
    const strips = [strip("a", 2.3, over), strip("b", 2.87, over), strip("far", 5.2, over)];
    return room({
      tvAnchor: first({ y: y + 0.115, backlightStripId }),
      furniture: [{ ...desk, y }, second({ y: y + 0.14 })],
      usbStrips: strips.filter(({ stripId }) => ids.includes(stripId)).map((s) => ({ ...s, startY: y + 0.14, endY: y + 0.14 })),
    });
  };
  const places = ({ usbStrips }: RoomMapConfig) => usbStrips.map(({ stripId, startX, startY, endX, endY }) => [stripId, startX, startY, endX, endY]);
  const kinds: [string, Partial<UsbStripPlacement>][] = [
    ["drawn", {}],
    ["on a port", { portName: "COM3" }],
    ["on a port with a density", { portName: "COM3", ledsPerMeter: 60 }],
    ["on a port, placed by hand", { portName: "COM3", ledsPerMeter: null }],
    ["locked", { locked: true, portName: "COM3" }],
  ];
  const bindings: [string, string | null | undefined][] = [["named", "a"], ["guessed", undefined], ["none", null]];
  const every = kinds.flatMap(([kind, over]) => bindings.flatMap(([word, binding]) => [0, 1.9].map((y) => [kind, word, y, over, binding] as const)));

  // Following monitor 2 took the strip that hangs behind it to monitor 1, and brought monitor 1's here.
  it.each(every)("hang where they hang, %s, %s, on a desk %s m into the room: after one, after two and after the first is gone", (_kind, _word, y, over, binding) => {
    for (const ids of ["a", "b", "a b", "a b far"]) {
      // Alone and loose in the room it is a connect's, and the first monitor's from the moment the room is opened.
      if (ids === "b" && y > 0 && over.portName && over.ledsPerMeter === undefined && !over.locked) continue;
      const before = opened(deskAt(y, over, binding === "a" && !ids.includes("a") ? undefined : binding, ids));
      const light = (id: string) => (binding !== null && ids.includes(id) ? id : undefined);
      expect(backlightOf(before.config)?.strip.stripId, ids).toBe(light("a"));
      const once = followed(before);
      const gone = without(before);
      for (const { config } of [once, gone]) {
        expect(places(config), ids).toEqual(places(before.config));
        expect(config.tvAnchor!.backlightStripId, ids).toBe(binding === null ? null : undefined);
        expect(backlightOf(config)?.strip.stripId, ids).toBe(light("b"));
      }
      const twice = followed(once).config;
      expect(places(twice), ids).toEqual(places(before.config));
      expect(backlightOf(twice)?.strip.stripId, ids).toBe(light("a"));
    }
  });

  it.each(kinds)("go with the followed monitor from then on, and with no other: %s", (_kind, over) => {
    const once = followed(opened(deskAt(1.9, over, "a", "a b")));
    const tv = once.config.tvAnchor!;
    const carried = changed(once, { tvAnchor: { ...tv, x: tv.x + 0.1 } }).config;
    expect([at(carried, "a").x, at(carried, "b").x]).toEqual([expect.closeTo(2.3), expect.closeTo(2.97)]);
  });

  // A strip is drawn behind the screen it lights, which is drawn at the back of its desk wherever on it it is stored.
  it("leaves the light that is let go of where it was drawn", () => {
    const config = deskAt(1.9, {}, "a", "a");
    const before = opened({ ...config, tvAnchor: { ...config.tvAnchor!, y: 2.3 } });
    expect(at(before.config, "a").y).toBeCloseTo(2.325);
    const once = followed(before);
    expect(at(once.config, "a")).toEqual({ x: expect.closeTo(2.3), y: expect.closeTo(screenHold(before.config)!.y) });
    expect(backlightOf(followed(once).config)?.strip.stripId).toBe("a");
  });

  // As the screen's light it was drawn at the screen's height; with none of its own it fell to the skirting.
  it.each(["a", undefined])("leaves it as high as it was drawn, and finds it again there: %s", (backlightStripId) => {
    const heights = ({ config }: RoomMapState) => config.usbStrips.map((s) => (backlightOf(config)?.strip === s ? screenHold(config)!.mount : drawnStripPath(config, s)[0]!.z));
    const before = opened(room({ tvAnchor: first({ backlightStripId, mountHeightMeters: 1.3 }), furniture: [desk, second({ topMeters: 0.5 })], usbStrips: [strip("a", 2.3), strip("b", 2.87, { mountHeightMeters: 1.1 })] }));
    expect(heights(before)).toEqual([expect.closeTo(1.3), expect.closeTo(1.1)]);
    const once = followed(before);
    expect(backlightOf(once.config)?.strip.stripId).toBe("b");
    expect(heights(once)).toEqual([expect.closeTo(1.3), expect.closeTo(1.1, 1)]);
    const twice = followed(once);
    expect(backlightOf(twice.config)?.strip.stripId).toBe("a");
    expect(heights(twice)).toEqual([expect.closeTo(1.3), expect.closeTo(1.1, 1)]);
    expect(heights(without(before))).toEqual([expect.closeTo(1.3), expect.closeTo(1.1, 1)]);
  });

  it("takes none that hangs far over or under the monitor for its light", () => {
    const before = opened(room({ usbStrips: [strip("shelf", 2.87, { mountHeightMeters: 2 }), strip("edge", 2.87, { mountHeightMeters: 0.6 })] }));
    const once = followed(before);
    expect(backlightOf(once.config)).toBeNull();
    expect(once.config.usbStrips).toEqual(before.config.usbStrips);
  });

  it("reads one that runs behind both as the light of each", () => {
    const wall = { ...strip("wall", 2.6), startX: 1, endX: 4.2, ledsPerMeter: 60 };
    const before = opened(room({ usbStrips: [wall] }));
    const once = followed(before);
    expect(places(once.config)).toEqual(places(before.config));
    expect(backlightOf(once.config)?.strip.stripId).toBe("wall");
  });

  it("stay as they are where a room with no screen gets its monitor followed", () => {
    const before = opened({ ...deskAt(1.9, { portName: "COM3" }, undefined, "a b"), tvAnchor: undefined });
    const { config } = followed(before);
    expect(places(config)).toEqual(places(before.config));
    expect(backlightOf(config)?.strip.stripId).toBe("b");
  });
});

describe("the followed screen taken away", () => {
  const without = (state: RoomMapState, ids: string[]) => changed(state, removeGroup(state.config, ids, { hueAreaId: null }));

  it("has the nearest monitor left take over in the same step, and leaves the first one's strip where it hangs", () => {
    const furniture = [desk, second({ id: "far", x: 5 }), second({ locked: true, label: "Chat" })];
    const before = opened(room({ tvAnchor: first({ backlightStripId: "a" }), furniture, usbStrips: [strip("a", 2.3)] }));
    const after = without(before, ["tv"]);
    expect(after.config.furniture.map((f) => f.id)).toEqual(["d", "far"]);
    expect(after.config.tvAnchor).toMatchObject({ width: 0.5, label: "Chat", locked: true, backlightStripId: undefined });
    expect(at(after.config, "a").x).toBeCloseTo(2.3, 2);
    expect(backlightOf(after.config)).toBeNull();
    const undone = roomMapReducer(after, { type: "undo" });
    expect(undone.config.tvAnchor).toEqual(before.config.tvAnchor);
    expect(undone.config.furniture).toEqual(before.config.furniture);
  });

  it("goes with the other where both were picked, whichever was picked first, and leaves one that is locked to take over", () => {
    for (const ids of [["tv", "furniture-m"], ["furniture-m", "tv"]]) {
      expect(without(opened(room()), ids).config).toMatchObject({ furniture: [desk], tvAnchor: undefined });
      const locked = without(opened(room({ furniture: [desk, second({ locked: true })] })), ids).config;
      expect(locked.furniture).toEqual([desk]);
      expect(locked.tvAnchor).toMatchObject({ width: 0.5, locked: true });
    }
  });

  it("is gone as before where no monitor is left, and nothing takes over from a screen that stays", () => {
    expect(without(opened(room({ furniture: [desk] })), ["tv"]).config.tvAnchor).toBeUndefined();
    const patch = { furniture: [desk] };
    expect(takenOver(room(), patch)).toBe(patch);
  });

  // The strip round a 1.4 m TV was carried to a 27" monitor's back.
  it("leaves a TV's strip on its wall, bound to nothing, and drawn for itself", () => {
    const tv: TvAnchorPlacement = { x: 4, y: 0.05, width: 1.4, height: 0.08, mountHeightMeters: 1.3, screenKind: "tv" };
    for (const binding of ["w", undefined, null]) {
      for (const over of [{}, { portName: "COM4" }, { ledsPerMeter: 60 }]) {
        const wall = { ...strip("w", 4.7, over), startX: 4.1, endX: 5.3 };
        const before = opened(room({ tvAnchor: { ...tv, backlightStripId: binding }, usbStrips: [wall] }));
        expect(screenKindOf(before.config)).toBe("tv");
        const after = without(before, ["tv"]).config;
        expect(after.tvAnchor, `${binding}`).toMatchObject({ width: 0.5, screenKind: "monitor" });
        expect(after.tvAnchor!.backlightStripId, `${binding}`).toBe(binding === null ? null : undefined);
        expect(at(after, "w")).toEqual(at(before.config, "w"));
        expect(backlightOf(after)).toBeNull();
      }
    }
  });

  it("takes a strip that is behind the monitor taking over from a TV for its light", () => {
    const tv: TvAnchorPlacement = { x: 4, y: 0.05, width: 1.4, height: 0.08, mountHeightMeters: 1.3, screenKind: "tv" };
    const before = opened(room({ tvAnchor: tv, usbStrips: [{ ...strip("w", 4.7), startX: 4.1, endX: 5.3 }, strip("b", 2.87)] }));
    expect(backlightOf(without(before, ["tv"]).config)?.strip.stripId).toBe("b");
  });
});
