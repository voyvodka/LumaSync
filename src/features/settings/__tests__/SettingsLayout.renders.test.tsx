import type { ReactNode } from "react";
// Which sections a shell change re-renders. Every section is a counting stub;
// the layout, its panels and the four stores are real, so a count that moves
// is a render the stores or the memo boundaries let through.

import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SECTION_IDS, type SectionId } from "@/shared/contracts/shell";
import { normalizeOutputTargets, type LightingModeConfig } from "@/shared/contracts/mode";
import type { Light } from "@/features/lights/model/lights";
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
    hueActive,
    ledSetup,
    renderLedSetup,
    onWledConnected,
  }: {
    categoryRequest: { category: string } | null;
    hueActive?: boolean;
    ledSetup?: { stripId: string | null } | null;
    renderLedSetup?: (target: { strip: null; name: string; primary: boolean; port: null }) => ReactNode;
    onWledConnected?: () => void;
  }) => {
    count("devices");
    return (
      <>
        <p data-testid="devices-category">{categoryRequest?.category ?? ""}</p>
        <p data-testid="devices-hue-active">{String(hueActive)}</p>
        <button type="button" data-testid="devices-wled-connected" onClick={onWledConnected} />
        {ledSetup ? renderLedSetup?.({ strip: null, name: "Strip", primary: true, port: null }) : null}
      </>
    );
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

describe("a WLED device the user connects on Devices", () => {
  it("adds the local output to the selection", async () => {
    const shell = renderWithShellStores(<SettingsLayout />, {
      navigation: { uiMode: "full", activeSection: SECTION_IDS.DEVICES },
      lighting: { outputTargets: ["hue"] },
    });

    fireEvent.click(await screen.findByTestId("devices-wled-connected"));

    expect(shell.lightingActions.changeOutputTargets).toHaveBeenCalledWith(normalizeOutputTargets(["hue", "usb"]));
  });

  it("leaves a selection that already has it alone", async () => {
    const shell = renderWithShellStores(<SettingsLayout />, {
      navigation: { uiMode: "full", activeSection: SECTION_IDS.DEVICES },
      lighting: { outputTargets: ["usb"] },
    });

    fireEvent.click(await screen.findByTestId("devices-wled-connected"));

    expect(shell.lightingActions.changeOutputTargets).not.toHaveBeenCalled();
  });

  it("waits for the launch restore, whose selection it adds to", async () => {
    const shell = renderWithShellStores(<SettingsLayout />, {
      navigation: { uiMode: "full", activeSection: SECTION_IDS.DEVICES },
      lighting: { outputTargets: [], lightingRestored: false },
    });

    fireEvent.click(await screen.findByTestId("devices-wled-connected"));
    expect(shell.lightingActions.changeOutputTargets).not.toHaveBeenCalled();

    act(() => shell.setLighting({ outputTargets: ["hue"], lightingRestored: true }));

    expect(shell.lightingActions.changeOutputTargets).toHaveBeenCalledOnce();
    expect(shell.lightingActions.changeOutputTargets).toHaveBeenCalledWith(normalizeOutputTargets(["hue", "usb"]));
  });
});

describe("SettingsLayout render boundaries", () => {
  beforeEach(() => {
    for (const key of Object.keys(renders)) delete renders[key];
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
      shell.setLighting({ outputTargets: ["hue"] });
    });
    // Reachable but not streaming: nothing the panel draws (it shows only an active session).
    shell.setHue({ configured: true, reachable: true });

    expect(renders.system).toBe(before);
    const text = diagnostics.read?.() ?? "";
    expect(text).toContain("outputs: hue");
    expect(text).toContain("Hue: reachable, idle");
  });

  // The rail's Hue badge counts an active bridge, and nothing else about Hue.
  it("re-renders Devices when Hue starts streaming, and not for a probe it does not show", async () => {
    const shell = await renderFull(SECTION_IDS.DEVICES);
    const before = renders.devices;

    shell.setHue({ probeVerdict: "unreachable", reconnecting: true });
    expect(renders.devices).toBe(before);

    shell.setHue({ streaming: true });
    expect(screen.getByTestId("devices-hue-active")).toHaveTextContent("true");
    expect(renders.devices).toBe(before + 1);
  });

  it("re-renders the Lights page for a light whose state changes, and not for a list that says the same", async () => {
    const shell = await renderFull(SECTION_IDS.LIGHTS);
    const before = renders.lights;

    shell.setHue({ streaming: true });
    shell.setLights(structuredClone([...DEFAULT_LIGHTS]));
    expect(renders.lights).toBe(before);

    shell.setLights(DEFAULT_LIGHTS.map((light) => (light.id === "hue" ? { ...light, state: "unreachable" } : light)));
    expect(screen.getByTestId("lights-states")).toHaveTextContent("lit,unreachable");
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
