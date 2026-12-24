import { describe, expect, it } from "vitest";

import { resizeRoom } from "../roomResize";
import { grown, measure, READY_ROOMS, SIZES } from "./fixtures/sizeMeasure";

describe("a size typed in the ready rooms", () => {
  const cases = READY_ROOMS.flatMap(({ id, config }) => SIZES.map(([dw, dd]) => ({ id, room: config(), dw, dd })));

  it("moves everything by half the growth, which takes pieces off their walls and onto each other", () => {
    const all = cases.map(({ room, dw, dd }) => measure(room, { ...room, ...resizeRoom(room, grown(room, dw, dd), 80) }));
    const sum = (of: (m: (typeof all)[number]) => number) => all.reduce((n, m) => n + of(m), 0);
    expect(cases).toHaveLength(42);
    expect({ touched: sum((m) => m.touched), lost: sum((m) => m.lost.length), newOverlaps: sum((m) => m.newOverlaps.length), outside: sum((m) => m.outside.length) }).toEqual({
      touched: 140,
      lost: 57,
      newOverlaps: 17,
      outside: 0,
    });
  });
});
