import type { SerialBaud } from "@/shared/contracts/device";
import type { StripHardware } from "@/shared/contracts/strips";

export interface StripSpeedRowProps {
  hardware: StripHardware;
  connected: boolean;
  /** The lights are using the strip, so its port cannot be opened to listen. */
  inUse: boolean;
  checking: boolean;
  onChange: (patch: Pick<StripHardware, "serialBaud">) => void;
  /** Listens for the board at this speed; the health row shows what came of it. */
  onCheck: (baudRate: SerialBaud) => void;
}

/** The speed the strip's port runs at. Nothing to choose yet, so there is no row. */
export function StripSpeedRow(_props: StripSpeedRowProps) {
  return null;
}
