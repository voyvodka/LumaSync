import { isWindowVisible, subscribeWindowVisible } from "@/features/shell/windowVisibility";
import type { UpdaterStatusCode } from "@/shared/contracts/updater";
import { useExpiringNotice, type NoticeVisibility } from "@/shared/lib/useExpiringNotice";

export const UPDATE_CHECK_FAILED_NOTICE_MS = 8_000;

const MAIN_WINDOW: NoticeVisibility = { isVisible: () => isWindowVisible(), subscribe: (l) => subscribeWindowVisible(l) };

/** A fresh object per failure, so the notice queue counts each as a new occurrence. */
export interface UpdateCheckFailure {
  code?: UpdaterStatusCode;
  message: string;
}

export interface UpdateCheckFailedNotice {
  notice: UpdateCheckFailure | null;
  report: (failure: UpdateCheckFailure) => void;
  /** Keeps the notice up with no countdown, while the check it offers runs. */
  hold: () => void;
  clear: () => void;
}

/**
 * Sole writer of the "could not check for updates" notice. The startup check
 * usually finishes with the window still in the tray, so the countdown only
 * runs while the window is on screen — read from Rust, since WebView2 keeps the
 * document "visible" in the tray.
 */
export function useUpdateCheckFailedNotice(): UpdateCheckFailedNotice {
  const { notice, report, hold, clear } = useExpiringNotice<UpdateCheckFailure>(UPDATE_CHECK_FAILED_NOTICE_MS, {
    visibility: MAIN_WINDOW,
  });
  return { notice, report, hold, clear };
}
