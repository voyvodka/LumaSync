import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CloseToTray, ShellState } from "@/shared/contracts/shell";

const listenMock = vi.hoisted(() =>
  vi.fn<(event: string, handler: (event: { payload: CloseToTray }) => unknown) => Promise<() => void>>(() =>
    Promise.resolve(() => {}),
  ),
);
const stored = vi.hoisted(() => ({ state: {} as Partial<ShellState> }));
const saveMock = vi.hoisted(() => vi.fn<(patch: Partial<ShellState>) => Promise<void>>(() => Promise.resolve()));

vi.mock("@tauri-apps/api/event", () => ({ listen: listenMock }));
vi.mock("../launchApi", () => ({ readLaunchPlace: () => Promise.resolve("window") }));
vi.mock("../windowGeometry", () => ({
  persistWindowState: () => Promise.resolve(),
  restoreWindowState: () => Promise.resolve(),
  schedulePersistWindowState: () => {},
}));
vi.mock("@/features/persistence/windowShellState", () => ({
  loadShellState: () => Promise.resolve(stored.state),
  saveShellState: (patch: Partial<ShellState>) => saveMock(patch),
}));

import { initCloseToTrayHint, type TrayHintCallback } from "../windowLifecycle";

async function closeToTray() {
  const handler = listenMock.mock.calls[listenMock.mock.calls.length - 1]?.[1];
  handler?.({ payload: { to: "taskbar" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("the one-time tray hint", () => {
  beforeEach(() => {
    listenMock.mockClear();
    saveMock.mockClear();
  });

  // It is a notification: with them off it cannot show, and marking it shown meant it never would.
  it("waits for a close with notifications on, then shows once", async () => {
    const onFirstClose = vi.fn<TrayHintCallback>(() => Promise.resolve(true));
    await initCloseToTrayHint(onFirstClose);

    stored.state = { notifications: "off" };
    await closeToTray();
    expect(onFirstClose).not.toHaveBeenCalled();
    expect(saveMock).not.toHaveBeenCalledWith({ trayHintShown: true });

    stored.state = { notifications: "on" };
    await closeToTray();
    expect(onFirstClose).toHaveBeenCalledTimes(1);
    expect(onFirstClose).toHaveBeenCalledWith({ to: "taskbar" });
    expect(saveMock).toHaveBeenCalledWith({ trayHintShown: true });
  });

  // It was marked shown before it was sent, so a refused one was never tried again.
  it("tries again at the next close while the system has not shown it", async () => {
    stored.state = {};
    let shown = false;
    const onFirstClose = vi.fn<TrayHintCallback>(() => Promise.resolve(shown));
    await initCloseToTrayHint(onFirstClose);

    await closeToTray();
    expect(onFirstClose).toHaveBeenCalledTimes(1);
    expect(saveMock).not.toHaveBeenCalled();

    shown = true;
    await closeToTray();
    expect(onFirstClose).toHaveBeenCalledTimes(2);
    expect(saveMock).toHaveBeenCalledWith({ trayHintShown: true });
  });
});
