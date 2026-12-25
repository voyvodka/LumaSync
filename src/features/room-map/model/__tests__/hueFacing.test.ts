import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { autoHueFacing } from "../hueFacing";

describe("autoHueFacing", () => {
  it("faces the wall it stands nearest", () => {
    const at = (x: number, y: number) => autoHueFacing({ channelIndex: 0, x, y, z: 0 }, DEFAULT_ROOM_MAP);
    expect([at(-0.95, 0), at(0.95, 0), at(0, 0.95), at(0, -0.95)]).toEqual([270, 90, 0, 180]);
  });
});
