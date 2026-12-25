import { bridgeDisplayName } from "@/features/hue/model/bridgeIdentity";
import type { HueBridgeSummary } from "@/shared/contracts/hue";
import { ordinalsOf } from "@/features/lights/model/lights";
import { portOf, stripRows } from "@/features/lights/model/stripRows";
import { LIGHT_BRAND, type LightRow } from "@/shared/contracts/lights";
import type { DevicePort } from "../types";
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
  /** A supported port plugged in that no strip is bound to yet. */
  | { kind: "port"; id: `port:${string}`; port: DevicePort }
  /** A bridge found on the network and not paired. `sameNameAs` another found one: name it by address. */
  | { kind: "bridge"; id: `bridge:${string}`; bridge: HueBridgeSummary; sameNameAsAnother: boolean }
  /** `light` is the area's row; `null` before a bridge is paired. */
  | { kind: "hue"; id: "hue"; bridgeName: string | null; light: LightRow | null }
  | { kind: "add"; id: "add" };

export type DeviceRailEntryId = DeviceRailEntry["id"];

export interface DeviceRailInput {
  /** Rust's rows, Hue's among them. */
  lights: readonly LightRow[];
  ports: readonly DevicePort[];
  /** `bridgeName` is the paired bridge's; `found` every bridge discovery answered with. */
  hue: { bridgeName: string | null; pairedBridgeId: string | null; found: readonly HueBridgeSummary[] };
}

/** Strips (the order they are stored in) and "add a strip", the bridge, then what was found and not
 *  added — ports plugged in, bridges on the network. Those come and go with a cable or a scan, so they
 *  sit last: a row arriving never moves one above it. */
export function deviceRailEntries(input: DeviceRailInput): DeviceRailEntry[] {
  const rows = stripRows(input.lights);
  const bound = new Set(rows.map(portOf));
  const ordinals = ordinalsOf(rows);
  const strips: DeviceRailEntry[] = rows.map((light, index) => ({
    kind: "strip",
    id: `strip:${light.id}`,
    light,
    ordinal: ordinals[index] ?? null,
  }));
  const found: DeviceRailEntry[] = input.ports
    .filter((port) => port.isSupported && !bound.has(port.portName))
    .map((port) => ({ kind: "port", id: `port:${port.portName}`, port }));
  const unpaired = input.hue.found.filter((bridge) => bridge.id !== input.hue.pairedBridgeId);
  const bridges: DeviceRailEntry[] = unpaired.map((bridge) => ({
    kind: "bridge",
    id: `bridge:${bridge.id}`,
    bridge,
    sameNameAsAnother: unpaired.some(
      (other) => other.id !== bridge.id && bridgeDisplayName(other.name) === bridgeDisplayName(bridge.name),
    ),
  }));
  return [
    ...strips,
    { kind: "add", id: "add" },
    { kind: "hue", id: "hue", bridgeName: input.hue.bridgeName, light: input.lights.find(({ brand }) => brand === LIGHT_BRAND.HUE) ?? null },
    ...found,
    ...bridges,
  ];
}

/** The last path segment of a port, for a strip whose controller reports no product name. */
export function shortPortName(portName: string): string {
  return portName.split(/[\\/]/).pop() ?? portName;
}

/** What the shell's notices and deep links call the row: the Hue row, or anything strip-shaped. */
export function categoryOfEntry(entry: DeviceRailEntry): DeviceCategory {
  return entry.kind === "hue" || entry.kind === "bridge" ? "hue" : "strips";
}

/** Where a deep link lands: the bridge, the strip it names, or the first strip (else "add a strip"). */
export function entryForCategory(
  entries: readonly DeviceRailEntry[],
  category: DeviceCategory,
  stripId?: string,
): DeviceRailEntryId {
  if (category === "hue") return "hue";
  const strips = entries.filter((entry) => entry.kind === "strip");
  return (strips.find((entry) => entry.light.id === stripId) ?? strips[0])?.id ?? "add";
}
