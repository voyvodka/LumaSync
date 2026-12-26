// A strip that was just added has no LED layout. The first connect used to switch the window to
// LED Setup, so the user never saw the chip type and colour order on the page
// they connected from. It now leaves them there and says what comes next.

import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { CALIBRATION, bootDone, env, loadShellStateMock, publish, resetAppHarness } from "./support/appHarness";

// Every App.*.test.tsx registers the same mocks (./support/appHarness.tsx).
vi.mock("react-i18next", async () => (await import("./support/appHarness")).mockReactI18next);
vi.mock("@tauri-apps/api/core", async () => (await import("./support/appHarness")).mockTauriCore);
vi.mock("@tauri-apps/api/window", async () => (await import("./support/appHarness")).mockTauriWindow);
vi.mock("../features/tray/trayController", async () => (await import("./support/appHarness")).mockTrayController);
vi.mock("../features/tray/trayApi", async () => (await import("./support/appHarness")).mockTrayApi);
vi.mock("../features/updater/useAutoUpdater", async () => (await import("./support/appHarness")).mockAutoUpdater);
vi.mock("../features/persistence/windowShellState", async () => (await import("./support/appHarness")).mockWindowShellState);
vi.mock("../features/shell/windowLifecycle", async () => (await import("./support/appHarness")).mockWindowLifecycle);
vi.mock("../features/device/useSerialPorts", async () => (await import("./support/appHarness")).mockSerialPorts);
vi.mock("../features/mode/state/modeGuard", async () => (await import("./support/appHarness")).mockModeGuard);
vi.mock("../features/mode/modeApi", async () => (await import("./support/appHarness")).mockModeApi);
vi.mock("../features/mode/lightingRuntimeEventsApi", async () => (await import("./support/appHarness")).mockLightingRuntimeEvents);
vi.mock("../features/telemetry/runtimeHealthEventsApi", async () => (await import("./support/appHarness")).mockRuntimeHealthEvents);
vi.mock("../features/settings/SettingsLayout", async () => (await import("./support/appHarness")).mockSettingsLayout);
vi.mock("../features/hue/hueHealthApi", async () => (await import("../features/hue/__tests__/fakeHueHealth")).fakeHueHealthApi);

import App from "../App";
import { lightAdded } from "../features/lights/state/lightAdded";
import { __resetHueHealthStoreForTests } from "../features/hue/state/hueHealthStore";
import { resetHealth } from "../features/hue/__tests__/fakeHueHealth";

beforeEach(() => {
  vi.clearAllMocks();
  __resetHueHealthStoreForTests();
  resetHealth();
  resetAppHarness();
  // A reload restores the last section; a cold launch always opens Lights.
  sessionStorage.setItem("lumasync_session", "1");
});

async function connectOnDevices(savedLayout: boolean, { byUser = true } = {}) {
  env.isConnected = false;
  loadShellStateMock.mockResolvedValue({
    lastSection: "devices",
    uiMode: "full",
    hasCompletedOnboarding: true,
    ...(savedLayout ? { ledCalibration: CALIBRATION } : {}),
  });
  render(<App />);
  await bootDone();
  expect(screen.getByTestId("active-section")).toHaveTextContent("devices");

  env.isConnected = true;
  // An add on Devices is announced; a strip Rust brings back only shows as connected.
  if (byUser) act(() => lightAdded.emit({ id: "strip-1", before: [] }));
  publish({});
}

it("stays on Devices after a strip was added and points at LED Setup instead", async () => {
  await connectOnDevices(false);

  expect(await screen.findByTestId("led-setup-next-notice")).toBeInTheDocument();
  expect(screen.getByTestId("active-section")).toHaveTextContent("devices");
});

// A user without a layout was nudged on every launch.
it("says nothing when the strip reconnected on its own at launch", async () => {
  await connectOnDevices(false, { byUser: false });

  await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("devices"));
  expect(screen.queryByTestId("led-setup-next-notice")).toBeNull();
});

it("says nothing when a layout is already saved", async () => {
  await connectOnDevices(true);

  await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("devices"));
  expect(screen.queryByTestId("led-setup-next-notice")).toBeNull();
});
