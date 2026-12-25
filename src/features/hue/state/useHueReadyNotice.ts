import { useEffect } from "react";

import { LIGHT_STATE } from "@/features/lights/model/lightState";
import type { Light } from "@/features/lights/model/lights";
import { isWindowVisible, subscribeWindowVisible } from "@/features/shell/windowVisibility";
import { HUE_LEFT_OUT_REASON, type HueLeftOutReason } from "@/shared/contracts/lighting";
import { useExpiringNotice, type NoticeVisibility } from "@/shared/lib/useExpiringNotice";
import { useLateFlag } from "@/shared/lib/useHeldFlag";

/** Same length as the strip's that came back with USB off. */
const HUE_READY_NOTICE_MS = 8_000;

/** A launch takes a bridge that answers back by itself, in the moment before this. */
const JOINS_BY_ITSELF_MS = 1_000;

const MAIN_WINDOW: NoticeVisibility = { isVisible: () => isWindowVisible(), subscribe: (l) => subscribeWindowVisible(l) };

export interface HueReadyInput {
  lights: readonly Light[];
  /** Why the running mode goes on without Hue; `null` with none running. */
  leftOut: HueLeftOutReason | null;
  /** A change to what runs is on its way. */
  changing: boolean;
}

/** The bridge a mode went on without answers again: nothing puts Hue back, so the user is asked, once. */
export function useHueReadyNotice({ lights, leftOut, changing }: HueReadyInput): boolean {
  const back =
    leftOut === HUE_LEFT_OUT_REASON.UNREACHABLE &&
    !changing &&
    lights.some((light) => light.kind === "hue" && light.state === LIGHT_STATE.READY);
  const due = useLateFlag(back, JOINS_BY_ITSELF_MS);
  const { notice, set } = useExpiringNotice<true>(HUE_READY_NOTICE_MS, { visibility: MAIN_WINDOW });
  useEffect(() => set(due || null), [due, set]);
  return notice !== null;
}
