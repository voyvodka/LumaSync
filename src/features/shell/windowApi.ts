/** Bridge to the Tauri window that hosts the calling webview. */
import type { UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

export type { UnlistenFn };

/** Settings → Interface size: the calling webview's own zoom, as a factor (1.25 for 125 %). */
export function setCurrentWebviewZoom(factor: number): Promise<void> {
  return getCurrentWebview().setZoom(factor);
}

export function showCurrentWindow(): Promise<void> {
  return getCurrentWindow().show();
}

export function unminimizeCurrentWindow(): Promise<void> {
  return getCurrentWindow().unminimize();
}

export function focusCurrentWindow(): Promise<void> {
  return getCurrentWindow().setFocus();
}

export function minimizeCurrentWindow(): Promise<void> {
  return getCurrentWindow().minimize();
}

export function toggleMaximizeCurrentWindow(): Promise<void> {
  return getCurrentWindow().toggleMaximize();
}

export function closeCurrentWindow(): Promise<void> {
  return getCurrentWindow().close();
}

export function isCurrentWindowMaximized(): Promise<boolean> {
  return getCurrentWindow().isMaximized();
}

export function onCurrentWindowResized(handler: () => void): Promise<UnlistenFn> {
  return getCurrentWindow().onResized(handler);
}
