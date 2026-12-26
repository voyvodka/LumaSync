import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, resolveRoomSurfaces, resolveWallColors, type RoomMapConfig } from "../roomMap";
import { resolveRoomStructures } from "../roomStructureResolver";

describe("a wall and a door of their own colour", () => {
  const room: RoomMapConfig = { ...DEFAULT_ROOM_MAP, surfaces: { walls: "sage", wallsOwn: { 0: "navy", 2: "later" as never } } };

  it("gives each wall its own colour, and the room's where it has none this build knows", () => {
    const colourOf = resolveWallColors(room);
    expect([0, 1, 2, 3].map(colourOf)).toEqual(["navy", "sage", "sage", "sage"]);
    expect(resolveWallColors({ surfaces: { walls: "clay", wallsOwn: "?" as never } })(0)).toBe("clay");
    expect(resolveRoomSurfaces(room)).toEqual({ floor: "oak", walls: "sage" });
  });

  it("reads a door with a tone it does not come in as an unpainted one", () => {
    const door = (tone: string) => ({ id: "d", kind: "door", x: 1, y: 0, width: 0.9, heightMeters: 2, hinge: "left", swing: "in", tone }) as never;
    expect(resolveRoomStructures({ structures: [door("white")] })[0]).toMatchObject({ tone: "white" });
    expect(resolveRoomStructures({ structures: [door("later")] })[0]).not.toHaveProperty("tone");
  });
});
