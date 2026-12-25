import { LIGHT_BRAND, type LightId, type LightRow } from "@/shared/contracts/lights";

/** Lights that went off because another one came on, and why the two do not go together. */
export interface SwitchedOff {
  ids: readonly LightId[];
  /** `usbOrWled`: cables and a WLED device. `oneWled`: one device in another's place. */
  why: "usbOrWled" | "oneWled";
}

type Switch = Pick<LightRow, "id" | "brand" | "on">;

/**
 * What `choice` switched off besides what it named: Rust runs cables or one WLED device, so the light that
 * comes on switches the other kind off (docs/architecture/device-output.md, "One kind at a time"). Read off
 * the list before and after, so the rule itself stands in Rust alone.
 */
export function switchedOffBeside(
  choice: Readonly<Record<LightId, boolean>>,
  before: readonly Switch[],
  after: readonly Switch[],
): SwitchedOff | null {
  const isOff = (id: LightId) => after.some((row) => row.id === id && !row.on);
  const gone = before.filter(({ id, brand, on }) => on && brand !== LIGHT_BRAND.HUE && choice[id] === undefined && isOff(id));
  if (gone.length === 0) return null;
  const cameOn = after.some(({ id, brand, on }) => on && choice[id] === true && brand === LIGHT_BRAND.WLED);
  const oneWled = cameOn && gone.every(({ brand }) => brand === LIGHT_BRAND.WLED);
  return { ids: gone.map(({ id }) => id), why: oneWled ? "oneWled" : "usbOrWled" };
}
