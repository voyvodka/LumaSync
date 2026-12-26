/**
 * The lights of other brands in the world's `lights` key, read and written as `lights/brand_rows.rs` does.
 * `lights.json`, `brandRows`, holds the two to each other.
 */
import lightBrands from "../src/shared/contracts/lightBrands.json";
import { LIGHT_BRAND, LIGHT_REASON, LIGHT_STATE, type LightBrand, type LightRow } from "../src/shared/contracts/lights";
import { drivenRow, isOffered } from "./brandLights";
import type { ShellState } from "../src/shared/contracts/shell";

type Stored = Record<string, unknown>;

const isObject = (value: unknown): value is Stored => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

function storedRows(shellState: Partial<ShellState>): unknown[] {
  const { lights } = shellState as { lights?: unknown };
  return isObject(lights) && Array.isArray(lights.rows) ? lights.rows : [];
}

const OWN_KEYS: readonly string[] = Object.values(LIGHT_BRAND);
const isKnown = (brand: string | null): brand is LightBrand => brand !== null && brand in lightBrands && !OWN_KEYS.includes(brand);

/** `taken`: the ids the strips and Hue have. */
export function brandRows(shellState: Partial<ShellState>, taken: readonly string[], runs = false): LightRow[] {
  const ids = new Set(taken);
  return storedRows(shellState).flatMap((stored) => {
    if (!isObject(stored) || typeof stored.id !== "string" || text(stored.id) === null || ids.has(stored.id)) return [];
    ids.add(stored.id);
    const brand = text(stored.brand);
    const known = isKnown(brand);
    const row: LightRow = {
        id: stored.id,
        brand: known ? brand : null,
        name: text(stored.name),
        deviceName: null,
        address: text(stored.address),
        on: false,
        enabled: false,
        state: LIGHT_STATE.BLOCKED,
        reason: known ? LIGHT_REASON.NOT_OFFERED : LIGHT_REASON.NEWER_VERSION,
        detail: known ? null : brand,
        layout: null,
        tape: null,
        hardware: {},
        deviceZones: null,
        afterOff: null,
        firmware: null,
        device: null,
      };
    return [isOffered(row.brand) ? drivenRow(stored, row, runs) : row];
  });
}

/** The `lights` key with row `id` renamed, or without it for `undefined`. */
export function withBrandRow(shellState: Partial<ShellState>, id: string, name: string | null | undefined): Stored {
  const { lights } = shellState as { lights: Stored };
  const rows = [...storedRows(shellState)];
  const at = rows.findIndex((row) => isObject(row) && row.id === id);
  const { name: _was, ...row } = rows[at] as Stored;
  if (name !== undefined) {
    const kept = text(name)?.slice(0, 40).trimEnd();
    rows[at] = kept === undefined ? row : { ...row, name: kept };
    return { ...lights, took: lights.took ?? [], rows };
  }
  rows.splice(at, 1);
  const key = text(row.keyRef);
  const old = Array.isArray(lights.oldKeys) ? lights.oldKeys : [];
  return { ...lights, took: lights.took ?? [], rows, ...(key === null ? {} : { oldKeys: [...old, key] }) };
}
