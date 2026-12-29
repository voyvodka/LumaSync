import { describe, expect, it } from "vitest";

import { LIGHT_BRAND, LIGHT_REASON, LIGHT_SEARCH_STATE, LIGHT_STATE, type FoundLight, type LightBrandInfo, type LightRow, type LightVariant } from "../lights";
import lightBrands from "../lightBrands.json";
import fixture from "./fixtures/lights.json";

const rows = fixture.wire.flatMap((entry) => entry.snapshot.lights as unknown as LightRow[]);

/** Each key is spelled once here, so a field that is added to the row without a case fails. */
const KEYS: Record<keyof LightRow, true> = {
  id: true,
  brand: true,
  name: true,
  deviceName: true,
  address: true,
  on: true,
  enabled: true,
  state: true,
  reason: true,
  detail: true,
  layout: true,
  tape: true,
  hardware: true,
  deviceZones: true,
  afterOff: true,
  firmware: true,
  device: true,
};

const FOUND_KEYS: Record<keyof FoundLight, true> = {
  foundId: true,
  brands: true,
  deviceName: true,
  model: true,
  variant: true,
  address: true,
  part: true,
  partKind: true,
  usb: true,
  needs: true,
  deviceZones: true,
  lightId: true,
  maybeLightId: true,
};

/** Each value there can be is spelled once here, so one that is new in the type fails until it is. */
const FORMS: Record<LightBrandInfo["form"], true> = { strip: true, bars: true, bulb: true, panels: true, box: true, keyboard: true, board: true };
const BY: Record<LightBrandInfo["by"], true> = { network: true, usb: true, computer: true };
const WAYS: Record<LightBrandInfo["way"], true> = { found: true, setting: true, button: true, cable: true, address: true };
const ASKS: Record<LightBrandInfo["asks"][number], true> = { zones: true, universe: true, variant: true, blend: true };
const VARIANTS: Record<LightVariant, true> = { drgb: true, tasmota: true };
const HARDWARE: Record<LightBrandInfo["hardware"][number], true> = { chipType: true, colorOrder: true, serialBaud: true, whiteTone: true };

/** That the names are those of the driver crate is `lights/brands.rs`'s to say. */
describe("lightBrands.json", () => {
  it.each(Object.entries(lightBrands))("says of %s what the contract has", (_brand, entry) => {
    const { label, form, by, way, asks, hardware, byAddress, signsOut, parts, variants = {}, ...rest } = entry as LightBrandInfo;
    expect(rest).toEqual({});
    expect(label.trim()).not.toBe("");
    expect([form, by, way].map((value, at) => value in [FORMS, BY, WAYS][at]!)).toEqual([true, true, true]);
    expect((asks as string[]).filter((name) => !(name in ASKS))).toEqual([]);
    expect((hardware as string[]).filter((name) => !(name in HARDWARE))).toEqual([]);
    // Whoever may say what theirs runs is shown it by name.
    expect(Object.keys(variants)).toEqual((asks as string[]).includes("variant") ? Object.keys(VARIANTS) : []);
    expect([byAddress, signsOut, parts].map((flag) => typeof flag)).toEqual(["boolean", "boolean", "boolean"]);
  });
});

const OWN: readonly unknown[] = Object.values(LIGHT_BRAND);
const isOwn = ({ brand }: LightRow) => OWN.includes(brand);

/** Rust makes these rows from the same file (`src-tauri/src/lights/tests.rs`). */
describe("the shared list of lights", () => {
  it("holds every state and every reason", () => {
    expect(new Set(rows.map((row) => row.state))).toEqual(new Set(Object.values(LIGHT_STATE)));
    expect(new Set(rows.flatMap((row) => row.reason ?? []))).toEqual(new Set(Object.values(LIGHT_REASON)));
    const brands = new Set(rows.flatMap((row) => row.brand ?? []));
    expect(brands).toEqual(new Set([...Object.values(LIGHT_BRAND), "govee", "nanoleaf", "sacn", "skydimo", "wiz"]));
  });

  it("sends every field of a row, null where there is nothing to say", () => {
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(Object.keys(KEYS).sort());
  });

  it("holds what is found and every state of the search", () => {
    for (const found of fixture.found) expect(Object.keys(found).sort()).toEqual(Object.keys(FOUND_KEYS).sort());
    expect(fixture.search).toEqual(Object.values(LIGHT_SEARCH_STATE));
  });

  it("gives a reason to every light that waits for the user", () => {
    for (const row of rows) {
      if (row.state === LIGHT_STATE.BLOCKED || row.state === LIGHT_STATE.TAKEN) expect(row.reason).not.toBeNull();
      if (row.state === LIGHT_STATE.OFF) expect(row.reason).toBeNull();
      // A strip nobody has laid out takes one colour.
      if (row.state === LIGHT_STATE.LIT) expect([null, LIGHT_REASON.SET_ZONE_COUNT]).toContain(row.reason);
      // Its last try, while nothing runs. No strip, WLED device or Hue says it.
      if (row.state === LIGHT_STATE.READY && isOwn(row)) expect([null, LIGHT_REASON.SET_ZONE_COUNT]).toContain(row.reason);
    }
  });
});
