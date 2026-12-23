import { isWindowVisible, subscribeWindowVisible } from "@/features/shell/windowVisibility";
import { useExpiringNotice, type NoticeVisibility } from "@/shared/lib/useExpiringNotice";

import type { PreviewOpenFailure } from "../previewOpenFailure";

export const PREVIEW_OPEN_NOTICE_MS = 6_000;

const MAIN_WINDOW: NoticeVisibility = { isVisible: () => isWindowVisible(), subscribe: (l) => subscribeWindowVisible(l) };

export interface PreviewOpenNotice {
  notice: PreviewOpenFailure | null;
  report: (failure: PreviewOpenFailure) => void;
}

/**
 * Sole writer of the "LED preview did not open" toast. The tray action that
 * raises it usually fires with the main window hidden, so the countdown only
 * runs while the window is on screen — otherwise the toast would expire
 * before anyone could read it. The window, not the document: WebView2 keeps
 * the document "visible" in the tray.
 */
export function usePreviewOpenNotice(): PreviewOpenNotice {
  const { notice, report } = useExpiringNotice<PreviewOpenFailure>(PREVIEW_OPEN_NOTICE_MS, {
    visibility: MAIN_WINDOW,
  });
  return { notice, report };
}
