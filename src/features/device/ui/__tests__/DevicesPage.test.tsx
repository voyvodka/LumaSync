import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LocalOutputsSnapshot } from "@/shared/contracts/device";
import type {
  LightingTuning,
  RetuneLightingResult,
} from "@/shared/contracts/lightingRuntime";
import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { FoundLight, LightRow } from "@/shared/contracts/lights";
import { foundUsb, hueRow, lightsFound, lightsNow, stripRow } from "@/test/lights";
import { shellStore } from "@/features/persistence/shellStore";
import type { DevicePort } from "../../types";
import { DevicesPage, type DevicesPageProps } from "../DevicesPage";

const stopHueMock = vi.fn();
const switchHueOffMock = vi.fn(async () => {});
const switchLightMock = vi.fn<DevicesPageProps["onSwitchLight"]>(async () => {});
const switches = {
  onStopHue: switchHueOffMock,
  onSwitchLight: switchLightMock,
};
const useHueOnboardingMock = vi.fn();
const retuneLightingMock = vi.fn(
  async (_tuning: LightingTuning): Promise<RetuneLightingResult> => ({
    status: { code: "RETUNE_APPLIED", message: "", details: null },
  }),
);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/features/mode/modeApi", () => ({
  stopHue: (...args: Parameters<typeof stopHueMock>) => stopHueMock(...args),
  retuneLighting: (tuning: LightingTuning) => retuneLightingMock(tuning),
}));

const { serialPorts } = vi.hoisted(() => ({ serialPorts: { current: [] as DevicePort[] } }));
vi.mock("@/features/device/useSerialPorts", () => ({
  useSerialPorts: () => ({ ports: serialPorts.current, checkingPort: null, healthChecks: {}, runHealthCheck: async () => {} }),
}));

vi.mock("@/features/device/state/localOutputsStore", () => ({
  useLocalOutputs: <S,>(selector: (state: { snapshot: LocalOutputsSnapshot | null }) => S) => selector({ snapshot: null }),
}));

vi.mock("@/features/hue/useHueOnboarding", () => ({
  useHueOnboarding: () => useHueOnboardingMock(),
}));

const { updateLight, retryLight, addLight, replaceLight } = vi.hoisted(() => ({
  addLight: vi.fn<typeof lightsApi.addLight>(),
  replaceLight: vi.fn<typeof lightsApi.replaceLight>(),
  updateLight: vi.fn<typeof lightsApi.updateLight>(),
  retryLight: vi.fn<typeof lightsApi.retryLight>(),
}));
const search = async () => lightsStore.store.get().snapshot!;
vi.mock("@/features/lights/lightsApi", () => ({
  getLights: () => new Promise(() => {}),
  startLightSearch: () => search(),
  stopLightSearch: () => search(),
  updateLight,
  retryLight,
  addLight,
  replaceLight,
}));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

vi.mock("@/features/device/state/stripFlash", async (importActual) => ({
  ...(await importActual<typeof import("@/features/device/state/stripFlash")>()),
  flashStrip: async () => "lit" as const,
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: vi.fn().mockResolvedValue({ roomMap: null }),
    onSaved: () => () => {},
    save: vi.fn().mockResolvedValue(undefined),
    update: vi.fn(async (update: (current: object) => object | null) => update({ roomMap: null })),
  },
}));

// Stand-in for the real panel: surfaces the two props the persist-banner tests
// care about — the banner it would render, and the save path it would trigger.
vi.mock("@/features/hue/ui/HueChannels", () => ({
  HueChannels: ({
    persistError,
    onPositionChange,
  }: {
    persistError?: boolean;
    onPositionChange: (updated: unknown[]) => Promise<void>;
  }) => (
    <div>
      <button type="button" onClick={() => { void onPositionChange([]); }}>
        stub:moveChannel
      </button>
      {persistError ? <span>hue:channelMap.saveError</span> : null}
    </div>
  ),
}));

const SERIAL_STRIP = stripRow("ready", { address: "/dev/cu.usbserial-1420" });
const PAIRED = hueRow("ready");

/** What Rust lists; the page is told of it as an event would. */
const listed = (...lights: LightRow[]) => act(() => void lightsStore.ingest(lightsNow(...lights)));
/** The same with what is plugged in or answers beside it. */
const listedWith = (found: FoundLight[], ...lights: LightRow[]) => act(() => void lightsStore.ingest(lightsFound(found, lights)));
beforeEach(() => {
  serialPorts.current = [];
  listed(PAIRED);
});

function createHueHookState(overrides: Record<string, unknown> = {}) {
  return {
    bridges: [{ id: "test-bridge", name: "Test Bridge", ip: "192.168.1.100" }],
    selectedBridgeId: "test-bridge",
    selectedBridge: { id: "test-bridge", name: "Test Bridge", ip: "192.168.1.100" },
    manualIp: "",
    manualIpError: null,
    credentialState: "valid",
    areaGroups: [],
    areasRead: true,
    takeAreaAnswer: () => {},
    selectedAreaId: "test-area",
    selectedArea: { id: "test-area", name: "Test Area", readiness: { ready: true } },
    canStartHue: true,
    isDiscovering: false,
    isPairing: false,
    isLoadingAreas: false,
    isCheckingReadiness: false,
    isValidatingCredential: false,
    isReadinessStale: false,
    status: null,
    runtimeStatus: null,
    runtimeStatusReadFailure: null,
    discover: vi.fn(),
    selectBridge: vi.fn(),
    setManualIp: vi.fn(),
    submitManualIp: vi.fn(),
    recheckBridge: vi.fn<() => Promise<void>>(),
    pair: vi.fn(),
    refreshAreas: vi.fn(),
    selectArea: vi.fn(),
    revalidateArea: vi.fn(),
    areaChannels: [],
    refreshRuntimeStatus: async () => {},
    forgetBridge: async () => null,
    lightNames: {},
    identifyLights: async () => ({ code: "HUE_IDENTIFY_OK" as const, message: "", details: null }),
    ...overrides,
  };
}

async function renderHueTab(state: ReturnType<typeof createHueHookState>) {
  const user = userEvent.setup();
  useHueOnboardingMock.mockReturnValue(state);
  render(<DevicesPage {...switches} />);
  await user.click(await screen.findByTestId("device-entry-hue"));
}

// ---------------------------------------------------------------------------
// Adding a strip
// ---------------------------------------------------------------------------

describe("DevicesPage — adding a controller that is plugged in", () => {
  const SECOND = stripRow("oneColour", { id: "strip-2", address: "COM4" });
  const answers = (code: "LIGHT_ADDED" | "LIGHT_REPLACED", light: LightRow, ...others: LightRow[]) => ({
    status: { code, message: "", details: null },
    lightId: light.id,
    reason: null,
    snapshot: lightsNow(...others, light),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useHueOnboardingMock.mockReturnValue(createHueHookState());
  });

  const openAdd = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByTestId("device-entry-add"));
    return screen.getAllByTestId("add-light").find((each) => !each.hidden)!;
  };

  it("a second strip gets a row beside the first, and its LEDs are asked for next", async () => {
    listedWith([foundUsb("COM4")], SERIAL_STRIP);
    addLight.mockImplementation(async () => answers("LIGHT_ADDED", SECOND, SERIAL_STRIP) as Awaited<ReturnType<typeof lightsApi.addLight>>);
    const onNavigateToLedSetup = vi.fn<(stripId: string) => void>();
    const user = userEvent.setup();
    await renderSettled({ onNavigateToLedSetup });

    expect(screen.getByTestId("device-entry-add")).toHaveTextContent("device:page.rail.plugged");
    await user.click(within(await openAdd(user)).getByTestId("found-press"));

    expect(addLight).toHaveBeenCalledExactlyOnceWith("usb:COM4");
    // The place in the room goes through a guarded update, never a blind save.
    expect(vi.mocked(shellStore.update)).toHaveBeenCalled();
    await waitFor(() => expect(onNavigateToLedSetup).toHaveBeenCalledExactlyOnceWith("strip-2"));
    expect(screen.getAllByTestId("device-entry-strip")).toHaveLength(2);
    expect(screen.getAllByTestId("strip-page")[1]).toBeVisible();
  });
});

describe("DevicesPage — what Off does to the Hue lights", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(shellStore.save).mockReset().mockResolvedValue(undefined);
  });

  it("goes back to the saved choice when the save fails", async () => {
    updateLight.mockRejectedValue(new Error("SHELL_STATE_WRITE_FAILED"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();
    await renderHueTab(createHueHookState());

    await user.click(await screen.findByRole("radio", { name: "hue:offBehavior.restore" }));

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "hue:offBehavior.turnOff" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
    });
    consoleError.mockRestore();
  });
});

// The page reads the room map from the store on mount; settling it inside act keeps those updates
// from landing after the assertion.
async function renderSettled(props: Partial<React.ComponentProps<typeof DevicesPage>> = {}) {
  const view = render(<DevicesPage {...switches} {...props} />);
  await act(async () => {});
  return view;
}

