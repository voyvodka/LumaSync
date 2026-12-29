import type { TFunction } from "i18next";

import { isUsbFound, shortPortName } from "@/features/device/model/deviceRail";
import { isOfAnyMaker, makerName } from "@/features/lights/model/lights";
import type { HueBridgeSummary } from "@/shared/contracts/hue";
import lightBrands from "@/shared/contracts/lightBrands.json";
import { LIGHT_BRAND, type FoundLight, type LightBrand, type LightId, type LightRow } from "@/shared/contracts/lights";

/** One row of the list: a device a light can be made of, or a Hue Bridge, which is paired first. */
export type FoundRow =
  | { kind: "light"; key: string; found: FoundLight }
  | { kind: "bridge"; key: string; bridge: HueBridgeSummary };

/** A bridge is spelled in either case, by the network and by what was saved. */
const bridgeKey = ({ id }: Pick<HueBridgeSummary, "id">) => `bridge:${id.toLowerCase()}`;

/** A part of this computer, or a program on it. */
export const isOnComputer = ({ brands }: Pick<FoundLight, "brands">): boolean => brands.every((brand) => lightBrands[brand].by === "computer");

const STRIP_BRANDS: readonly LightBrand[] = [LIGHT_BRAND.LUMASYNC, LIGHT_BRAND.ADALIGHT, LIGHT_BRAND.WLED];

/** Nobody can say what is on this port: its ids are a chip's, which printers and oscilloscopes have too. What is no port
 *  has its maker's own ids, and no address. */
export const isUnnamedUsb = (found: Pick<FoundLight, "brands" | "address">): boolean => isUsbFound(found) && found.address !== "";

/** Whether `light` could take this device: a strip any strip's, another light one of its own brand. */
export function fits({ brands }: Pick<FoundLight, "brands">, { brand }: Pick<LightRow, "brand">): boolean {
  if (brand === null || STRIP_BRANDS.includes(brand)) return brands.some((each) => STRIP_BRANDS.includes(each));
  return brands.includes(brand);
}

/** What is there and no light yet. `pairedBridgeId` is one already. */
export function foundRowsOf(found: readonly FoundLight[], bridges: readonly HueBridgeSummary[], pairedBridgeId: string | null): FoundRow[] {
  const paired = pairedBridgeId === null ? null : bridgeKey({ id: pairedBridgeId });
  const free = found.filter(({ lightId }) => lightId === null);
  const here = (each: FoundLight) => !isUsbFound(each) && isOnComputer(each);
  const lights = [...free.filter(isUsbFound), ...free.filter((each) => !isUsbFound(each) && !here(each)), ...free.filter(here)];
  return [
    ...lights.map((each): FoundRow => ({ kind: "light", key: each.foundId, found: each })),
    ...bridges.map((bridge): FoundRow => ({ kind: "bridge", key: bridgeKey(bridge), bridge })).filter(({ key }) => key !== paired),
  ];
}

/** Every device there is, lights included: one that was a light until now was not plugged in just now. */
export function arrivalKeys(found: readonly FoundLight[], bridges: readonly HueBridgeSummary[]): string[] {
  return foundRowsOf(found.map((each) => ({ ...each, lightId: null })), bridges, null).map(({ key }) => key);
}

/** Which rows came while the page looked on: a row keeps its place, and one that comes later stands after it. */
export interface Arrivals {
  order: readonly string[];
  /** Those that were there as the page opened. */
  first: readonly string[];
}

/** `unlisted`: devices the system lists only while somebody looks, so at first they come without having been plugged in. */
export function arrivalsAfter(before: Arrivals | null, keys: readonly string[], unlisted: readonly string[] = []): Arrivals {
  if (before === null) return { order: keys, first: keys };
  const stayed = before.order.filter((key) => keys.includes(key));
  const came = keys.filter((key) => !stayed.includes(key));
  if (came.length === 0 && stayed.length === before.order.length) return before;
  // One that went and came back was plugged in just now.
  const first = before.first.filter((key) => keys.includes(key));
  return { order: [...stayed, ...came], first: [...first, ...came.filter((key) => unlisted.includes(key))] };
}

export function inOrder(rows: readonly FoundRow[], { order }: Arrivals): FoundRow[] {
  return order.flatMap((key) => rows.find((row) => row.key === key) ?? []);
}

const isUsb = (row: FoundRow): boolean => row.kind === "light" && isUsbFound(row.found);

/** Plugged in while the page looked on. What was there before can be a printer as well as a strip. */
export function isJustPlugged(row: FoundRow, { first }: Arrivals): boolean {
  return isUsb(row) && !first.includes(row.key);
}

/** The one row that is the next thing to do: one to try again, what was just plugged in, else the first on the network. */
export function nextRow(rows: readonly FoundRow[], arrivals: Arrivals, failed: (key: string) => boolean): string | null {
  const plugged = rows.filter((row) => isJustPlugged(row, arrivals));
  const onNetwork = rows.find((row) => row.kind === "bridge" || (!isUsb(row) && !isOnComputer(row.found)));
  const next = rows.find(({ key }) => failed(key)) ?? plugged[plugged.length - 1] ?? onNetwork;
  return next?.key ?? null;
}

/** "USB-SERIAL CH340 (COM7)" says the same with more words. */
const CHIP = /\b(?:CH34\d|CH910\d|CP210\d|FT\d{3}|PL2303)\w*/i;

/** The one brand whose model is what its box says. The others report a code of their maker's. */
const SAYS_MODEL: LightBrand = "govee";

/** Its maker, and what the device calls itself. */
function brandedName({ brands, deviceName, model, variant }: FoundLight): string {
  const [brand = LIGHT_BRAND.WLED] = brands;
  const label = makerName(brand, variant);
  const own = deviceName?.trim() || (brand === SAYS_MODEL && model) || "";
  if (own !== "" && isOfAnyMaker(brand)) return own;
  if (own === "" || own.toLowerCase() === label.toLowerCase()) return label;
  return own.toLowerCase().startsWith(label.toLowerCase()) ? own : `${label} · ${own}`;
}

export function rowName(row: FoundRow, t: TFunction): string {
  if (row.kind === "bridge") return lightBrands.hue.label;
  const { found } = row;
  if (isUnnamedUsb(found)) return t("setup:row.usb");
  // One of several lights on a device: its own name first, whose it is under it.
  return found.part !== null && found.deviceName ? found.deviceName : brandedName(found);
}

/** The second line. A port or an address stands there only where two rows would read the same. */
export function rowPlace(row: FoundRow, rows: readonly FoundRow[], arrivals: Arrivals, t: TFunction): string {
  if (row.kind === "light" && isUsbFound(row.found)) {
    const { deviceName, address } = row.found;
    const isPlugged = isJustPlugged(row, arrivals);
    const plugged = isPlugged ? t("setup:row.justPlugged") : null;
    if (!isUnnamedUsb(row.found)) return plugged ?? t("setup:row.onUsb");
    const chip = deviceName === null ? null : (CHIP.exec(deviceName)?.[0] ?? deviceName);
    const port = shortPortName(address);
    const isTwin = (other: FoundRow) =>
      other.key !== row.key && other.kind === "light" && other.found.deviceName === deviceName && isJustPlugged(other, arrivals);
    const says = isPlugged && chip !== null && !rows.some(isTwin) ? [chip] : [chip, port];
    return [plugged, ...says].filter(Boolean).join(" · ");
  }
  if (row.kind === "light" && isOnComputer(row.found)) {
    const here = t("setup:row.onComputer");
    const brand = row.found.brands[0]!;
    const isSaid = row.found.part !== null || (isOfAnyMaker(brand) && row.found.deviceName !== null);
    return isSaid ? `${lightBrands[brand].label} · ${here}` : here;
  }
  const name = rowName(row, t);
  const isAlone = rows.every((other) => other.key === row.key || rowName(other, t) !== name);
  if (isAlone) return t("setup:row.onNetwork");
  return row.kind === "bridge" ? row.bridge.ip : row.found.address;
}

/**
 * The WLED device that `found` would switch off: Rust runs one at a time (docs/architecture/device-output.md, "One WLED
 * device at a time"). Asked before the press takes effect. `into` is the light that gets it, and one that is off turns
 * nothing off.
 */
export function givesWay(found: FoundLight, lights: readonly LightRow[], into?: LightId): LightId | null {
  if (!found.brands.includes(LIGHT_BRAND.WLED)) return null;
  if (into !== undefined && lights.some(({ id, on }) => id === into && !on)) return null;
  const device = lights.find(({ id, brand, on }) => on && brand === LIGHT_BRAND.WLED && id !== into);
  return device?.id ?? null;
}
