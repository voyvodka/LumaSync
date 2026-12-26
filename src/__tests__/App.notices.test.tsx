// Where the shell's notice slot sits: a row of its own above the layout, and
// inert under the update prompt.

import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { env, hueStream, loadShellStateMock, nextApplyRuns, PAIRED, publish, resetAppHarness, syncLights } from "./support/appHarness";

// Every App.*.test.tsx registers the same mocks; see ./support/appHarness.tsx.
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

import type { LightRow } from "@/shared/contracts/lights";
import { brandRow, hueRow, lightsNow, stripRow } from "@/test/lights";

import App from "../App";
import { __resetHueHealthStoreForTests } from "../features/hue/state/hueHealthStore";
import { publishHealth, resetHealth, setHealth } from "../features/hue/__tests__/fakeHueHealth";

beforeEach(() => {
  vi.clearAllMocks();
  // Module-level store: without this a prior test's snapshot leaks into the next one.
  __resetHueHealthStoreForTests();
  resetHealth();
  resetAppHarness();
});

// A forgotten WLED device leaves its layout behind. The user went on with Hue alone, and each launch told
// them of a strip with no controller.
it("tells nobody of a strip that has no device, on Lights or beside another page", async () => {
  env.isConnected = false;
  loadShellStateMock.mockResolvedValue({ lastSection: "lights", uiMode: "full", hasCompletedOnboarding: true, ...PAIRED, lastOutputTargets: ["hue"] });
  setHealth(hueStream("Running"));
  nextApplyRuns({ mode: { kind: "ambilight", targets: ["hue"] }, active: true, activeTargets: ["hue"], selectedTargets: ["hue"] });
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("light-state-hue")).toHaveTextContent("lit"));
  const says = (...lights: LightRow[]) => act(() => void env.lights?.ingest(lightsNow(...lights)));
  const left = stripRow("noController", { id: "left", brand: null, address: null, on: false });

  says(left, hueRow("lit"));
  expect(screen.queryByTestId("light-state-left")).toBeNull();
  act(() => screen.getByTestId("section-tab-system").click());
  await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("system"));
  // A fault that is one comes up, and by then the strip has had as long.
  says(left, hueRow("repair"));
  await screen.findByTestId("light-fault-notice", {}, { timeout: 3000 });
  expect(screen.getAllByTestId("light-fault-notice").map((notice) => notice.dataset.light)).toEqual(["hue"]);
});

// A light this build does not drive is in trouble for good, so the moment every fault is given had long passed.
it("gives a strip that goes its moment beside a light it does not drive", async () => {
  env.isConnected = false;
  loadShellStateMock.mockResolvedValue({ lastSection: "system", uiMode: "full", hasCompletedOnboarding: true, lastOutputTargets: ["usb"] });
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("system"));
  const says = (...lights: LightRow[]) => act(() => void env.lights?.ingest(lightsNow(...lights)));
  const wait = vi.spyOn(globalThis, "setTimeout");
  const waits = () => wait.mock.calls.filter(([, ms]) => ms === 800).length;
  says(stripRow("lit"), brandRow());
  expect(waits()).toBe(0);
  says(stripRow("notConnected"), brandRow());
  expect(screen.queryByTestId("light-fault-notice")).toBeNull();
  expect(waits()).toBe(1);
  const notice = await screen.findByTestId("light-fault-notice", {}, { timeout: 3000 });
  expect(notice).toHaveAttribute("data-light", "strip-1");
  wait.mockRestore();
});

// Hue refused the key in the middle of a run: Settings and Room showed nothing at all.
it("says a Hue whose running stream has failed on the pages without the lights", async () => {
  env.isConnected = false;
  loadShellStateMock.mockResolvedValue({ lastSection: "lights", uiMode: "full", hasCompletedOnboarding: true, ...PAIRED, lastOutputTargets: ["hue"] });
  setHealth(hueStream("Running"));
  nextApplyRuns({
    mode: { kind: "ambilight", targets: ["hue"] },
    active: true,
    activeTargets: ["hue"],
    selectedTargets: ["hue"],
  });
  render(<App />);
  await waitFor(() => expect(screen.getByTestId("light-state-hue")).toHaveTextContent("lit"));
  act(() => screen.getByTestId("section-tab-system").click());
  await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("system"));

  env.hueWay = "repair";
  syncLights();
  act(() => void publishHealth({ ...hueStream("Failed"), bridge: { verdict: "credentialRejected" } }));
  const notice = await screen.findByTestId("light-fault-notice", {}, { timeout: 3000 });
  expect(notice).toHaveAttribute("data-light", "hue");

  // On its own page and on Lights the light says it itself.
  act(() => screen.getByRole("button", { name: /shell:notices\.actions\.devices/ }).click());
  await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("devices"));
  expect(screen.getByTestId("device-category")).toHaveTextContent("hue");
  act(() => screen.getByTestId("section-tab-lights").click());
  await waitFor(() => expect(screen.queryByTestId("light-fault-notice")).toBeNull());
});

// No layout engine here, so only the structure is assertable, not the heights
// it decides — as a block column the banner clipped 162 px at 320×480.
// The toasts were z-50 like the modal and later in the DOM, so they drew
// over it, outside its focus trap.
it.each(["compact", "full"] as const)(
  "keeps the notices under the update prompt, inert and silent, in %s",
  async (uiMode) => {
    env.isConnected = false;
    loadShellStateMock.mockResolvedValue({ lastSection: "general", uiMode });
    env.updaterState = {
      status: "available",
      update: { version: "9.9.9", currentVersion: "1.0.0", body: null, date: null },
    };

    render(<App />);

    const dialog = await screen.findByRole("dialog");
    // One both windows have a line for: compact says "nothing to light" on its stage.
    publish({ usbHeldOutReason: "portRefused" });
    await waitFor(() => {
      expect(screen.getByTestId("shell-notice-slot").getAttribute("data-queue")).not.toBe("");
    });
    const slot = screen.getByTestId("shell-notice-slot");
    expect(slot).toHaveAttribute("inert");
    expect(dialog.contains(slot)).toBe(false);
    // Later in the document, so it paints above at any equal z-index.
    expect(slot.compareDocumentPosition(dialog) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("shell-notice-announcer")).toBeEmptyDOMElement();
  },
);

// Full used to float its notices bottom right, over the page; both modes now
// give the slot a row of its own above the layout.
it.each(["compact", "full"] as const)("gives the %s notice slot its own row instead of letting it push the layout out", async (uiMode) => {
  // A fresh install: no guard is ever met and nothing is reachable, so the
  // slot mounts and stays.
  env.isConnected = false;
  loadShellStateMock.mockResolvedValue({ lastSection: "lights", uiMode });

  render(<App />);
  await waitFor(() => expect(screen.getByTestId("ui-mode")).toHaveTextContent(uiMode));
  publish({ usbHeldOutReason: "portRefused" });

  await waitFor(() => {
    expect(screen.queryByTestId("shell-notice-slot")).not.toBeNull();
  });

  const noticeSlot = screen.getByTestId("shell-notice-slot");
  expect(noticeSlot).toBeInTheDocument();
  expect(noticeSlot).toHaveAttribute("data-variant", uiMode);

  // The slot's row is its Reveal, which grows it in and out of that column.
  const row = noticeSlot.closest("[data-reveal]")!;
  const slot = row.parentElement!;
  expect(slot.className).toContain("flex");
  expect(slot.className).toContain("flex-col");

  // The layout sits in a sibling box that may shrink; `min-h-0` is what lets
  // it, since a flex item's auto minimum would otherwise pin it to content.
  const layoutBox = screen.getByTestId("active-mode").closest("div")!.parentElement!;
  expect(layoutBox.parentElement).toBe(slot);
  expect(layoutBox.className).toContain("flex-1");
  expect(layoutBox.className).toContain("min-h-0");
});
