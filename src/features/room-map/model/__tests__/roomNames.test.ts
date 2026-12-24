import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { roomNames } from "../roomNames";

const t = ((key: string, values?: { N?: string }) => (values?.N ? `Room ${values.N}` : key)) as unknown as TFunction;
const config = DEFAULT_ROOM_MAP;

describe("roomNames", () => {
  it("gives no two rooms one name, a typed one that reads as another's number included", () => {
    const rooms = [{ id: "a", name: "Room 3", config }, { id: "b", config }, { id: "c", config }, { id: "d", number: { of: "room", n: 4 } }];
    expect([...roomNames({ rooms, activeId: "d" }, config, t).values()].sort()).toEqual(["Room 2", "Room 3", "Room 4", "Room 5"]);
  });

  it("does not take a number that was given to another name", () => {
    const rooms = [{ id: "a", name: "Salon", number: { of: "room", n: 4 }, config }, { id: "b" }];
    expect([...roomNames({ rooms, activeId: "b" }, config, t).values()]).toEqual(["Salon", "Room 2"]);
  });

  it("ends when a translation leaves the number out", () => {
    const rooms = [{ id: "a", config }, { id: "b" }];
    expect([...roomNames({ rooms, activeId: "b" }, config, ((key: string) => key) as unknown as TFunction).values()]).toHaveLength(2);
  });
});
