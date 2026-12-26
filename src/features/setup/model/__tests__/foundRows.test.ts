import { describe, expect, it } from "vitest";
import type { TFunction } from "i18next";

import { foundUsb, foundWled, hueRow, stripRow } from "@/test/lights";

import { arrivalKeys, arrivalsAfter, fits, foundRowsOf, givesWay, inOrder, isJustPlugged, nextRow, rowName, rowPlace, type FoundRow } from "../foundRows";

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
    // The system lists some devices only while somebody looks.
    expect(isJustPlugged(rows[0]!, arrivalsAfter(arrivalsAfter(null, []), keys(rows), ["usb:COM4"]))).toBe(false);
    // One of them was there before, and says its port already.
    const later = arrivalsAfter(arrivalsAfter(null, ["usb:COM4"]), keys(rows));
    expect(rowPlace(rows[1]!, rows, later, t)).toBe("setup:row.justPlugged · CH340");
  });

  // A board's lights and OpenRGB read as a USB device that was just plugged in.
  it("calls a light of another brand by its maker, says where it is, and keeps this computer's own last", () => {
    const found = [
      foundWled("", { foundId: "asus", brands: ["asus"], deviceName: "AURA LED Controller" }),
      foundWled("", { foundId: "openrgb#1", brands: ["openrgb"], deviceName: "Corsair Vengeance", part: 1 }),
      foundWled("10.0.0.6", { foundId: "govee", brands: ["govee"], deviceName: null, model: "H619A" }),
      foundWled("10.0.0.7", { foundId: "wiz", brands: ["wiz"], deviceName: null, model: "ESP01_SHRGB1C_31" }),
      foundUsb("COM9", { foundId: "kit", brands: ["skydimo"], deviceName: "Skydimo" }),
      foundUsb("COM8", { foundId: "shared", brands: ["skydimo", "awa"], deviceName: "CH340" }),
    ];
    const rows = foundRowsOf(found, [], null);
    const arrivals = arrivalsAfter(arrivalsAfter(null, []), keys(rows));
    expect(rows.map((row) => `${rowName(row, t)} / ${rowPlace(row, rows, arrivals, t)}`)).toEqual([
      "Skydimo / setup:row.justPlugged",
      "setup:row.usb / setup:row.justPlugged · CH340",
      "Govee · H619A / setup:row.onNetwork",
      "WiZ / setup:row.onNetwork",
      "ASUS · AURA LED Controller / setup:row.onComputer",
      "Corsair Vengeance / OpenRGB · setup:row.onComputer",
    ]);
    // It is there with every start of the computer, so it is not what the user came to add.
    expect(nextRow(rows.slice(4), arrivals, never)).toBeNull();
  });

  it("gives a strip any strip's controller, and another light a device of its own brand", () => {
    const [usb, wled, wiz] = [foundUsb("COM4"), foundWled("10.0.0.6"), foundWled("10.0.0.7", { brands: ["wiz"] })];
    const taken = (brand: Parameters<typeof fits>[1]["brand"]) => [usb, wled, wiz].map((each) => fits(each, { brand }));
    expect(taken("adalight")).toEqual([true, true, false]);
    expect(taken(null)).toEqual([true, true, false]);
    expect(taken("wiz")).toEqual([false, false, true]);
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

  it("is another WLED device, for a WLED device alone", () => {
    expect(givesWay(foundUsb("COM4"), [cable, panel, hueRow("lit")])).toBeNull();
    expect(givesWay(foundWled("10.0.0.7"), [cable, off, hueRow("lit")])).toBeNull();
    expect(givesWay(foundWled("10.0.0.7"), [cable, panel])).toBe("panel");
    expect(givesWay(foundWled("10.0.0.7", { brands: ["wiz"] }), [cable, panel])).toBeNull();
  });

  it("is never the light that gets the device, and nothing where that one is off", () => {
    expect(givesWay(foundWled("10.0.0.7"), [panel], "panel")).toBeNull();
    // One that is off stays off with its new device.
    expect(givesWay(foundWled("10.0.0.7"), [panel, off], "shelf")).toBeNull();
    expect(givesWay(foundWled("10.0.0.7"), [panel, { ...off, on: true }], "shelf")).toBe("panel");
  });
});
