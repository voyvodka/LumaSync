import type { ReactNode } from "react";
// Which sections a shell change re-renders. Every section is a counting stub;
// the layout, its panels and the four stores are real, so a count that moves
// is a render the stores or the memo boundaries let through.

import { act, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SECTION_IDS, type SectionId } from "@/shared/contracts/shell";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import type { Light } from "@/features/lights/model/lights";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { hueLight, lightsNow, stripRow } from "@/test/lights";
import { DEFAULT_LIGHTS, renderWithShellStores } from "@/test/shellProviders";

const renders: Record<string, number> = {};
const count = (name: string) => {
  renders[name] = (renders[name] ?? 0) + 1;
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => Promise.resolve({}), save: () => Promise.resolve(), onSaved: () => () => {} },
}));

vi.mock("@/features/lights/ui/LightsPage", () => ({
  LightsPage: ({ mode, lights }: { mode: LightingModeConfig; lights: readonly Light[] }) => {
    count("lights");
    return (
      <>
        <p data-testid="lights-mode">{mode.kind}</p>
        <p data-testid="lights-states">{lights.map((light) => light.state).join(",")}</p>
      </>
    );
  },
}));

const diagnostics = vi.hoisted(() => ({ read: null as null | (() => string) }));
vi.mock("../ui/SettingsPage", () => ({
  SettingsPage: ({ isCheckingForUpdates, readDiagnostics }: { isCheckingForUpdates: boolean; readDiagnostics?: () => string }) => {
    count("system");
    diagnostics.read = readDiagnostics ?? null;
    return <p data-testid="system-checking">{String(isCheckingForUpdates)}</p>;
  },
}));

vi.mock("@/features/device/ui/DevicesPage", () => ({
  DevicesPage: ({
    categoryRequest,
    ledSetup,
    renderLedSetup,
  }: {
    categoryRequest: { category: string } | null;
    ledSetup?: { stripId: string | null } | null;
    renderLedSetup?: (target: { strip: null; name: string; primary: boolean; port: null }) => ReactNode;
  }) => {
    count("devices");
    return (
      <>
        <p data-testid="devices-category">{categoryRequest?.category ?? ""}</p>
        {ledSetup ? renderLedSetup?.({ strip: null, name: "Strip", primary: true, port: null }) : null}
      </>
    );
  },
}));

const setup = vi.hoisted(() => ({ onInHand: null as null | ((inHand: boolean) => void) }));
vi.mock("@/features/setup/ui/SetupPage", () => ({
  SetupPage: ({ onInHand }: { onInHand: (inHand: boolean) => void }) => {
    setup.onInHand = onInHand;
    return <p data-testid="setup" />;
  },
}));

vi.mock("@/features/room-map/ui/RoomMapSurface", () => ({
  RoomMapSurface: () => {
    count("roomMap");
    return <p data-testid="room-map" />;
  },
}));

// It reads the displays through IPC; the render counts here are about the shell's stores.
vi.mock("@/features/calibration/state/useCapturedDisplays", () => ({
  useCapturedDisplayName: () => null,
  useCapturedDisplays: () => null,
  useChooseCapturedDisplay: () => () => {},
}));

vi.mock("@/features/calibration/ui/CalibrationPage", () => ({
  CalibrationPage: () => {
    count("calibration");
    return <p data-testid="calibration" />;
  },
}));

// One per CompactLayout render, so it counts the compact layout.
vi.mock("@/features/mode/ui/ModeStrip", () => ({
  ModeStrip: ({ isDisabled, busy }: { isDisabled?: (kind: string) => boolean; busy?: boolean }) => {
    count("compactModeStrip");
    return (
      <div aria-busy={busy || undefined}>
        <button type="button" data-testid="mode-button-off" disabled={isDisabled?.("off")} />
      </div>
    );
  },
}));

import { SettingsLayout } from "../SettingsLayout";

const TESTID: Record<Exclude<SectionId, "lights">, string> = {
  [SECTION_IDS.SYSTEM]: "system-checking",
  [SECTION_IDS.DEVICES]: "devices-category",
  [SECTION_IDS.ROOM_MAP]: "room-map",
};

const NAME: Record<Exclude<SectionId, "lights">, string> = {
  [SECTION_IDS.SYSTEM]: "system",
  [SECTION_IDS.DEVICES]: "devices",
  [SECTION_IDS.ROOM_MAP]: "roomMap",
};

async function renderFull(activeSection: SectionId) {
  const shell = renderWithShellStores(<SettingsLayout />, {
    navigation: { uiMode: "full", activeSection },
    lighting: { localSink: { transport: "serial", id: "/dev/cu.test" } },
  });
  // The full-only sections are lazy chunks; wait for the section itself.
  if (activeSection !== SECTION_IDS.LIGHTS) await screen.findByTestId(TESTID[activeSection]);
  return shell;
}

const DOWNLOADING = (progress: number) => ({
  state: {
    status: "downloading" as const,
    update: { version: "9.9.9", currentVersion: "1.0.0", body: null, date: null },
    progress,
    downloadedBytes: progress,
    totalBytes: 100,
    bytesPerSecond: 1,
    etaSeconds: null,
  },
  isModalOpen: true,
  checkFailedNotice: null,
  upToDateAt: null,
  checkedAt: null,
});

describe("SettingsLayout render boundaries", () => {
  beforeEach(() => {
    for (const key of Object.keys(renders)) delete renders[key];
  });

  // The first light joins the list before its bridge's area is chosen or its strip has a layout.
  it("shows the list that adds a light in the place of Lights without one, until that is done", async () => {
    lightsStore.ingest(lightsNow());
    const shell = renderWithShellStores(<SettingsLayout />, { navigation: { uiMode: "full", activeSection: SECTION_IDS.LIGHTS }, lights: [] });
    expect(await screen.findByTestId("setup")).toBeInTheDocument();
    expect(screen.queryByTestId("lights-mode")).toBeNull();
    act(() => setup.onInHand!(true));
    act(() => shell.setLights(DEFAULT_LIGHTS));
    expect(screen.getByTestId("setup")).toBeInTheDocument();
    act(() => setup.onInHand!(false));
    expect(screen.getByTestId("lights-mode")).toBeInTheDocument();
  });

  it("re-renders the Lights page for a runtime revision", async () => {
    const shell = await renderFull(SECTION_IDS.LIGHTS);
    const before = renders.lights;

    shell.setLighting({ lightingMode: { kind: "ambilight" }, isModeTransitioning: true });

    expect(screen.getByTestId("lights-mode")).toHaveTextContent("ambilight");
    expect(renders.lights).toBe(before + 1);
  });

  it.each([SECTION_IDS.SYSTEM, SECTION_IDS.DEVICES, SECTION_IDS.ROOM_MAP] as const)(
    "does not re-render %s for a runtime revision it does not show",
    async (section) => {
      const shell = await renderFull(section);
      const before = renders[NAME[section]];

      shell.setLighting({ lightingMode: { kind: "solid" }, isModeTransitioning: true });
      shell.setLighting({ isModeTransitioning: false });

      expect(renders[NAME[section]]).toBe(before);
    },
  );

  it("does not re-render LED Setup, open over Devices, for a runtime revision", async () => {
    const shell = renderWithShellStores(<SettingsLayout />, {
      navigation: { uiMode: "full", activeSection: SECTION_IDS.DEVICES, ledSetup: { stripId: null } },
      lighting: { localSink: { transport: "serial", id: "/dev/cu.test" } },
    });
    await screen.findByTestId("calibration");
    const before = renders.calibration;

    shell.setLighting({ lightingMode: { kind: "solid" }, isModeTransitioning: true });
    shell.setLighting({ isModeTransitioning: false });

    expect(renders.calibration).toBe(before);
  });

  it.each([SECTION_IDS.LIGHTS, SECTION_IDS.SYSTEM] as const)(
    "does not re-render %s for a download's progress",
    async (section) => {
      const shell = await renderFull(section);
      const name = section === SECTION_IDS.LIGHTS ? "lights" : "system";
      const before = renders[name];

      act(() => shell.updater.set(DOWNLOADING(10)));
      act(() => shell.updater.set(DOWNLOADING(20)));

      expect(renders[name]).toBe(before);
    },
  );

  it("re-renders System when a check starts, which it does show", async () => {
    const shell = await renderFull(SECTION_IDS.SYSTEM);

    act(() => shell.updater.set({ ...shell.updater.get(), state: { status: "checking" } }));

    expect(screen.getByTestId("system-checking")).toHaveTextContent("true");
  });

  // System reads only whether a Hue session exists (its telemetry polls for
  // one), so a stream going from live to retrying is nothing it shows.
  it.each([
    [SECTION_IDS.SYSTEM, { streaming: true }, { streaming: false, reconnecting: true }],
    // The room map blinks a light in a running stream too, so it reads nothing of one.
    [SECTION_IDS.ROOM_MAP, {}, { streaming: true }],
    [SECTION_IDS.ROOM_MAP, {}, { reconnecting: true }],
  ] as const)(
    "does not re-render %s for a Hue status change it does not show",
    async (section, start, change) => {
      const shell = await renderFull(section);
      shell.setHue(start);
      const before = renders[NAME[section]];

      shell.setHue(change);

      expect(renders[NAME[section]]).toBe(before);
    },
  );

  // A copy for a bug report says what is true at the press, without the panel subscribing to it.
  it("reads the diagnostics at the press, and does not re-render Settings for them", async () => {
    const shell = await renderFull(SECTION_IDS.SYSTEM);
    const before = renders.system;

    act(() => {
      shell.setLighting({ lightingMode: { kind: "solid" } });
    });
    // Reachable but not streaming: nothing the panel draws (it shows only an active session).
    shell.setHue({ configured: true, reachable: true });

    expect(renders.system).toBe(before);
    const text = diagnostics.read?.() ?? "";
    expect(text).toContain("Mode: solid · lights: usb lit, hue lit");
    expect(text).toContain("Hue: reachable, idle");
  });

  it("says in the diagnostics how long the strip is that its layout is of", async () => {
    const counts = { top: 34, right: 18, bottom: 34, left: 18 };
    const layout = { counts, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "vivid", startAnchor: "top-start", direction: "cw", totalLeds: 104 } as const;
    const beside = stripRow("lit", { id: "beside", layout, tape: { leds: 300 } });
    const first = stripRow("lit", { layout, tape: { leds: 180, ledsPerMeter: 60 } });
    lightsStore.ingest(lightsNow(first, beside));
    const shell = await renderFull(SECTION_IDS.SYSTEM);
    shell.setLighting({ calibration: layout });

    expect(diagnostics.read?.()).toContain("LED layout: 104 LEDs (top 34, right 18, bottom 34, left 18) · strip: 180 LEDs, 60 per metre");
  });

  // It reads the lights from Rust's list, Hue's among them.
  it("does not re-render Devices for what the shell holds of Hue", async () => {
    const shell = await renderFull(SECTION_IDS.DEVICES);
    const before = renders.devices;

    shell.setHue({ probeVerdict: "unreachable", reconnecting: true });
    shell.setHue({ streaming: true });
    expect(renders.devices).toBe(before);
  });

  it("re-renders the Lights page for a light whose state changes, and not for a list that says the same", async () => {
    const shell = await renderFull(SECTION_IDS.LIGHTS);
    const before = renders.lights;

    shell.setHue({ streaming: true });
    shell.setLights(structuredClone([...DEFAULT_LIGHTS]));
    expect(renders.lights).toBe(before);

    shell.setLights(DEFAULT_LIGHTS.map((light) => (light.id === "hue" ? hueLight("unreachable") : light)));
    expect(screen.getByTestId("lights-states")).toHaveTextContent("lit,silent");
    expect(renders.lights).toBe(before + 1);
  });

  it("re-renders the room map only for the Hue status it shows", async () => {
    const shell = await renderFull(SECTION_IDS.ROOM_MAP);
    const before = renders.roomMap;

    shell.setHue({ probeVerdict: "unreachable", reachable: false });

    expect(renders.roomMap).toBe(before + 1);
  });

  it("hands the Devices page a notice's category request, and re-renders only for it", async () => {
    const shell = await renderFull(SECTION_IDS.DEVICES);
    const before = renders.devices;

    // Devices reads nothing of the running mode.
    shell.setLighting({ lightingMode: { kind: "solid" } });
    shell.setLighting({ lightingMode: { kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 1 } } });
    expect(renders.devices).toBe(before);
    act(() => shell.navigation.openSection(SECTION_IDS.DEVICES, "hue"));

    expect(screen.getByTestId("devices-category")).toHaveTextContent("hue");
    expect(renders.devices).toBe(before + 1);
  });

  it("re-renders compact for the mode it shows, not for a calibration it does not", async () => {
    const shell = renderWithShellStores(<SettingsLayout />, {
      navigation: { uiMode: "compact", activeSection: SECTION_IDS.LIGHTS },
      lighting: { localSink: { transport: "serial", id: "/dev/cu.test" } },
    });
    await act(async () => {});
    const before = renders.compactModeStrip;

    shell.setLighting({
      calibration: {
        templateId: "monitor-27-16-9",
        counts: { top: 1, right: 1, bottom: 1, left: 1 },
        bottomMissing: 0,
        cornerOwnership: "horizontal",
        visualPreset: "subtle",
        startAnchor: "top-start",
        direction: "cw",
        totalLeds: 4,
      },
    });
    expect(renders.compactModeStrip).toBe(before);

    shell.setLighting({ isModeTransitioning: true });
    expect(renders.compactModeStrip).toBe(before + 1);
    // A choice in flight holds presses without greying the strip out.
    const off = screen.getByTestId("mode-button-off");
    expect(off).toBeEnabled();
    expect(off.closest("[aria-busy]")).not.toBeNull();
  });
});
