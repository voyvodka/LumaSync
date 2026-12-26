import { useEffect } from "react";

import { isWindowVisible, subscribeWindowVisible } from "@/features/shell/windowVisibility";
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";
import { useExpiringNotice, type NoticeVisibility } from "@/shared/lib/useExpiringNotice";

const LIGHT_PUTTING_BACK_NOTICE_MS = 8_000;

const MAIN_WINDOW: NoticeVisibility = { isVisible: () => isWindowVisible(), subscribe: (l) => subscribeWindowVisible(l) };

/** A light was forgotten and still shows ours. */
export const lightPuttingBack: EventBus<true> = createEventBus("lightPuttingBack");

/** The light's own page has gone with it, so the shell says it. */
export function useLightPuttingBackNotice(): boolean {
  const { notice, report } = useExpiringNotice<true>(LIGHT_PUTTING_BACK_NOTICE_MS, { visibility: MAIN_WINDOW });
  useEffect(() => lightPuttingBack.subscribe(report), [report]);
  return notice !== null;
}
