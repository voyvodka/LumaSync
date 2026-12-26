import { useEffect } from "react";

import { isWindowVisible, subscribeWindowVisible } from "@/features/shell/windowVisibility";
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";
import { useExpiringNotice, type NoticeVisibility } from "@/shared/lib/useExpiringNotice";

/** As long as it is tried: `forget_light` gives a light half a minute. */
const LIGHT_PUTTING_BACK_NOTICE_MS = 30_000;

const MAIN_WINDOW: NoticeVisibility = { isVisible: () => isWindowVisible(), subscribe: (l) => subscribeWindowVisible(l) };

/** The light of this name was forgotten and still shows ours. */
export const lightPuttingBack: EventBus<string> = createEventBus("lightPuttingBack");

/** The light's own page has gone with it, so the shell says it. */
export function useLightPuttingBackNotice(): string | null {
  const { notice, report } = useExpiringNotice<string>(LIGHT_PUTTING_BACK_NOTICE_MS, { visibility: MAIN_WINDOW });
  useEffect(() => lightPuttingBack.subscribe(report), [report]);
  return notice;
}
