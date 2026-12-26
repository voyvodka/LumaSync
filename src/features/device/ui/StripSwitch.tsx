import type { TFunction } from "i18next";

import { Toggle } from "@/shared/ui/Toggle/Toggle";

interface StripSwitchProps {
  on: boolean;
  /** The strip's name, which names the switch. */
  name: string;
  onSwitch: (on: boolean) => Promise<void>;
}

/** The strip's own switch, the same one Lights has: off, LumaSync holds no port of it. */
export function StripSwitch({ on, name, onSwitch }: StripSwitchProps) {
  return <Toggle checked={on} label={name} onChange={(next) => void onSwitch(next)} data-testid="strip-switch" />;
}

/** What the switch does, ahead of what the device says of itself, behind the row's one ⓘ. */
export function switchHint(t: TFunction, device: string | undefined): string {
  return [t("device:strip.hint.switch"), device].filter(Boolean).join(" ");
}
