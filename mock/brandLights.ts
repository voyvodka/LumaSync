/**
 * The lights of other brands that the world offers: what a search finds of them, what an add, a pairing and a change
 * come to, and what each says of itself. The rules are `lights/adding.rs`, `pairing.rs` and `change.rs`; what a real
 * device would answer stands with it in the world (`MockBrandDevice`).
 */
import { isOfAnyMaker, makerName } from "../src/features/lights/model/lights";
import lightBrands from "../src/shared/contracts/lightBrands.json";
import {
  LIGHT_COUNT_FROM,
  LIGHT_REASON,
  LIGHT_SEARCH_STATE,
  LIGHT_STATE,
  type FoundLight,
  type LightBrand,
  type LightBrandInfo,
  type LightChange,
  type LightPartKind,
  type LightRow,
  type LightSettings,
} from "../src/shared/contracts/lights";
import { getWorld, mutate, type MockBrandDevice, type MockBrands } from "./state";

type Stored = Record<string, unknown>;

export const infoOf = (brand: LightBrand): LightBrandInfo => (lightBrands as Record<LightBrand, unknown>)[brand] as LightBrandInfo;

/** What the app offers beside USB strips, WLED and Hue (`src-tauri/crates/lights/src/drivers/mod.rs`). */
export const OFFERED: readonly LightBrand[] = [
  "asus",
  "awa",
  "beelight",
  "ddp",
  "gigabyte",
  "govee",
  "lamp_array",
  "nanoleaf",
  "nanoleaf_usb",
  "openrgb",
  "sacn",
  "skydimo",
  "sp616e",
  "tpm2",
  "twinkly",
  "wiz",
  "yeelight",
];

const NONE: MockBrands = { offered: OFFERED, devices: [], paired: [], opened: [], lights: {} };
export const brandsOf = (): MockBrands => getWorld().brands ?? NONE;
export const isOffered = (brand: LightBrand | null): boolean => brand !== null && brandsOf().offered.includes(brand);

function changeBrands(change: (brands: MockBrands) => void): void {
  mutate((w) => {
    const brands = { ...(w.brands ?? NONE) };
    change(brands);
    w.brands = brands;
  });
}

const rowsOf = (): Stored[] => {
  const { lights } = getWorld().shellState as { lights?: { rows?: Stored[] } };
  return lights?.rows ?? [];
};

/** As `is_in_room` in `brand_rows.rs`. */
function isInRoom(id: string): boolean {
  const { structures, usbStrips } = getWorld().shellState.roomMap ?? {};
  return [...(structures ?? []), ...(usbStrips ?? [])].some((entry) => (entry as { lightId?: string }).lightId === id);
}

const pairs = (brand: LightBrand) => infoOf(brand).way === "button";
const partId = (device: MockBrandDevice, part: number) => `${device.id}#${part}`;

/** What `found` has of them, the ports always and the rest while somebody looks: one row for each light of a device that was opened. */
export function foundOfBrands(typed: readonly string[], looks: string): FoundLight[] {
  const { offered, devices, paired, opened, lights } = brandsOf();
  const listening = looks === LIGHT_SEARCH_STATE.LISTENING;
  const isPort = ({ brand, address }: MockBrandDevice) => infoOf(brand).by === "usb" && address !== "";
  const answers = ({ brand, address }: MockBrandDevice) => listening && (infoOf(brand).way !== "address" || address === "");
  const there = devices.filter((device) => offered.includes(device.brand) && (typed.includes(device.id) || isPort(device) || answers(device)));
  return there.flatMap((device) => {
    const lightOn = (part: number | null) => Object.entries(lights).find(([, on]) => on.device === device.id && on.part === part)?.[0] ?? null;
    const row = (foundId: string, name: string | null, part: number | null): FoundLight => {
      const asks = device.zones === null && infoOf(device.brand).asks.includes("zones") && !(device.parts && part === null);
      const locked = pairs(device.brand) && !paired.includes(device.id);
      return {
        foundId,
        brands: [device.brand],
        deviceName: name,
        model: device.model,
        variant: null,
        address: device.address,
        part,
        partKind: device.kinds?.[part ?? 0] ?? null,
        usb: null,
        needs: locked ? "pairing" : asks ? "zones" : null,
        deviceZones: null,
        lightId: lightOn(part),
        maybeLightId: null,
      };
    };
    const { parts } = device;
    return parts && opened.includes(device.id)
      ? parts.map((name, part) => row(partId(device, part), name, part))
      : [row(device.id, device.name, null)];
  });
}

export interface FoundBrand {
  device: MockBrandDevice;
  part: number | null;
}

export function brandById(foundId: string): FoundBrand | undefined {
  const [id, part] = foundId.split("#");
  const device = brandsOf().devices.find((each) => each.id === id && isOffered(each.brand));
  return device && { device, part: part === undefined ? null : Number(part) };
}

/** Why it is no light yet. */
export type NotYet = { kind: "parts" } | { kind: "zones" } | { kind: "trouble"; reason: NonNullable<LightRow["reason"]> };

export function notYet({ device, part }: FoundBrand, settings: LightSettings): NotYet | null {
  if (device.parts && part === null) {
    changeBrands((brands) => {
      brands.opened = [...brands.opened, device.id];
    });
    return { kind: "parts" };
  }
  if (pairs(device.brand) && !brandsOf().paired.includes(device.id)) return { kind: "trouble", reason: LIGHT_REASON.NEEDS_PAIRING };
  if (device.zones === null && !settings.zones && infoOf(device.brand).asks.includes("zones")) return { kind: "zones" };
  return device.trouble ? { kind: "trouble", reason: device.trouble } : null;
}

/** The fields of a row that say which device it is. */
function deviceFields({ device, part }: FoundBrand): Stored {
  const { brand, address, zones, model, shape, hasState, name, parts } = device;
  return {
    ...(address === "" ? {} : { address }),
    ...(part === null ? {} : { part }),
    ...(pairs(brand) ? { keyRef: `key-of-${device.id}` } : {}),
    known: { ...(zones === null ? {} : { zones }), model, shape, hasState: hasState ?? false, name: part === null ? name : parts![part], partKind: device.kinds?.[part ?? 0] ?? null },
  };
}

let made = 0;

/** The `lights` key with a new light that is switched on, and its id. */
export function added(found: FoundBrand, settings: LightSettings): { id: string; lights: Stored } {
  made += 1;
  const id = `${found.device.brand}-${made}`;
  const { lights } = getWorld().shellState as { lights?: Stored };
  const row = { id, brand: found.device.brand, on: true, ...(Object.keys(settings).length > 0 ? { settings } : {}), ...deviceFields(found) };
  isOn(id, found);
  return { id, lights: { took: [], me: "0".repeat(32), ...lights, rows: [...rowsOf(), row] } };
}

/** The `lights` key with light `id` on another device. */
export function movedLight(id: string, found: FoundBrand): Stored {
  const { lights } = getWorld().shellState as { lights?: Stored };
  isOn(id, found);
  const rows = rowsOf().map((row) => {
    if (row.id !== id) return row;
    const { address: _at, part: _part, keyRef: _key, known: _known, identity: _who, usb: _usb, ...rest } = row;
    return { ...rest, ...deviceFields(found) };
  });
  return { ...lights, rows };
}

function isOn(id: string, { device, part }: FoundBrand): void {
  changeBrands((brands) => {
    brands.lights = { ...brands.lights, [id]: { device: device.id, part } };
  });
}

/** The `lights` key with these switches. */
export function switched(choice: Readonly<Record<string, boolean>>): Stored | null {
  const { lights } = getWorld().shellState as { lights?: Stored };
  if (!rowsOf().some(({ id }) => choice[id as string] !== undefined)) return null;
  return { ...lights, rows: rowsOf().map((row) => (choice[row.id as string] === undefined ? row : { ...row, on: choice[row.id as string] })) };
}

/** The search is over, and what it knew goes with it. */
export function forgetWhatWasFound(): void {
  if (getWorld().brands === undefined) return;
  changeBrands((brands) => {
    brands.paired = [];
    brands.opened = [];
  });
}

export function isForgotten(id: string): void {
  if (getWorld().brands === undefined) return;
  changeBrands((brands) => {
    const { [id]: _gone, ...rest } = brands.lights;
    brands.lights = rest;
  });
}

const PLACES = ["layout", "sides"] as const;
const isEmpty = (value: unknown) => value === null || value === undefined || (Array.isArray(value) && value.length === 0);

/** The row after the change, or the field that is not one of its own. */
export function changedBrandRow(row: LightRow, change: LightChange): { refused: string } | { lights: Stored } {
  const { asks, hardware } = infoOf(row.brand!);
  const noChain = row.device?.shape === "point" || row.device?.shape === "surface";
  const takes: Record<string, boolean> = {
    name: true,
    layout: !noChain || change.layout === null,
    sides: (change.sides?.length ?? 0) <= (noChain ? 1 : (row.deviceZones ?? Number.POSITIVE_INFINITY)),
    afterOff: row.afterOff !== null || change.afterOff === null,
    look: true,
    hardware: true,
    settings: true,
  };
  for (const field of Object.keys(change)) if (!takes[field]) return { refused: field };
  for (const part of Object.keys(change.hardware ?? {})) if (!(hardware as string[]).includes(part)) return { refused: `hardware.${part}` };
  for (const part of Object.keys(change.settings ?? {})) if (!(asks as string[]).includes(part)) return { refused: `settings.${part}` };
  const said = PLACES.filter((place) => !isEmpty(change[place]));
  if (said.length > 1) return { refused: said[1]! };
  const { lights } = getWorld().shellState as { lights: Stored };
  const cleared = said.length === 1 ? Object.fromEntries(PLACES.map((place) => [place, null])) : {};
  const merged = (into: unknown, parts: object | undefined) => (parts ? withoutNulls({ ...(into as object), ...parts }) : into);
  const rows = rowsOf().map((stored) => {
    if (stored.id !== row.id) return stored;
    const next = { ...stored, ...cleared, ...change, hardware: merged(stored.hardware, change.hardware), settings: merged(stored.settings, change.settings) };
    const name = change.name === undefined ? stored.name : change.name?.trim().slice(0, 40).trimEnd() || null;
    return withoutNulls({ ...next, name });
  });
  return { lights: { ...lights, rows } };
}

const withoutNulls = (fields: object): Stored =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => !isEmpty(value) || (Array.isArray(value) && value.length > 0)));

/** What its thread would say of it. */
export function drivenRow(stored: Stored, bare: LightRow, runs: boolean): LightRow {
  const known = (stored.known ?? {}) as { zones?: number; model?: string | null; shape?: MockBrandDevice["shape"]; name?: string | null; hasState?: boolean; partKind?: LightPartKind | null };
  const settings = (stored.settings ?? {}) as LightSettings;
  const device = brandsOf().devices.find(({ id }) => id === brandsOf().lights[bare.id]?.device);
  const on = stored.on === true;
  const locked = pairs(bare.brand!) && !stored.keyRef;
  const zones = settings.zones ?? known.zones ?? null;
  const standing = !on
    ? { state: LIGHT_STATE.OFF, reason: null }
    : locked
      ? { state: LIGHT_STATE.BLOCKED, reason: LIGHT_REASON.NEEDS_PAIRING }
      : { state: runs ? LIGHT_STATE.LIT : LIGHT_STATE.READY, reason: null };
  return {
    ...bare,
    ...standing,
    detail: null,
    deviceName: known.name ?? null,
    on,
    enabled: on,
    layout: (stored.layout as LightRow["layout"]) ?? null,
    hardware: (stored.hardware as LightRow["hardware"]) ?? {},
    deviceZones: zones,
    afterOff: known.hasState ? ((stored.afterOff as LightRow["afterOff"]) ?? "turnOff") : null,
    device: {
      called: ((infoOf(bare.brand!).parts || isOfAnyMaker(bare.brand!)) && known.name) || makerName(bare.brand!, settings.variant),
      partKind: known.partKind ?? null,
      look: (stored.look as NonNullable<LightRow["device"]>["look"]) ?? null,
      usb: null,
      model: known.model ?? null,
      shape: known.shape ?? null,
      sides: (stored.sides as NonNullable<LightRow["device"]>["sides"]) ?? null,
      inRoom: isInRoom(bare.id),
      settings,
      counts: device?.counts ?? [],
      countFrom: zones === null ? null : settings.zones ? LIGHT_COUNT_FROM.USER : LIGHT_COUNT_FROM.DEVICE,
      hint: null,
      confirmed: infoOf(bare.brand!).way !== "address" && infoOf(bare.brand!).by !== "usb",
      colorOrder: infoOf(bare.brand!).hardware.includes("colorOrder") && !(stored.hardware as LightRow["hardware"] | undefined)?.colorOrder ? "rgb" : null,
    },
  };
}

// ---------------------------------------------------------------------------
// The button
// ---------------------------------------------------------------------------

/** How long a hand takes to press it, and how long the page would have to wait in vain. */
const PRESSED_AFTER_MS = 4_000;
const GIVES_UP_AFTER_MS = 12_000;

export type Pressed = "paired" | "never" | "refused" | "stopped";

let waits: ((came: Pressed) => void) | null = null;

/** One at a time: the one before ends. */
export function waitForThePress(device: MockBrandDevice): Promise<Pressed> {
  stopWaiting();
  const { button = "pressed", id } = device;
  const { generation } = getWorld();
  return new Promise((resolve) => {
    const ends = (came: Pressed) => {
      clearTimeout(timer);
      if (waits === ends) waits = null;
      if (came === "paired" && getWorld().generation === generation) {
        changeBrands((brands) => {
          brands.paired = [...brands.paired, id];
        });
      }
      resolve(came);
    };
    const after = button === "never" ? GIVES_UP_AFTER_MS : PRESSED_AFTER_MS;
    const timer = setTimeout(() => ends(button === "pressed" ? "paired" : button), after);
    waits = ends;
  });
}

export function stopWaiting(): void {
  waits?.("stopped");
}
