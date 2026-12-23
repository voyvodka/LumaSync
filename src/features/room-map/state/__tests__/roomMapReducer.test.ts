import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, stripCentre } from "@/shared/contracts/roomMap";
import { backlightOf, tvEdited } from "../../model/backlight";
import { landCarried, landCarriedWith } from "../../model/carryLanding";
import { moveGroup } from "../../model/groupMove";
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID, usbStripObjectId } from "../../model/objectId";
import { ROOM_OBJECT_KINDS } from "../../model/roomObjectKinds";
import { resizeRoom, resizeRoomFromSide, shiftedContents } from "../../model/roomResize";
import {
  GESTURE_COALESCE_MS,
  MAX_HISTORY,
  initialRoomMapState,
  roomMapReducer,
  type RoomMapAction,
  type RoomMapState,
} from "../roomMapReducer";

const SOFA = { id: "sofa", type: "sofa" as const, x: 1, y: 1, width: 2, height: 1 };

function loaded(config: Partial<RoomMapConfig> = {}): RoomMapState {
  return roomMapReducer(initialRoomMapState(), {
    type: "hydrate",
    roomId: "room-1",
    config: { ...DEFAULT_ROOM_MAP, furniture: [SOFA], ...config },
  });
}

function run(state: RoomMapState, ...actions: RoomMapAction[]): RoomMapState {
  return actions.reduce(roomMapReducer, state);
}

const moveSofa = (x: number): RoomMapAction => ({
  type: "apply",
  patch: (cfg) => ({ furniture: cfg.furniture.map((f) => (f.id === "sofa" ? { ...f, x } : f)) }),
});

const nudge = (x: number, at: number, continued = false): RoomMapAction => ({
  ...(moveSofa(x) as Extract<RoomMapAction, { type: "apply" }>),
  gesture: { key: "nudge:furniture-sofa", at, continued },
});

describe("roomMapReducer — apply", () => {
  it("pushes the previous config and clears redo", () => {
    const s = run(loaded(), moveSofa(2), { type: "undo" }, moveSofa(3));
    expect(s.past).toHaveLength(1);
    expect(s.future).toHaveLength(0);
    expect(s.config.furniture[0]?.x).toBe(3);
  });

  // An arrow held against a wall left an undo step that did nothing, and a save.
  it("takes an edit that changes nothing as no edit at all", () => {
    const before = loaded();
    expect(run(before, moveSofa(SOFA.x))).toBe(before);
  });

  it("hands an updater the map from before the gesture it joins", () => {
    const fromBase = (at: number, dx: number): RoomMapAction => ({
      type: "apply",
      patch: (_cfg, base) => ({ furniture: base.furniture.map((f) => ({ ...f, x: f.x + dx })) }),
      gesture: { key: "scrub", at },
    });
    const s = run(loaded(), fromBase(0, 2), fromBase(100, 3));
    expect(s.config.furniture[0]?.x).toBe(SOFA.x + 3);
    expect(run(s, { type: "apply", patch: (_cfg, base) => ({ furniture: base.furniture.map((f) => ({ ...f, x: f.x + 1 })) }) }).config.furniture[0]?.x).toBe(SOFA.x + 4);
  });

  it("asks for an immediate save outside a gesture", () => {
    const before = loaded();
    const s = run(before, moveSofa(2));
    expect(s.saveSeq).toBe(before.saveSeq + 1);
    expect(s.saveDeferred).toBe(false);
  });

  it("resolves an updater against the state it lands on, not the one it was created from", () => {
    // Two edits dispatched in one tick: with a captured `config` the second
    // would silently revert the first.
    const s = run(
      loaded(),
      { type: "apply", patch: (cfg) => ({ furniture: [...cfg.furniture, { ...SOFA, id: "chair" }] }) },
      moveSofa(4),
    );
    expect(s.config.furniture.map((f) => f.id)).toEqual(["sofa", "chair"]);
    expect(s.config.furniture[0]?.x).toBe(4);
  });

  it("replaces instead of merging when asked, so an absent key really goes", () => {
    const s = run(loaded({ tvAnchor: { x: 0, y: 0, width: 1, height: 0.1 } }), {
      type: "apply",
      patch: DEFAULT_ROOM_MAP,
      replace: true,
    });
    expect(s.config).toEqual(DEFAULT_ROOM_MAP);
    expect(s.config.tvAnchor).toBeUndefined();
  });

  it("caps history at MAX_HISTORY", () => {
    let s = loaded();
    for (let i = 0; i < MAX_HISTORY + 10; i++) s = roomMapReducer(s, moveSofa(i));
    expect(s.past).toHaveLength(MAX_HISTORY);
  });
});

describe("roomMapReducer — the bound backlight", () => {
  const strip = { stripId: "far", startX: 0, startY: 3, endX: 1, endY: 3, ledCount: 60 };
  const tv = { x: 2, y: 0, width: 1.2, height: 0.1 };

  it("keeps the bound strip behind the screen through a bind, a move and a resize, each one undo step", () => {
    const bound = run(loaded({ usbStrips: [strip], tvAnchor: tv }), { type: "apply", patch: { tvAnchor: { ...tv, backlightStripId: "far" } } });
    expect(stripCentre(bound.config.usbStrips[0]!)).toEqual({ x: 2.6, y: 0.05 });
    const moved = run(bound, { type: "apply", patch: (cfg) => ({ tvAnchor: { ...cfg.tvAnchor!, x: 3 } }) });
    expect(stripCentre(moved.config.usbStrips[0]!).x).toBeCloseTo(3.6);
    const wider = run(moved, { type: "apply", patch: (cfg) => ({ tvAnchor: { ...cfg.tvAnchor!, x: 2.8, width: 1.6 } }) });
    expect(stripCentre(wider.config.usbStrips[0]!).x).toBeCloseTo(3.6);
    const undone = run(wider, { type: "undo" }, { type: "undo" });
    expect(stripCentre(undone.config.usbStrips[0]!).x).toBeCloseTo(2.6);
  });

  it("takes the strip back behind the screen when it is dragged off on its own", () => {
    const bound = run(loaded({ usbStrips: [strip], tvAnchor: { ...tv, backlightStripId: "far" } }), { type: "apply", patch: {} });
    const dragged = run(bound, { type: "apply", patch: (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => ({ ...s, startY: 2, endY: 2 })) }) });
    expect(stripCentre(dragged.config.usbStrips[0]!).y).toBeCloseTo(0.05);
  });

  it("takes a locked bound strip along when the screen moves", () => {
    const bound = run(loaded({ usbStrips: [{ ...strip, locked: true }], tvAnchor: { ...tv, backlightStripId: "far" } }), { type: "apply", patch: {} });
    const moved = run(bound, { type: "apply", patch: (cfg) => ({ tvAnchor: { ...cfg.tvAnchor!, x: 3 } }) });
    expect(stripCentre(moved.config.usbStrips[0]!).x).toBeCloseTo(3.6);
  });
});

describe("roomMapReducer — a backlight nobody named", () => {
  const tv = { x: 2, y: 0.1, width: 1.2, height: 0.1 };
  const desk = { id: "desk", type: "table" as const, x: 1.8, y: 0, width: 1.6, height: 0.75 };
  const far = { stripId: "far", startX: 0, startY: 3, endX: 1, endY: 3, ledCount: 60 };
  const ways = {
    "drawn behind it": { stripId: "own", startX: 2, startY: 0.08, endX: 3.2, endY: 0.08, ledCount: 60 },
    "left loose by a connect": { stripId: "own", startX: 1, startY: 1, endX: 4, endY: 1, ledCount: 60, portName: "COM3" },
    "locked": { stripId: "own", startX: 2, startY: 0.08, endX: 3.2, endY: 0.08, ledCount: 60, locked: true },
  };
  const ctx = { hueAreaId: null };
  const edits: Record<string, (cfg: RoomMapConfig) => Partial<RoomMapConfig> | null> = {
    "an arrow key": (cfg) => ROOM_OBJECT_KINDS.tv.nudge(cfg, { kind: "tv" }, { x: -1, y: 1, coarse: true }),
    "a typed place": (cfg) => ROOM_OBJECT_KINDS.tv.moveTo(cfg, { kind: "tv" }, 0.4, 2),
    "a typed size": (cfg) => tvEdited(cfg, { width: 0.6 }),
    "a carry in 3D": (cfg) => landCarried(cfg, TV_ANCHOR_OBJECT_ID, 1, 2, 0, ctx),
    "its desk carried": (cfg) => landCarriedWith(cfg, furnitureObjectId("desk"), 1, 2.5, 0, [TV_ANCHOR_OBJECT_ID], ctx),
    "a group move": (cfg) => moveGroup(cfg, new Set([TV_ANCHOR_OBJECT_ID, furnitureObjectId("desk")]), null, -1.2, 1),
    "a group move with the strip": (cfg) => moveGroup(cfg, new Set([TV_ANCHOR_OBJECT_ID, usbStripObjectId("own")]), null, -1.2, 1),
    "a wall pulled in": (cfg) => {
      const next = resizeRoomFromSide(cfg.dimensions, cfg.footprint, "left", -1.5)!;
      return { dimensions: next.dimensions, ...shiftedContents(cfg, next.shift.x, next.shift.y, next, 100) };
    },
    "a typed room size": (cfg) => resizeRoom(cfg, { ...cfg.dimensions, widthMeters: 3, depthMeters: 2 }, 100),
  };
  const light = (s: RoomMapState) => backlightOf(s.config);

  for (const [lies, own] of Object.entries(ways)) {
    it.each(Object.keys(edits))(`keeps a strip ${lies} the screen's light through %s, and through undo and redo`, (name) => {
      const start = loaded({ tvAnchor: tv, furniture: [desk], usbStrips: [own, far] });
      expect(light(start)).toMatchObject({ strip: { stripId: "own" }, named: false });
      const moved = run(start, { type: "apply", patch: (cfg) => edits[name]!(cfg)! });
      expect(moved.config.tvAnchor).not.toEqual(tv);
      expect(light(moved)).toMatchObject({ strip: { stripId: "own" }, named: false });
      expect(moved.config.tvAnchor?.backlightStripId).toBeUndefined();
      const back = run(moved, { type: "undo" });
      expect(back.config).toEqual(start.config);
      expect(light(run(back, { type: "redo" }))?.strip.stripId).toBe("own");
    });
  }

  it("leaves no undo step, and the strip where it was, when a drag of the screen comes back", () => {
    const own = ways["left loose by a connect"];
    const start = loaded({ tvAnchor: tv, usbStrips: [own] });
    const drag = (x: number, at: number): RoomMapAction => ({ type: "apply", patch: (_cfg, base) => tvEdited(base, { x }), gesture: { key: "tv", at } });
    const out = run(start, drag(1, 0), drag(1.5, 50));
    expect(stripCentre(out.config.usbStrips[0]!)).toEqual({ x: 2.1, y: 0.15 });
    const back = run(out, drag(2, 100));
    expect(back.config).toEqual(start.config);
    expect(back.past).toHaveLength(0);
    const step = (x: 1 | -1, at: number): RoomMapAction => ({
      type: "apply",
      patch: (cfg, base) => ROOM_OBJECT_KINDS.tv.nudge(cfg, { kind: "tv" }, { x, y: 0, coarse: true }, ctx, base),
      gesture: { key: "nudge:tv", at },
    });
    expect(run(start, step(-1, 0), step(1, 50)).past).toHaveLength(0);
  });

  it("lets the strip go when it is dragged off on its own", () => {
    const start = loaded({ tvAnchor: tv, usbStrips: [ways["drawn behind it"]] });
    const dragged = run(start, { type: "apply", patch: (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => ({ ...s, startY: 2, endY: 2 })) }) });
    expect(dragged.config.usbStrips[0]).toMatchObject({ startY: 2 });
    expect(light(dragged)).toBeNull();
  });

  const move = (dy: number): RoomMapAction => ({ type: "apply", patch: (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => ({ ...s, startY: s.startY + dy, endY: s.endY + dy })) }) });
  const onPort = { ...ways["drawn behind it"], portName: "COM3" };

  // On a port and still within a metre of the screen it counted as left there by its connect, and jumped back.
  it("lets a strip on a port go too, however near it is put down, and one undo takes that back", () => {
    for (const own of [ways["left loose by a connect"], onPort]) {
      const start = loaded({ tvAnchor: tv, usbStrips: [own] });
      const off = run(start, move(0.6));
      expect(light(off)).toBeNull();
      expect(stripCentre(off.config.usbStrips[0]!).y).toBeCloseTo(stripCentre(start.config.usbStrips[0]!).y + 0.6);
      expect(run(off, { type: "undo" }).config).toEqual(start.config);
      // It stays let go when the room is opened again.
      expect(light(loaded(JSON.parse(JSON.stringify(off.config))))).toBeNull();
      // Pushed on under the screen it is still its light.
      expect(light(run(start, move(0.05)))?.strip.stripId).toBe("own");
    }
  });

  // The screen was set to have no light, and the strip put back behind it stayed dark.
  it("is the light again once the strip is put back behind the screen", () => {
    const off = run(loaded({ tvAnchor: tv, usbStrips: [onPort] }), move(0.6));
    expect(light(run(off, move(-0.1)))).toBeNull();
    expect(light(run(off, move(-0.6)))).toMatchObject({ strip: { stripId: "own" }, named: false });
    expect(off.config.tvAnchor).toEqual(tv);
  });

  it("puts a strip a connect left loose where it is drawn, behind the screen, as the room is opened", () => {
    const start = loaded({ tvAnchor: tv, usbStrips: [ways["left loose by a connect"], far] });
    expect(stripCentre(start.config.usbStrips[0]!)).toEqual({ x: expect.closeTo(2.6), y: expect.closeTo(0.15) });
    expect(start.config.usbStrips[1]).toBe(far);
    expect(start.past).toHaveLength(0);
    // One pulled by an end, or stepped by a key, goes on from there.
    const step = ROOM_OBJECT_KINDS.usb.nudge(start.config, { kind: "usb", stripId: "own" }, { x: 0, y: 1, coarse: false });
    expect(step.usbStrips![0]!.startY).toBeCloseTo(0.25);
    const pulled = run(start, { type: "apply", patch: (cfg) => ({ usbStrips: cfg.usbStrips.map((s) => (s.stripId === "own" ? { ...s, endX: s.endX - 0.5 } : s)) }) });
    expect(light(pulled)?.strip.stripId).toBe("own");
  });

  // Typing the tape's density took it off the screen and laid it on the floor.
  it("stays the screen's light when its count or its density is set", () => {
    const start = loaded({ tvAnchor: tv, usbStrips: [ways["left loose by a connect"]] });
    for (const patch of [{ ledCount: 90 }, { ledsPerMeter: 60 }, { ledsPerMeter: null }]) {
      const s = run(start, { type: "apply", patch: (cfg) => ({ usbStrips: cfg.usbStrips.map((own) => ({ ...own, ...patch })) }) });
      expect(light(s)?.strip.stripId).toBe("own");
    }
  });

  it("is lit as it was, with nothing to undo, by an arrow out and back in one go", () => {
    for (const coarse of [true, false]) {
      const start = loaded({ tvAnchor: tv, usbStrips: [onPort] });
      const step = (y: 1 | -1, at: number): RoomMapAction => ({
        type: "apply",
        patch: (cfg) => ROOM_OBJECT_KINDS.usb.nudge(cfg, { kind: "usb", stripId: "own" }, { x: 0, y, coarse }),
        gesture: { key: "nudge:usb", at },
      });
      const out = run(start, step(1, 0), step(1, 50), step(1, 100));
      expect(light(out)).toBeNull();
      const back = run(out, step(-1, 150), step(-1, 200), step(-1, 250));
      expect(back.config).toEqual(start.config);
      expect(light(back)?.strip.stripId).toBe("own");
      expect(back.past).toHaveLength(0);
    }
  });

  it("keeps the light on the strip a copy was made of", () => {
    for (const own of [{ ...ways["drawn behind it"], startY: 0.02, endY: 0.02 }, onPort]) {
      const start = loaded({ tvAnchor: { ...tv, y: 0.1 }, usbStrips: [own] });
      const copied = run(start, { type: "apply", patch: (cfg) => ROOM_OBJECT_KINDS.usb.duplicate(cfg, { kind: "usb", stripId: "own" }, 0.05)!.patch });
      expect(copied.config.usbStrips).toHaveLength(2);
      expect(light(copied)).toMatchObject({ strip: { stripId: "own" }, named: false });
      expect(copied.config.tvAnchor).toBe(start.config.tvAnchor);
    }
  });

  const reopened = (s: RoomMapState) => loaded(JSON.parse(JSON.stringify(s.config)));
  const screenTo = (y: number): RoomMapAction => ({ type: "apply", patch: (cfg) => tvEdited(cfg, { y }) });

  // Dragged over a metre away it was not marked, and a screen moved near it took it back.
  it("stays where it was put when the screen comes near it, however far off that was", () => {
    const off = run(loaded({ tvAnchor: tv, usbStrips: [onPort] }), move(1.6));
    const at = stripCentre(off.config.usbStrips[0]!);
    const near = run(off, screenTo(0.9));
    expect(stripCentre(near.config.usbStrips[0]!)).toEqual(at);
    expect(stripCentre(reopened(near).config.usbStrips[0]!)).toEqual(at);
  });

  it("stays where it was put before there was a screen", () => {
    const put = run(loaded({ tvAnchor: undefined, usbStrips: [ways["left loose by a connect"]] }), move(-0.25));
    const at = stripCentre(put.config.usbStrips[0]!);
    const withScreen = run(put, { type: "apply", patch: { tvAnchor: tv } });
    expect(stripCentre(withScreen.config.usbStrips[0]!)).toEqual(at);
    expect(stripCentre(reopened(withScreen).config.usbStrips[0]!)).toEqual(at);
  });

  // The room carried it along: that is nobody's word on the strip.
  it("goes behind a screen added after the room was given another size", () => {
    const start = loaded({ tvAnchor: undefined, usbStrips: [ways["left loose by a connect"]] });
    const sized = run(start, { type: "apply", patch: (cfg) => resizeRoom(cfg, { ...cfg.dimensions, widthMeters: cfg.dimensions.widthMeters + 0.4 }, 80) });
    expect(sized.config.usbStrips[0]!.ledsPerMeter).toBeUndefined();
    expect(light(run(sized, { type: "apply", patch: { tvAnchor: tv } }))?.strip.stripId).toBe("own");
  });

  // A connect never locks one, so the lock is the user's word on the place.
  it("leaves a locked strip where it lies as the room is opened", () => {
    const locked = { ...ways["left loose by a connect"], locked: true };
    expect(loaded({ tvAnchor: tv, usbStrips: [locked] }).config.usbStrips[0]).toEqual(locked);
  });

  // Another room brings its own strips: one put along its desk was pulled behind its screen.
  it("moves no strip of another room put in its place", () => {
    const edge = { stripId: "own", startX: 1, startY: 2, endX: 2, endY: 2, ledCount: 60 };
    const next: RoomMapConfig = { ...DEFAULT_ROOM_MAP, tvAnchor: { ...tv, x: 0.5 }, usbStrips: [edge] };
    const s = run(loaded({ tvAnchor: tv, usbStrips: [ways["drawn behind it"]] }), { type: "apply", patch: next, replace: true });
    expect(s.config.usbStrips[0]).toBe(edge);
  });
});

describe("roomMapReducer — gestures", () => {
  it("folds consecutive applies under one key inside the window into one undo step", () => {
    const s = run(loaded(), nudge(1.1, 1000), nudge(1.2, 1030), nudge(1.3, 1060));
    expect(s.past).toHaveLength(1);
    expect(s.config.furniture[0]?.x).toBe(1.3);

    const undone = roomMapReducer(s, { type: "undo" });
    expect(undone.config.furniture[0]?.x).toBe(1);
  });

  it("defers the save while the gesture is open", () => {
    const s = run(loaded(), nudge(1.1, 1000));
    expect(s.saveDeferred).toBe(true);
  });

  it("starts a new step once the window has passed", () => {
    const s = run(loaded(), nudge(1.1, 1000), nudge(1.2, 1000 + GESTURE_COALESCE_MS + 1));
    expect(s.past).toHaveLength(2);
  });

  it("keeps an auto-repeat in the gesture however long the OS waited to repeat", () => {
    const s = run(loaded(), nudge(1.1, 1000), nudge(1.2, 1000 + GESTURE_COALESCE_MS * 3, true));
    expect(s.past).toHaveLength(1);
  });

  it("starts a new step for a different key", () => {
    const other: RoomMapAction = {
      type: "apply",
      patch: { dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters: 9 } },
      gesture: { key: "something-else", at: 1010 },
    };
    const s = run(loaded(), nudge(1.1, 1000), other);
    expect(s.past).toHaveLength(2);
  });

  it("leaves no undo step behind a gesture brought back to where it began", () => {
    let state = roomMapReducer(loaded(), nudge(2, 1000));
    state = roomMapReducer(state, nudge(1, 5000, true));
    expect(state.past).toHaveLength(0);
    // The drag goes on: its next step is a change of its own.
    state = roomMapReducer(state, nudge(3, 5100, true));
    expect(state.past).toHaveLength(1);
    expect(roomMapReducer(state, { type: "undo" }).config.furniture[0]!.x).toBe(1);
  });

  it("is closed by a new gesture that changes nothing yet, so the next step is one of its own", () => {
    const s = run(loaded(), nudge(2, 1000), nudge(2, 9000), nudge(1.5, 9020, true));
    expect(s.past).toHaveLength(2);
    expect(roomMapReducer(s, { type: "undo" }).config.furniture[0]!.x).toBe(2);
    // One that joins leaves it open: an arrow held against a wall, then turned back.
    expect(run(loaded(), nudge(2, 1000), nudge(2, 9000, true), nudge(1.5, 18000, true)).past).toHaveLength(1);
  });

  it("closes the gesture on any plain apply, undo or adopt", () => {
    for (const breaker of [moveSofa(5), { type: "undo" } as const, { type: "adopt", patch: {} } as const]) {
      const s = run(loaded(), nudge(1.1, 1000), breaker, nudge(1.2, 1010));
      const expected = breaker.type === "undo" ? 1 : breaker.type === "adopt" ? 2 : 3;
      expect(s.past).toHaveLength(expected);
    }
  });
});

describe("roomMapReducer — adopt", () => {
  it("changes the config and saves, but is not undoable", () => {
    const before = run(loaded(), moveSofa(2));
    const s = roomMapReducer(before, {
      type: "adopt",
      patch: { hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }] },
    });
    expect(s.config.hueChannels).toHaveLength(1);
    expect(s.past).toBe(before.past);
    expect(s.future).toBe(before.future);
    expect(s.saveSeq).toBe(before.saveSeq + 1);
    expect(s.saveDeferred).toBe(false);
  });
});

describe("roomMapReducer — undo / redo", () => {
  it("round-trips and saves each step", () => {
    const edited = run(loaded(), moveSofa(2));
    const undone = roomMapReducer(edited, { type: "undo" });
    expect(undone.config.furniture[0]?.x).toBe(1);
    expect(undone.saveSeq).toBe(edited.saveSeq + 1);
    const redone = roomMapReducer(undone, { type: "redo" });
    expect(redone.config.furniture[0]?.x).toBe(2);
    expect(redone.saveSeq).toBe(undone.saveSeq + 1);
  });

  it("is a no-op with nothing to undo or redo", () => {
    const s = loaded();
    expect(roomMapReducer(s, { type: "undo" })).toBe(s);
    expect(roomMapReducer(s, { type: "redo" })).toBe(s);
  });

  it("drops a selection whose object the undo took away", () => {
    const added = run(
      loaded({ furniture: [] }),
      { type: "apply", patch: { furniture: [SOFA] } },
      { type: "select", objectId: furnitureObjectId("sofa") },
    );
    expect(added.selection.objectId).toBe(furnitureObjectId("sofa"));
    expect(roomMapReducer(added, { type: "undo" }).selection.objectId).toBeNull();
  });
});

describe("roomMapReducer — selection", () => {
  it("selecting a Hue zone clears the object selection, clearing it does not", () => {
    const withObject = run(loaded(), { type: "select", objectId: furnitureObjectId("sofa") });
    const cleared = roomMapReducer(withObject, { type: "selectHueZone", hueZoneId: null });
    expect(cleared.selection.objectId).toBe(furnitureObjectId("sofa"));
    const zoned = roomMapReducer(withObject, { type: "selectHueZone", hueZoneId: "z1" });
    expect(zoned.selection).toEqual({ objectId: null, hueZoneId: "z1" });
  });

  it("clears both the object and the zone, where a plain deselect leaves the zone", () => {
    const zoned = run(loaded(), { type: "selectHueZone", hueZoneId: "z1" });
    expect(roomMapReducer(zoned, { type: "select", objectId: null }).selection.hueZoneId).toBe("z1");
    expect(roomMapReducer(zoned, { type: "clearSelection" }).selection).toEqual({ objectId: null, hueZoneId: null });

    const idle = loaded();
    expect(roomMapReducer(idle, { type: "clearSelection" })).toBe(idle);
  });

  it("does not touch history or saving", () => {
    const s = loaded();
    const selected = roomMapReducer(s, { type: "select", objectId: furnitureObjectId("sofa") });
    expect(selected.past).toBe(s.past);
    expect(selected.saveSeq).toBe(s.saveSeq);
  });
});

describe("roomMapReducer — the user's own changes are counted", () => {
  it("counts an edit, an undo and a redo, and not what the bridge writes or an edit that changes nothing", () => {
    let state = loaded();
    const step = (action: Parameters<typeof roomMapReducer>[1]) => {
      state = roomMapReducer(state, action);
      return state.editSeq;
    };
    expect(step({ type: "adopt", patch: { hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }] } })).toBe(0);
    expect(step({ type: "apply", patch: { furniture: [] } })).toBe(1);
    expect(step({ type: "apply", patch: { furniture: [] } })).toBe(1);
    expect(step({ type: "undo" })).toBe(2);
    expect(step({ type: "redo" })).toBe(3);
  });
});
