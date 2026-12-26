import { describe, expect, it } from "vitest";

import { classifyFurniture, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { tvMountHeight } from "@/features/room-view/model/roomSpace";
import { screenHold } from "@/features/room-view/model/screenHold";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, stripCentre, type TvAnchorPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { initialRoomMapState, roomMapReducer, type RoomMapState } from "../../state/roomMapReducer";
import { backlightOf } from "../backlight";
import { canFollow, followMonitor, takenOver } from "../followedScreen";
import { removeGroup } from "../groupRemove";

const dims = { widthMeters: 6, depthMeters: 5, heightMeters: 2.5 };
const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", x: 1.6, y: 0, width: 2.2, height: 0.7 };
const first = (over: Partial<TvAnchorPlacement> = {}): TvAnchorPlacement => ({ x: 2, y: 0.115, width: 0.6, height: 0.05, screenKind: "monitor", ...over });
const second = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "m", type: "other", variant: "monitor", x: 2.62, y: 0.14, width: 0.5, height: 0.2, rotation: 200, ...over });
const strip = (stripId: string, middle: number, over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId, startX: middle - 0.25, startY: 0.1, endX: middle + 0.25, endY: 0.1, ledCount: 30, ...over });
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: dims, tvAnchor: first(), furniture: [desk, second()], ...over });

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
    // It faces the room, having no angle, and the other one takes that.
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

describe("the strips as the lights follow the other monitor", () => {
  it("leaves the light of the followed screen with it, named or guessed", () => {
    for (const backlightStripId of ["a", undefined]) {
      const before = opened(room({ tvAnchor: first({ backlightStripId }), usbStrips: [strip("a", 2.3)] }));
      expect(backlightOf(before.config)?.strip.stripId).toBe("a");
      const after = followed(before).config;
      expect(backlightOf(after)).toMatchObject({ strip: { stripId: "a" }, named: backlightStripId !== undefined });
      expect(at(after, "a").x).toBeCloseTo(2.87, 2);
      expect(at(followed(followed(before)).config, "a").x).toBeCloseTo(2.3, 2);
    }
  });

  it("lights neither where the user said none", () => {
    const before = opened(room({ tvAnchor: first({ backlightStripId: null }), usbStrips: [strip("a", 2.3)] }));
    const after = followed(before).config;
    expect(after.tvAnchor!.backlightStripId).toBeNull();
    expect(backlightOf(after)).toBeNull();
    expect(at(after, "a").x).toBeCloseTo(2.3);
  });

  // The way back took it for the followed screen's light and carried it to the first monitor.
  it("gives a strip behind the second monitor back to it after there and back", () => {
    for (const over of [{}, { ledsPerMeter: 60 }, { mountHeightMeters: 0.9 }, { portName: "COM3", ledsPerMeter: null }]) {
      const before = opened(room({ usbStrips: [strip("b", 2.87, over)] }));
      const back = followed(followed(before));
      expect(at(back.config, "b").x).toBeCloseTo(2.87, 2);
      expect(backlightOf(back.config)).toBeNull();
    }
  });

  // Both lay behind one monitor, and neither was its light.
  it("leaves each monitor a strip of its own where each had one", () => {
    const before = opened(room({ usbStrips: [strip("a", 2.3), strip("b", 2.87)] }));
    const once = followed(before).config;
    expect([at(once, "a").x, at(once, "b").x]).toEqual([expect.closeTo(2.87, 2), expect.closeTo(2.3, 2)]);
    expect(backlightOf(once)?.strip.stripId).toBe("a");
    const back = followed(followed(before)).config;
    expect([at(back, "a").x, at(back, "b").x]).toEqual([expect.closeTo(2.3, 2), expect.closeTo(2.87, 2)]);
  });

  it("moves no strip that runs behind both, nor one far over the monitor", () => {
    const usbStrips = [strip("a", 2.3), { ...strip("wall", 2.6), startX: 1, endX: 4.2, ledsPerMeter: 60 }, strip("shelf", 2.87, { mountHeightMeters: 2 })];
    const after = followed(opened(room({ tvAnchor: first({ backlightStripId: "a" }), usbStrips }))).config;
    expect([at(after, "wall").x, at(after, "shelf").x]).toEqual([expect.closeTo(2.6), expect.closeTo(2.87)]);
  });
});

describe("the followed screen taken away", () => {
  const without = (state: RoomMapState, ids: string[]) => changed(state, removeGroup(state.config, ids, { hueAreaId: null }));

  it("has the nearest monitor left take over in the same step, with its light", () => {
    const furniture = [desk, second({ id: "far", x: 5 }), second({ locked: true, label: "Chat" })];
    const before = opened(room({ tvAnchor: first({ backlightStripId: "a" }), furniture, usbStrips: [strip("a", 2.3)] }));
    const after = without(before, ["tv"]);
    expect(after.config.furniture.map((f) => f.id)).toEqual(["d", "far"]);
    expect(after.config.tvAnchor).toMatchObject({ width: 0.5, label: "Chat", locked: true, backlightStripId: "a" });
    expect(at(after.config, "a").x).toBeCloseTo(2.87, 2);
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

  it("leaves a monitor its own strip where it had one, the other's going where that monitor stood", () => {
    const before = opened(room({ usbStrips: [strip("a", 2.3), strip("b", 2.87)] }));
    const { config } = without(before, ["tv"]);
    expect(backlightOf(config)?.strip.stripId).toBe("a");
    expect(at(config, "b").x).toBeCloseTo(2.3, 2);
    const alone = without(opened(room({ usbStrips: [strip("b", 2.87)] })), ["tv"]).config;
    expect(backlightOf(alone)?.strip.stripId).toBe("b");
    expect(at(alone, "b").x).toBeCloseTo(2.87, 2);
  });
});
