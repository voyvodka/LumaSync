import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";

import { foundUsb, foundWled, hueRow, stripRow } from "@/test/lights";

import { arrivalKeys, arrivalsAfter, foundRowsOf, givesWay, inOrder, isJustPlugged, nextRow, rowName, rowPlace, type FoundRow } from "../foundRows";

const t = ((key: string) => key) as unknown as TFunction;
const SALON = { id: "001788FFFE", name: "Salon", ip: "10.0.0.2" };
const keys = (rows: readonly FoundRow[]) => rows.map(({ key }) => key);
const never = () => false;

describe("the rows", () => {
  it("leaves out what is a light already, and the paired bridge in either spelling", () => {
    const found = [foundWled("10.0.0.7"), foundUsb("COM3", { lightId: "a" }), foundUsb("COM4")];
    const other = { ...SALON, id: "0017880000" };
    expect(keys(foundRowsOf(found, [SALON, other], "001788fffe"))).toEqual(["usb:COM4", "wled:10.0.0.7", "bridge:0017880000"]);
  });

  // The pointer may be on its way to one.
  it("keeps every row in its place as others come and go", () => {
    const usb = foundRowsOf([foundUsb("COM4")], [], null);
    const start = arrivalsAfter(null, keys(usb));
    const more = foundRowsOf([foundUsb("COM3"), foundUsb("COM4"), foundWled("10.0.0.7")], [SALON], null);
    const then = arrivalsAfter(start, keys(more));
    expect(keys(inOrder(more, then))).toEqual(["usb:COM4", "usb:COM3", "wled:10.0.0.7", "bridge:001788fffe"]);
    expect(arrivalsAfter(then, keys(more))).toBe(then);
  });

  // What was there before can be a printer: only what was plugged in just now is likely meant.
  it("points at what was just plugged in, else at the first on the network, and at no other USB device", () => {
    const [first, second, wled] = [foundUsb("COM4"), foundUsb("COM5"), foundWled("10.0.0.7")];
    const start = arrivalsAfter(null, keys(foundRowsOf([first], [], null)));
    const onlyUsb = foundRowsOf([first], [], null);
    expect(nextRow(onlyUsb, start, never)).toBeNull();
    const withNetwork = foundRowsOf([first, wled], [], null);
    expect(nextRow(withNetwork, arrivalsAfter(start, keys(withNetwork)), never)).toBe("wled:10.0.0.7");
    const all = foundRowsOf([first, second, wled], [], null);
    const plugged = arrivalsAfter(start, keys(all));
    expect(nextRow(all, plugged, never)).toBe("usb:COM5");
    expect(nextRow(all, plugged, (key) => key === "usb:COM4")).toBe("usb:COM4");
    // Out and in again.
    const back = arrivalsAfter(arrivalsAfter(start, []), ["usb:COM4"]);
    expect(isJustPlugged(onlyUsb[0]!, back)).toBe(true);
  });

  it("says a USB device by its chip and port, and an address only where two rows read the same", () => {
    const rows = foundRowsOf([foundUsb("COM7", { deviceName: "USB-SERIAL CH340 (COM7)" }), foundWled("10.0.0.7", { deviceName: "Masa" }), foundWled("10.0.0.8", { deviceName: "WLED" })], [SALON, { ...SALON, id: "b", ip: "10.0.0.3" }], null);
    const start = arrivalsAfter(null, keys(rows));
    expect(rows.map((row) => `${rowName(row, t)} / ${rowPlace(row, rows, start, t)}`)).toEqual([
      "setup:row.usb / CH340 · COM7",
      "WLED · Masa / setup:row.onNetwork",
      "WLED / setup:row.onNetwork",
      "Philips Hue / 10.0.0.2",
      "Philips Hue / 10.0.0.3",
    ]);
    expect(rowPlace(rows[0]!, rows, { ...start, first: [] }, t)).toBe("setup:row.justPlugged · CH340");
  });

  it("adds the port where two boards of a kind were just plugged in", () => {
    const rows = foundRowsOf([foundUsb("COM4"), foundUsb("COM5"), foundUsb("COM6", { deviceName: "CP2102" })], [], null);
    const all = arrivalsAfter(arrivalsAfter(null, []), keys(rows));
    expect(rows.map((row) => rowPlace(row, rows, all, t))).toEqual([
      "setup:row.justPlugged · CH340 · COM4",
      "setup:row.justPlugged · CH340 · COM5",
      "setup:row.justPlugged · CP2102",
    ]);
    // One of them was there before, and says its port already.
    const later = arrivalsAfter(arrivalsAfter(null, ["usb:COM4"]), keys(rows));
    expect(rowPlace(rows[1]!, rows, later, t)).toBe("setup:row.justPlugged · CH340");
  });

  it("does not take a light that was forgotten for one just plugged in", () => {
    const start = arrivalsAfter(null, arrivalKeys([foundUsb("COM4", { lightId: "desk" }), foundUsb("COM5")], []));
    const now = arrivalsAfter(start, arrivalKeys([foundUsb("COM4"), foundUsb("COM5")], []));
    const [row] = foundRowsOf([foundUsb("COM4")], [], null);
    expect(isJustPlugged(row!, now)).toBe(false);
  });
});

describe("what goes off for it", () => {
  const cable = stripRow("lit", { id: "tv" });
  const off = stripRow("off", { id: "shelf" });
  const panel = stripRow("lit", { id: "panel", brand: "wled", address: "10.0.0.9" });

  it("is a WLED device for a cable, and cables or another device for a WLED device", () => {
    expect(givesWay(foundUsb("COM4"), [cable, hueRow("lit")])).toBeNull();
    expect(givesWay(foundUsb("COM4"), [panel, hueRow("lit")])).toEqual({ ids: ["panel"], why: "usbOrWled" });
    expect(givesWay(foundWled("10.0.0.7"), [cable, off, hueRow("lit")])).toEqual({ ids: ["tv"], why: "usbOrWled" });
    expect(givesWay(foundWled("10.0.0.7"), [panel])).toEqual({ ids: ["panel"], why: "oneWled" });
  });

  it("is never the light that gets the device, nor anything for a brand that runs beside them", () => {
    expect(givesWay(foundWled("10.0.0.7"), [panel], "panel")).toBeNull();
    // One that is off stays off with its new device.
    expect(givesWay(foundWled("10.0.0.7"), [cable, off], "shelf")).toBeNull();
    expect(givesWay(foundWled("10.0.0.7"), [cable, { ...off, on: true }], "shelf")).toEqual({ ids: ["tv"], why: "usbOrWled" });
    expect(givesWay(foundWled("10.0.0.7", { brands: ["wiz"] }), [cable, panel])).toBeNull();
  });
});
