import type { StripHardware } from "@/shared/contracts/strips";

export interface StripWhiteRowProps {
  hardware: StripHardware;
  onChange: (patch: Pick<StripHardware, "whiteTone">) => void;
}

/** The colour of the strip's white LEDs. Nothing to choose yet, so there is no row. */
export function StripWhiteRow(_props: StripWhiteRowProps) {
  return null;
}
