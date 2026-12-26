import { describe, expect, it } from "vitest";

import { brandRow, foundUsb, foundWled, hueRow, stripRow } from "@/test/lights";

import { deviceRailEntries, entryForCategory } from "../deviceRail";

const PAIRED = { name: "Salon" };
const ids = (...args: Parameters<typeof deviceRailEntries>) => deviceRailEntries(...args).map(({ id }) => id);

describe("deviceRailEntries", () => {
  it("lists what the user has, the bridge last, and then the way to one more", () => {
    const lights = [stripRow("lit", { id: "a" }), stripRow("ready", { id: "b", address: "COM4" }), stripRow("lit", { id: "c", brand: "wled", address: "10.0.0.9" }), hueRow()];
    const entries = deviceRailEntries({ lights, found: [], bridge: PAIRED });
    expect(entries.map(({ id }) => id)).toEqual(["strip:a", "strip:b", "strip:c", "hue", "add"]);
    expect(entries.flatMap((entry) => (entry.kind === "strip" ? [entry.ordinal] : []))).toEqual([1, 2, null]);
    expect(entries.find((entry) => entry.kind === "hue")).toMatchObject({ bridgeName: "Salon", light: { id: "hue" } });
  });

  // Of the network, what is found comes and goes with the search of the page itself.
  it("counts the USB devices that are no light yet on the way to one more, and gives them no row", () => {
    const found = [foundUsb("COM3", { lightId: "a" }), foundUsb("COM4"), foundUsb("COM5"), foundWled("10.0.0.7"), foundWled("10.0.0.8", { brands: ["yeelight"] })];
    expect(deviceRailEntries({ lights: [stripRow("lit", { id: "a" })], found, bridge: null })).toEqual([
      expect.objectContaining({ id: "strip:a" }),
      { kind: "add", id: "add", plugged: 2 },
    ]);
  });

  it("has a row for a bridge that one of the two knows of, and none without", () => {
    expect(ids({ lights: [], found: [], bridge: null })).toEqual(["add"]);
    expect(ids({ lights: [], found: [], bridge: { name: null } })).toEqual(["hue", "add"]);
    expect(ids({ lights: [hueRow()], found: [], bridge: null })).toEqual(["hue", "add"]);
  });

  it("has a row for each light of another brand, after the strips", () => {
    const lights = [stripRow(), brandRow(), brandRow("notSupported", { id: "more" }), hueRow()];
    const entries = deviceRailEntries({ lights, found: [], bridge: PAIRED });
    expect(entries.map(({ id }) => id)).toEqual(["strip:strip-1", "strip:bars", "strip:more", "hue", "add"]);
    expect(entries.flatMap((entry) => (entry.kind === "strip" ? [entry.ordinal] : []))).toEqual([null, 1, 2]);
  });
});

describe("entryForCategory", () => {
  it("lands on the page that adds a light where there is none of the kind", () => {
    const none = deviceRailEntries({ lights: [], found: [], bridge: null });
    expect([entryForCategory(none, "strips"), entryForCategory(none, "hue"), entryForCategory(none, "add")]).toEqual(["add", "add", "add"]);
    const both = deviceRailEntries({ lights: [stripRow(), hueRow()], found: [], bridge: PAIRED });
    expect([entryForCategory(both, "strips"), entryForCategory(both, "hue"), entryForCategory(both, "add")]).toEqual(["strip:strip-1", "hue", "add"]);
  });
});
