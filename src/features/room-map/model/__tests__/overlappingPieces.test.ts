import { expect, it } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { newlyOverlapping } from "../overlappingPieces";

const box = (id: string, x: number, y: number, width: number, height: number, type: "storage" | "rug" = "storage") => ({ id, type, x, y, width, height });

it("names both pieces that came to lie over each other, not a pair that did before, nor a rug", () => {
  const room = { ...DEFAULT_ROOM_MAP, furniture: [box("rug", 0, 0, 3, 3, "rug"), box("a", 0, 0, 1, 1), box("b", 0.5, 0, 1, 1), box("c", 2, 0, 1, 1)] };
  const at = (x: number) => ({ ...room, furniture: room.furniture.map((f) => (f.id === "c" ? { ...f, x } : f)) });
  expect(newlyOverlapping(room, at(1.4))).toEqual(["furniture-b", "furniture-c"]);
  expect(newlyOverlapping(room, at(1.46))).toEqual([]);
  expect(newlyOverlapping(room, room)).toEqual([]);
});
