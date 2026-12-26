import { describe, expect, it } from "vitest";

import { ROOM_NAME_MAX } from "@/shared/contracts/roomLayouts";

import { roomName } from "../roomLabel";

describe("roomName", () => {
  it("is trimmed, and none when nothing is left", () => {
    expect(roomName("  Office ")).toBe("Office");
    expect([roomName("   "), roomName("\ud83d"), roomName(3), roomName(undefined)]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("is cut between two characters, wherever the limit falls", () => {
    expect(roomName("😀".repeat(50))).toBe("😀".repeat(ROOM_NAME_MAX));
    expect(roomName(`a${"😀".repeat(50)}`)).toBe(`a${"😀".repeat(ROOM_NAME_MAX - 1)}`);
    expect(roomName(`${"a".repeat(ROOM_NAME_MAX - 1)} 😀`)).toBe("a".repeat(ROOM_NAME_MAX - 1));
  });
});
