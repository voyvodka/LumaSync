import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig, type RoomStructure } from "@/shared/contracts/roomMap";

import { findWallItem, updateWallItem, wallItemNames, windowAt } from "../wallItems";

const t = ((key: string) => key) as unknown as TFunction;
const window_: RoomStructure = { id: "w", kind: "window", x: 0, y: 2, width: 1.2, sillMeters: 0.9, heightMeters: 1.2 };
const room = (...structures: unknown[]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, structures: structures as RoomStructure[] });

describe("wall items", () => {
  it("edits one by id, keeping what a newer build stored in it and beside it", () => {
    const skylight = { id: "s", kind: "skylight", x: 1, y: 1 };
    const config = room(skylight, { ...window_, blinds: "roman" });
    const next = updateWallItem(config, findWallItem(config, "w", "window")!, { curtains: "open" });
    expect(next).toEqual({ structures: [skylight, { ...window_, blinds: "roman", curtains: "open" }] });
  });

  it("edits nothing by the id of another kind", () => {
    const lamp = { id: "l", kind: "light", x: 1, y: 1, fixture: "spot" };
    const config = room(lamp);
    expect(findWallItem(config, "l", "window")).toBeNull();
    expect(updateWallItem(config, { ...window_, id: "l" } as never, { curtains: "open" })).toBeNull();
  });

  it("numbers those with no name of their own", () => {
    const names = wallItemNames(room(window_, { ...window_, id: "w2" }, { ...window_, id: "w3", label: "Bay" }), t);
    expect([...names.values()]).toEqual(["roomMap:wallItem.window", "roomMap:wallItem.window 2", "Bay"]);
  });

  it("finds the window whose glass a press on the wall fell on", () => {
    const config = room(window_);
    expect(windowAt(config, 0, 2.5)?.id).toBe("w");
    expect(windowAt(config, 0, 2.7)).toBeNull();
    expect(windowAt(config, 5, 2)).toBeNull();
  });
});
