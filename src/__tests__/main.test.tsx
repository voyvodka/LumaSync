/** The entry point's own wiring: which window's error boundary may bring its window up. */

import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const current = vi.hoisted(() => ({ label: "main" }));
const showAtLaunchMock = vi.hoisted(() => vi.fn<() => Promise<void>>(() => Promise.resolve()));

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: current.label }) }));
vi.mock("@tauri-apps/plugin-log", () => ({
  error: () => Promise.resolve(),
  info: () => Promise.resolve(),
  warn: () => Promise.resolve(),
}));
vi.mock("../features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve({ language: "en" }),
    onSaved: () => () => {},
    isFirstLaunch: () => Promise.resolve(false),
  },
}));
vi.mock("../features/scenes/state/scenesStore", () => ({ hydrateScenes: () => {} }));
vi.mock("../features/shell/launchShow", () => ({ showAtLaunch: showAtLaunchMock }));
vi.mock("../App", () => ({
  default: () => {
    throw new Error("the shell broke on its first render");
  },
}));
vi.mock("../features/light-area/ui/OnScreenApp", () => ({
  OnScreenApp: () => {
    throw new Error("the overlay broke");
  },
}));
const closeOnScreen = vi.hoisted(() => vi.fn<() => Promise<void>>(() => Promise.resolve()));
vi.mock("../features/light-area/onScreenApi", () => ({ closeOnScreen }));

async function start(label: string) {
  current.label = label;
  vi.resetModules();
  document.body.innerHTML = '<div id="root"></div>';
  await import("../main");
  await waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
}

describe("a window whose root breaks on its first render", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    showAtLaunchMock.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the main window, which is created hidden, with the error on it", async () => {
    await start("main");
    expect(showAtLaunchMock).toHaveBeenCalled();
  });

  // It takes every press of the screen it lies over, so it has to go and not only be clear.
  it("ends what is set on the screen, and draws nothing over it", async () => {
    current.label = "on-screen-area-0";
    vi.resetModules();
    document.body.innerHTML = '<div id="root"></div>';
    await import("../main");
    await waitFor(() => expect(closeOnScreen).toHaveBeenCalled());
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(showAtLaunchMock).not.toHaveBeenCalled();
  });
});
