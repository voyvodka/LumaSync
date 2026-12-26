import { LIGHT_BRAND, type LightId, type LightRow } from "@/shared/contracts/lights";

type Switch = Pick<LightRow, "id" | "brand" | "on">;

/**
 * The WLED device that `choice` switched off besides what it named: Rust runs one at a time, so the one that
 * comes on takes the other's place (docs/architecture/device-output.md, "One WLED device at a time"). Read off
 * the list before and after, so the rule itself stands in Rust alone.
 */
export function switchedOffBeside(
  choice: Readonly<Record<LightId, boolean>>,
  before: readonly Switch[],
  after: readonly Switch[],
): LightId | null {
  const isWled = ({ brand }: Switch) => brand === LIGHT_BRAND.WLED;
  const cameOn = after.some((row) => isWled(row) && row.on && choice[row.id] === true);
  const isOff = (id: LightId) => after.some((row) => row.id === id && !row.on);
  const gone = before.find((row) => isWled(row) && row.on && choice[row.id] === undefined && isOff(row.id));
  return cameOn ? (gone?.id ?? null) : null;
}
