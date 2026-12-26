/** The copies of rooms (`roomCopies`) hold whole rooms, so whatever happens to a stored room happens to them. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import { SHELL_STATE_SCHEMA_VERSION, type ShellState } from "@/shared/contracts/shell";
import { roomCopiesOf } from "@/features/room-map/model/roomCopies";
import { roomVersion } from "@/features/room-map/model/roomVersion";

import { adoptOlderBuildWrites, migrateShellState } from "../migrations";
import { wholeFile } from "./support/wholeFiles";

/** The version the key came with. */
const COPIES_SINCE = 13;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const state = (): ShellState => {
  const now = migrateShellState(wholeFile("v1.5.5-rc.6/hue-room"), COPIES_SINCE);
  const config = now.roomMap ?? DEFAULT_ROOM_MAP;
  const copy = { config, at: 1, left: roomVersion(config) };
  return {
    ...now,
    roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config }] },
    roomCopies: { changed: [{ ...copy, roomId: "a" }], removed: [{ id: "c", place: 1, at: 2, config, before: copy }] },
  };
};

describe("a file with copies of rooms", () => {
  // Every later step that changes a kept room fails here until it changes the copies too.
  it("has the same shape of a room in all of them after an upgrade", () => {
    const after = migrateShellState(state());
    expect(after.schemaVersion).toBe(SHELL_STATE_SCHEMA_VERSION);
    const kept = after.roomLayouts!.rooms[1]!.config;
    const { changed, removed } = after.roomCopies!;
    expect([changed[0]!.config, removed[0]!.config, removed[0]!.before!.config]).toEqual([kept, kept, kept]);
  });

  it("keeps them when an older build has saved in between, and what was edited there counts as edited", () => {
    const before = state();
    expect(roomCopiesOf(before).changed[0]!.edited).toBe(false);
    // 1.5.4 and every 1.5.5 up to rc.6: the file as it was, their defaults, and what they save.
    const roomMap = { ...before.roomMap!, furniture: [] };
    const visited = { ...before, startupEnabled: false, roomMap: { ...roomMap, dimensions: { ...roomMap.dimensions, widthMeters: 3 } } };
    const after = adoptOlderBuildWrites(visited);
    expect(after.roomCopies).toEqual(before.roomCopies);
    expect(roomCopiesOf(after).changed[0]!.edited).toBe(true);
  });

  it("loses a damaged copy alone, and the image prune can read the rest", () => {
    const before = state();
    const whole = before.roomCopies!;
    const broken = {
      changed: [...whole.changed, { roomId: "x", config: "?" }, null],
      removed: [{ ...whole.removed[0]!, before: { config: 3 } }, { ...whole.removed[0]!, id: "d", config: { ...whole.removed[0]!.config, imageLayers: "?" } }],
    } as unknown as ShellState["roomCopies"];
    const after = adoptOlderBuildWrites({ ...before, roomCopies: broken }).roomCopies!;
    expect(after.changed).toEqual(whole.changed);
    expect(after.removed).toHaveLength(2);
    expect(after.removed[0]).not.toHaveProperty("before");
    expect(after.removed[1]!.config.imageLayers).toEqual([]);
    expect(adoptOlderBuildWrites({ ...before, roomCopies: 7 as never })).not.toHaveProperty("roomCopies");
  });
});
