import type { TFunction } from "i18next";
import { expect, it } from "vitest";

import { lightNames } from "../lightNames";

const t = ((key: string, opts?: Record<string, string>) => (opts ? `${key} ${JSON.stringify(opts)}` : key)) as unknown as TFunction;
const names = lightNames(new Map([[0, "Reading lamp"]]), [{ id: "tv", transport: { kind: "serial", portName: "COM3" }, name: "Screen strip" }, { id: "wall", transport: null, name: "Wall" }], t);

it("calls a lamp what the user does, else what the bridge does, else by its number", () => {
  expect(names.lamp({ channelIndex: 0, channelId: 4, label: "Mine" })).toBe("Mine");
  expect(names.lamp({ channelIndex: 0, channelId: 4 })).toBe("Reading lamp");
  expect(names.lamp({ channelIndex: 1, channelId: 0 })).toContain("#0");
});

it("calls a strip what its light is called, and one drawn for none by its LEDs", () => {
  expect(names.strip({ portName: "COM3", ledCount: 60 })).toBe("Screen strip");
  expect(names.strip({ portName: "COM9", ledCount: 60 })).toContain("60");
  expect([names.lightOf({ portName: "COM3" }), names.lightOf({ portName: "COM9" }), names.lightOf({})]).toEqual(["Screen strip", null, null]);
  expect([names.lightOf({ lightId: "wall" }), names.lightOf({ lightId: "tv", portName: "COM9" }), names.lightOf({ lightId: "gone", portName: "COM3" })]).toEqual(["Wall", "Screen strip", "Screen strip"]);
});
