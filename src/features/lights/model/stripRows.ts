import { LIGHT_BRAND, type LightRow } from "@/shared/contracts/lights";

/** The strips and WLED devices among the lights. */
export function stripRows(lights: readonly LightRow[]): LightRow[] {
  return lights.filter(({ brand }) => brand !== LIGHT_BRAND.HUE);
}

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
