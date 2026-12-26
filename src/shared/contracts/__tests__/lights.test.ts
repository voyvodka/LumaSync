import { describe, expect, it } from "vitest";

import { LIGHT_BRAND, LIGHT_REASON, LIGHT_SEARCH_STATE, LIGHT_STATE, type FoundLight, type LightRow } from "../lights";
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
};

const FOUND_KEYS: Record<keyof FoundLight, true> = {
  foundId: true,
  brands: true,
  deviceName: true,
  address: true,
  deviceZones: true,
  lightId: true,
  maybeLightId: true,
};

/** Rust makes these rows from the same file (`src-tauri/src/lights/tests.rs`). */
describe("the shared list of lights", () => {
  it("holds every state and every reason", () => {
    expect(new Set(rows.map((row) => row.state))).toEqual(new Set(Object.values(LIGHT_STATE)));
    expect(new Set(rows.flatMap((row) => row.reason ?? []))).toEqual(new Set(Object.values(LIGHT_REASON)));
    expect(new Set(rows.flatMap((row) => row.brand ?? []))).toEqual(new Set(Object.values(LIGHT_BRAND)));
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
      if (row.state === LIGHT_STATE.LIT || row.state === LIGHT_STATE.READY || row.state === LIGHT_STATE.OFF) {
        expect(row.reason).toBeNull();
      }
    }
  });
});
