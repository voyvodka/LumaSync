import { describe, expect, it } from "vitest";

import type { Field } from "../card";
import { fieldWidth, fitFields } from "../useFitting";

const field = (key: string, span: 1 | 2 | 3 | 4, rank: 1 | 2 | 3, more: Partial<Field> = {}): Field =>
  ({ key, label: key, kind: "node", node: null, span, rank, ...more }) as Field;
const keys = (fields: Field[]) => fields.map((f) => f.key);

// A piece of furniture's row: 136 + 40 + 88 + 88 + 88 px, 8 px between.
const PIECE = [field("model", 3, 1), field("colour", 1, 1), field("width", 2, 2, { pair: "size" }), field("depth", 2, 2, { pair: "size" }), field("angle", 2, 1)];

describe("fitFields", () => {
  it("keeps every field in its own order while there is room", () => {
    expect(keys(fitFields(PIECE, 472, "middle").shown)).toEqual(["model", "colour", "width", "depth", "angle"]);
  });

  it("gives up the less used pair whole, never one side of it", () => {
    const { shown, rest } = fitFields(PIECE, 471, "middle");
    expect(keys(shown)).toEqual(["model", "colour", "angle"]);
    expect(keys(rest)).toEqual(["width", "depth"]);
  });

  it("ends the row at the first that does not fit, rather than let a less used one past it", () => {
    const row = [field("height", 4, 1), field("model", 3, 1), field("small", 1, 2)];
    expect(keys(fitFields(row, 184 + 8 + 40, "middle").shown)).toEqual(["height"]);
  });

  it("never puts a field meant for More in the bar", () => {
    expect(keys(fitFields([field("base", 1, 3)], 1000, "wide").rest)).toEqual(["base"]);
  });

  it("takes a height's own columns in a narrow and in a wide window", () => {
    const height = field("height", 4, 1, { narrow: 3, wide: 5 });
    expect([fieldWidth(height, "narrow"), fieldWidth(height, "middle"), fieldWidth(height, "wide")]).toEqual([136, 184, 232]);
  });
});
