import { describe, expect, it } from "vitest";

import { insetsBeside, ROOM_MAP_FIT_INSETS } from "../dockGeometry";

const stage = (width: number, height: number) => ({ left: 0, right: width, bottom: height + 36, width, height });

describe("insetsBeside", () => {
  it("fits the room beside the templates' drawer or over it, where it is larger", () => {
    const drawer = { top: 460, left: 150, right: 690 };
    expect(insetsBeside(stage(1280, 764), drawer)).toEqual({ ...ROOM_MAP_FIT_INSETS, left: 698 });
    // Low in a tall and narrow window there is more over it.
    expect(insetsBeside(stage(700, 900), { top: 600, left: 80, right: 620 })).toEqual({ ...ROOM_MAP_FIT_INSETS, bottom: 344 });
    expect(insetsBeside(stage(1280, 524), { top: 216, left: 700, right: 1240 })).toEqual({ ...ROOM_MAP_FIT_INSETS, right: 588 });
  });
});
