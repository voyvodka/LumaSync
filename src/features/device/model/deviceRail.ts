import { ordinalsOf } from "@/features/lights/model/lights";
import lightBrands from "@/shared/contracts/lightBrands.json";
import { LIGHT_BRAND, type FoundLight, type LightRow } from "@/shared/contracts/lights";
import type { DeviceCategory } from "./deviceCategories";

/** One row of the Devices rail: the page it opens is that device's own. */
export type DeviceRailEntry =
  | {
      kind: "strip";
      id: `strip:${string}`;
      light: LightRow;
      /** 1, 2… among strips on the same kind of transport; `null` for the only one. A name that
       *  holds still whether the controller is plugged in or not, until the user gives it one. */
      ordinal: number | null;
    }
  /** The paired bridge. `bridgeName` is `null` until its page has read it; `light` is the area's row. */
  | { kind: "hue"; id: "hue"; bridgeName: string | null; light: LightRow | null }
  /** `plugged`: how many USB devices are there that are no light yet. */
  | { kind: "add"; id: "add"; plugged: number };

export type DeviceRailEntryId = DeviceRailEntry["id"];

export interface DeviceRailInput {
  /** Rust's rows, Hue's among them. */
  lights: readonly LightRow[];
  /** Rust's too. What was found has no row of its own: it stands on the page that adds a light. */
  found: readonly FoundLight[];
  /** `null`: no bridge is paired, as far as the page knows. */
  bridge: { name: string | null } | null;
}

/** The lights the user has, strips and other brands in the order they are stored in and the bridge after them,
 *  then the way to one more. */
export function deviceRailEntries(input: DeviceRailInput): DeviceRailEntry[] {
  // Other brands stand among the strips, whose page they share.
  const rows = input.lights.filter(({ brand }) => brand !== LIGHT_BRAND.HUE);
  const ordinals = ordinalsOf(rows);
  const strips: DeviceRailEntry[] = rows.map((light, index) => ({
    kind: "strip",
    id: `strip:${light.id}`,
    light,
    ordinal: ordinals[index] ?? null,
  }));
  const plugged = input.found.filter((each) => each.lightId === null && isUsbFound(each));
  const light = input.lights.find(({ brand }) => brand === LIGHT_BRAND.HUE) ?? null;
  const hue: DeviceRailEntry[] =
    light === null && input.bridge === null ? [] : [{ kind: "hue", id: "hue", bridgeName: input.bridge?.name ?? null, light }];
  return [...strips, ...hue, { kind: "add", id: "add", plugged: plugged.length }];
}

/** On a cable: neither on the network nor a part or a program of this computer. */
export function isUsbFound({ brands }: Pick<FoundLight, "brands">): boolean {
  return brands.every((brand) => lightBrands[brand].by === "usb");
}

/** The last path segment of a port, for a strip whose controller reports no product name. */
export function shortPortName(portName: string): string {
  return portName.split(/[\\/]/).pop() ?? portName;
}

/** What the shell's notices and deep links call the row. */
export function categoryOfEntry(entry: DeviceRailEntry): DeviceCategory {
  return entry.kind === "strip" ? "strips" : entry.kind;
}

/** Where a deep link lands: the bridge, the strip it names or the first one, and without it the way to one. */
export function entryForCategory(
  entries: readonly DeviceRailEntry[],
  category: DeviceCategory,
  stripId?: string,
): DeviceRailEntryId {
  if (category === "add") return "add";
  if (category === "hue") return entries.some((entry) => entry.kind === "hue") ? "hue" : "add";
  const strips = entries.filter((entry) => entry.kind === "strip");
  return (strips.find((entry) => entry.light.id === stripId) ?? strips[0])?.id ?? "add";
}
