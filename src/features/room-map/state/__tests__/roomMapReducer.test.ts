import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { MAX_HISTORY, initialRoomMapState, roomMapReducer, type RoomMapAction, type RoomMapState } from "../roomMapReducer";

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

const bridgeNames = (hueChannels: HueChannelPlacement[], moved = false) =>
  ({ type: "readLights", read: (config) => ({ room: { ...config, hueChannels }, moved }), resave: false }) satisfies RoomMapAction;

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

describe("roomMapReducer — gestures", () => {
  it("folds consecutive applies under one key inside the window into one undo step", () => {
    const s = run(loaded(), nudge(1.1, 1000), nudge(1.2, 1030), nudge(1.3, 1060));
    expect(s.past).toHaveLength(1);
    expect(s.config.furniture[0]?.x).toBe(1.3);

    const undone = roomMapReducer(s, { type: "undo" });
    expect(undone.config.furniture[0]?.x).toBe(1);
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
});

describe("roomMapReducer — the lights read from the bridge", () => {
  const lights = [{ channelIndex: 0, x: 0, y: 0, z: 0 }];

  it("change the config and are not undoable", () => {
    const before = run(loaded(), moveSofa(2));
    const s = roomMapReducer(before, bridgeNames(lights));
    expect(s.config.hueChannels).toHaveLength(1);
    expect(s.past).toBe(before.past);
    expect(s.future).toBe(before.future);
    // Whoever read them wrote them.
    expect(s.saveSeq).toBe(before.saveSeq);
  });

  it("end the selection, undo and redo once a number names another light", () => {
    const select: RoomMapAction = { type: "select", objectId: "furniture-sofa" };
    const before = run(loaded({ hueChannels: lights }), moveSofa(2), moveSofa(3), { type: "undo" }, select);
    expect(before.selection.objectId).toBe("furniture-sofa");
    const s = roomMapReducer(before, bridgeNames([{ ...lights[0]!, channelIndex: 1 }], true));
    expect(s).toMatchObject({ past: [], future: [], selection: { objectId: null, hueZoneId: null }, lightsSeq: before.lightsSeq + 1 });
    expect(s.config.furniture[0]!.x).toBe(2);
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
});

describe("roomMapReducer — the lights the bridge names", () => {
  it("are still there after an undo and a redo of what was done before they came", () => {
    const light = { channelIndex: 0, channelId: 4, entertainmentAreaId: "a", x: 0.3, y: 0, z: 0 };
    let state = roomMapReducer(loaded(), { type: "apply", patch: { ...DEFAULT_ROOM_MAP, furniture: [] }, replace: true });
    state = roomMapReducer(state, bridgeNames([light]));
    state = roomMapReducer(state, { type: "undo" });
    expect(state.config.furniture).toEqual([SOFA]);
    expect(state.config.hueChannels).toEqual([light]);
    expect(roomMapReducer(state, { type: "redo" }).config.hueChannels).toEqual([light]);
  });
});
