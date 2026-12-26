import { describe, expect, it } from "vitest";

import { brandRow, foundUsb, foundWled, hueRow, stripRow } from "@/test/lights";

import { deviceRailEntries } from "../deviceRail";

const hue = (found: { id: string; name: string; ip: string }[], pairedBridgeId: string | null = null) => ({
  bridgeName: pairedBridgeId ? "Salon" : null,
  pairedBridgeId,
  found,
});

describe("deviceRailEntries", () => {
  it("puts what was found last, so a cable or a scan never moves a row above it", () => {
    const entries = deviceRailEntries({
      lights: [],
      found: [foundUsb("COM3")],
      hue: hue([{ id: "b1", name: "Salon", ip: "10.0.0.2" }, { id: "b2", name: "Hue Bridge (10.0.0.3)", ip: "10.0.0.3" }], "b1"),
    });

    expect(entries.map((entry) => entry.kind)).toEqual(["add", "hue", "port", "bridge"]);
  });

  it("names two found bridges by address when they would read the same", () => {
    const entries = deviceRailEntries({
      lights: [],
      found: [],
      hue: hue([
        { id: "b2", name: "Hue Bridge (10.0.0.3)", ip: "10.0.0.3" },
        { id: "b3", name: "Hue Bridge (10.0.0.4)", ip: "10.0.0.4" },
        { id: "b4", name: "Salon", ip: "10.0.0.5" },
      ]),
    });

    const bridges = entries.flatMap((entry) => (entry.kind === "bridge" ? [entry.sameNameAsAnother] : []));
    expect(bridges).toEqual([true, true, false]);
  });

  it("has a row per saved strip, numbered among its kind, and none for a port that is one of them", () => {
    const lights = [stripRow("lit", { id: "a" }), stripRow("ready", { id: "b", address: "COM4" }), stripRow("lit", { id: "c", brand: "wled", address: "10.0.0.9" }), hueRow()];
    // What is on the network comes and goes with the search of the add page, and stands there alone.
    const found = [foundUsb("COM3", { lightId: "a" }), foundUsb("COM4", { lightId: "b" }), foundUsb("COM5"), foundWled("10.0.0.7"), foundWled("10.0.0.8", { brands: ["yeelight"] })];
    const entries = deviceRailEntries({ lights, found, hue: hue([], "b1") });
    expect(entries.map(({ id }) => id)).toEqual(["strip:a", "strip:b", "strip:c", "add", "hue", "port:usb:COM5"]);
    expect(entries.flatMap((entry) => (entry.kind === "strip" ? [entry.ordinal] : []))).toEqual([1, 2, null]);
    expect(entries.find((entry) => entry.kind === "hue")).toMatchObject({ light: { id: "hue" } });
  });

  it("has a row for each light of another brand, after the strips", () => {
    const lights = [stripRow(), brandRow(), brandRow("notSupported", { id: "more" }), hueRow()];
    const entries = deviceRailEntries({ lights, found: [], hue: hue([], "b1") });
    expect(entries.map(({ id }) => id)).toEqual(["strip:strip-1", "strip:bars", "strip:more", "add", "hue"]);
    expect(entries.flatMap((entry) => (entry.kind === "strip" ? [entry.ordinal] : []))).toEqual([null, 1, 2]);
  });

  // Two boards of one make gave two rows that read the same.
  it("tells controllers of one make apart by their port", () => {
    const entries = deviceRailEntries({
      lights: [],
      found: [foundUsb("COM3"), foundUsb("COM4"), foundUsb("COM5", { deviceName: "CP2102" })],
      hue: hue([]),
    });
    expect(entries.flatMap((entry) => (entry.kind === "port" ? [entry.sameNameAsAnother] : []))).toEqual([true, true, false]);
  });
});
