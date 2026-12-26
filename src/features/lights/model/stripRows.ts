import type { SavedStrip } from "@/features/strips/model/placementStrip";
import { LIGHT_BRAND, type LightRow } from "@/shared/contracts/lights";

import { kindOf } from "./lights";

/** A strip or a WLED device, which LED Setup lays out. */
export function isStripRow(row: Pick<LightRow, "brand" | "reason">): boolean {
  const kind = kindOf(row);
  return kind === "usb" || kind === "wled";
}

/** The strips and WLED devices among the lights: those that have a layout and a place in the room. */
export function stripRows(lights: readonly LightRow[]): LightRow[] {
  return lights.filter(isStripRow);
}

/** The same as the room draws them. */
export const savedStripsOf = (lights: readonly LightRow[]): SavedStrip[] =>
  stripRows(lights).map((row) => {
    const portName = portOf(row);
    return { id: row.id, transport: portName === null ? null : { kind: "serial", portName }, ...(row.layout ? { layout: row.layout } : {}), ...(row.tape ? { tape: row.tape } : {}) };
  });

/** A strip the room can draw a run for. */
export type RoomStrip = SavedStrip & { /** Of another brand: LED Setup does not lay it out. */ isBrand?: true };

/** Those, and the lights of other brands, any of which can be a row of zones. */
export const roomStripsOf = (lights: readonly LightRow[]): RoomStrip[] => [
  ...savedStripsOf(lights),
  ...lights.filter((row) => kindOf(row) === "brand").map((row): RoomStrip => ({ id: row.id, transport: null, isBrand: true, ...(row.layout ? { layout: row.layout } : {}), ...(row.tape ? { tape: row.tape } : {}) })),
];

/** The strip a setting that names none applies to, as `primary_strip` picks it in Rust: the first one that is
 *  on by itself, whatever the outputs are, else the first. */
export function primaryStripRow(lights: readonly LightRow[]): LightRow | null {
  const rows = stripRows(lights);
  return rows.find(({ enabled }) => enabled) ?? rows[0] ?? null;
}

/** The port of a strip on a USB cable. */
export function portOf({ brand, address }: Pick<LightRow, "brand" | "address">): string | null {
  return brand === LIGHT_BRAND.LUMASYNC || brand === LIGHT_BRAND.ADALIGHT ? address : null;
}
