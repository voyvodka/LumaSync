import type { TFunction } from "i18next";

import { isUsbFound, shortPortName } from "@/features/device/model/deviceRail";
import type { HueBridgeSummary } from "@/shared/contracts/hue";
import lightBrands from "@/shared/contracts/lightBrands.json";
import { LIGHT_BRAND, type FoundLight, type LightId, type LightRow } from "@/shared/contracts/lights";

/** One row of the list: a device a light can be made of, or a Hue Bridge, which is paired first. */
export type FoundRow =
  | { kind: "light"; key: string; found: FoundLight }
  | { kind: "bridge"; key: string; bridge: HueBridgeSummary };

/** A bridge is spelled in either case, by the network and by what was saved. */
const bridgeKey = ({ id }: Pick<HueBridgeSummary, "id">) => `bridge:${id.toLowerCase()}`;

/** What is there and no light yet. `pairedBridgeId` is one already. */
export function foundRowsOf(found: readonly FoundLight[], bridges: readonly HueBridgeSummary[], pairedBridgeId: string | null): FoundRow[] {
  const paired = pairedBridgeId === null ? null : bridgeKey({ id: pairedBridgeId });
  const free = found.filter(({ lightId }) => lightId === null);
  const lights = [...free.filter(isUsbFound), ...free.filter((each) => !isUsbFound(each))];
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

export function arrivalsAfter(before: Arrivals | null, keys: readonly string[]): Arrivals {
  if (before === null) return { order: keys, first: keys };
  const stayed = before.order.filter((key) => keys.includes(key));
  const came = keys.filter((key) => !stayed.includes(key));
  if (came.length === 0 && stayed.length === before.order.length) return before;
  // One that went and came back was plugged in just now.
  return { order: [...stayed, ...came], first: before.first.filter((key) => keys.includes(key)) };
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
  const next = rows.find(({ key }) => failed(key)) ?? plugged[plugged.length - 1] ?? rows.find((row) => !isUsb(row));
  return next?.key ?? null;
}

/** "USB-SERIAL CH340 (COM7)" says the same with more words. */
const CHIP = /\b(?:CH34\d|CH910\d|CP210\d|FT\d{3}|PL2303)\w*/i;

function networkName(found: FoundLight): string {
  const brand = lightBrands[found.brands[0] ?? LIGHT_BRAND.WLED].label;
  const own = found.model ?? found.deviceName?.trim() ?? "";
  if (own === "" || own.toLowerCase() === brand.toLowerCase()) return brand;
  return own.toLowerCase().startsWith(brand.toLowerCase()) ? own : `${brand} · ${own}`;
}

export function rowName(row: FoundRow, t: TFunction): string {
  if (row.kind === "bridge") return lightBrands.hue.label;
  return isUsbFound(row.found) ? t("setup:row.usb") : networkName(row.found);
}

/** The second line. A port or an address stands there only where two rows would read the same. */
export function rowPlace(row: FoundRow, rows: readonly FoundRow[], arrivals: Arrivals, t: TFunction): string {
  if (row.kind === "light" && isUsbFound(row.found)) {
    const { deviceName, address } = row.found;
    const chip = deviceName === null ? null : (CHIP.exec(deviceName)?.[0] ?? deviceName);
    const port = shortPortName(address);
    const isPlugged = isJustPlugged(row, arrivals);
    const isTwin = (other: FoundRow) =>
      other.key !== row.key && other.kind === "light" && other.found.deviceName === deviceName && isJustPlugged(other, arrivals);
    const says = isPlugged && chip !== null && !rows.some(isTwin) ? [chip] : [chip, port];
    return [isPlugged ? t("setup:row.justPlugged") : null, ...says].filter(Boolean).join(" · ");
  }
  const name = rowName(row, t);
  const isAlone = rows.every((other) => other.key === row.key || rowName(other, t) !== name);
  if (isAlone) return t("setup:row.onNetwork");
  return row.kind === "bridge" ? row.bridge.ip : row.found.address;
}

/** The lights that go off as this one comes on, and why the two do not go together. */
export interface GivesWay {
  ids: readonly LightId[];
  why: "usbOrWled" | "oneWled";
}

/**
 * What `found` would switch off, by the rule Rust keeps (docs/architecture/device-output.md, "One kind at a time"):
 * cables run together, or one WLED device alone. Asked before the press takes effect. `into` is the light that gets it,
 * and one that is off turns nothing off.
 */
export function givesWay(found: Pick<FoundLight, "brands">, lights: readonly LightRow[], into?: LightId): GivesWay | null {
  const wled = found.brands.includes(LIGHT_BRAND.WLED);
  if (!wled && !isUsbFound(found)) return null;
  if (into !== undefined && lights.some(({ id, on }) => id === into && !on)) return null;
  const isCable = ({ brand }: LightRow) => brand === LIGHT_BRAND.LUMASYNC || brand === LIGHT_BRAND.ADALIGHT;
  const on = lights.filter((light) => light.on && light.id !== into);
  const cables = wled ? on.filter(isCable) : [];
  const devices = on.filter(({ brand }) => brand === LIGHT_BRAND.WLED);
  const gone = [...cables, ...devices];
  if (gone.length === 0) return null;
  return { ids: gone.map(({ id }) => id), why: wled && cables.length === 0 ? "oneWled" : "usbOrWled" };
}
