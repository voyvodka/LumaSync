import { useEffect } from "react";

import { detectPlatform } from "@/features/shell/windowDragApi";
import { ON_SCREEN_STATUS, type OnScreenResult, type OnScreenSession, type OnScreenStatusCode, type OpenOnScreenPayload } from "@/shared/contracts/onScreen";
import { isWindowVisible, subscribeWindowVisible } from "@/features/shell/windowVisibility";
import { createStore, useStoreSelector } from "@/shared/lib/store";
import { type NoticeVisibility, useExpiringNotice } from "@/shared/lib/useExpiringNotice";

import { openOnScreen } from "../onScreenApi";
import { useOnScreenSession } from "./useOnScreenSession";

/** What a press of the main window can end with that is worth a word. */
const TROUBLES = [
  ON_SCREEN_STATUS.NO_OUTPUT,
  ON_SCREEN_STATUS.NO_LIGHT,
  ON_SCREEN_STATUS.NO_GEOMETRY,
  ON_SCREEN_STATUS.CAPTURE_DENIED,
  ON_SCREEN_STATUS.DISPLAY_NOT_FOUND,
  ON_SCREEN_STATUS.OPEN_FAILED,
  ON_SCREEN_STATUS.RESTORE_FAILED,
] as const satisfies readonly OnScreenStatusCode[];

export type OnScreenTrouble = (typeof TROUBLES)[number];

const NOTICE_MS = 6_000;
/** The window and not the document, which WebView2 keeps "visible" in the tray. */
const MAIN_WINDOW: NoticeVisibility = { isVisible: () => isWindowVisible(), subscribe: (listener) => subscribeWindowVisible(listener) };

interface MainCopy {
  session: OnScreenSession;
  /** The first answer said that nothing keeps a window of ours out of what the lights follow, as on a Windows before
   *  2004. */
  isRefused: boolean;
}

/** The main window's copy; Rust owns the session. */
export const onScreenStore = createStore<MainCopy>({ session: { state: "closed", endedBy: null }, isRefused: false });
const store = onScreenStore;

const listeners = new Set<(trouble: OnScreenTrouble) => void>();

/** An answer that came ahead of its event. */
export function adoptOnScreen(session: OnScreenSession): void {
  store.set({ ...store.get(), session });
}

/** What is set on the screen has the lights or is about to, read as it is now. */
export const isOnScreen = () => store.get().session.state === "open";

export const useIsOnScreen = () => useStoreSelector(store, ({ session }) => session.state === "open");

export const useCanSetOnScreen = () => useStoreSelector(store, ({ isRefused }) => !isRefused && detectPlatform() !== "linux");

export function sayOnScreenTrouble(trouble: OnScreenTrouble): void {
  for (const listener of listeners) listener(trouble);
}

/** Opens it from the main window. What went wrong is said by the shell, whichever page asked. */
export async function setOnScreen(payload: OpenOnScreenPayload): Promise<OnScreenResult> {
  const result = await openOnScreen(payload);
  const { code } = result.status;
  if (code === ON_SCREEN_STATUS.UNSUPPORTED) store.set({ ...store.get(), isRefused: true });
  adoptOnScreen(result.session);
  const trouble = TROUBLES.find((one) => one === code);
  if (trouble) {
    console.warn(`[LumaSync] nothing is set on the screen: ${code}`, result.status.details ?? "");
    sayOnScreenTrouble(trouble);
  }
  return result;
}

/** Follows the session for the whole window, and answers what the last press ended with for as long as that is said.
 *  Mounted once, by the shell. */
export function useFollowOnScreen(): OnScreenTrouble | null {
  const { notice, report } = useExpiringNotice<OnScreenTrouble>(NOTICE_MS, { visibility: MAIN_WINDOW });
  const session = useOnScreenSession();
  useEffect(() => {
    if (session !== null) adoptOnScreen(session);
  }, [session]);
  useEffect(() => {
    listeners.add(report);
    return () => {
      listeners.delete(report);
    };
  }, [report]);
  return notice;
}
