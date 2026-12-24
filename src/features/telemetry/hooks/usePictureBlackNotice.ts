import { useEffect } from "react";

import { isWindowVisible, subscribeWindowVisible } from "@/features/shell/windowVisibility";
import type { RuntimeHealth } from "@/shared/contracts/telemetry";
import { useExpiringNotice, type NoticeVisibility } from "@/shared/lib/useExpiringNotice";

import { useRuntimeHealth } from "../runtimeHealthSource";

export const PICTURE_BLACK_NOTICE_MS = 12_000;

const MAIN_WINDOW: NoticeVisibility = { isVisible: () => isWindowVisible(), subscribe: (l) => subscribeWindowVisible(l) };

const selectPictureBlack = (health: RuntimeHealth) => health.pictureBlack;

/** Said once each time the app runs, whatever becomes of the window. */
let told = false;

/**
 * The screen read as black while something played. The user is watching that film: by the time they open
 * this window the picture is back, so it is news and no condition, kept until it has been on screen.
 */
export function usePictureBlackNotice(): boolean {
  const black = useRuntimeHealth(selectPictureBlack);
  const { notice, set } = useExpiringNotice<true>(PICTURE_BLACK_NOTICE_MS, { visibility: MAIN_WINDOW });
  useEffect(() => {
    if (!black || told) return;
    told = true;
    set(true);
  }, [black, set]);
  return notice !== null;
}

/** Test-only: the app starts anew. */
export function __resetPictureBlackForTests(): void {
  told = false;
}
