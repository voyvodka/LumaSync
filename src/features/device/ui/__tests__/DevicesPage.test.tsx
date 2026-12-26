import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_COLOR_CORRECTION, type LocalOutputsSnapshot } from "@/shared/contracts/device";
import { HUE_RUNTIME_TRIGGER_SOURCE } from "@/shared/contracts/hue";
import type {
  LightingTuning,
  RetuneLightingResult,
} from "@/shared/contracts/lightingRuntime";
import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { FoundLight, LightRow } from "@/shared/contracts/lights";
import type { ShellState } from "@/shared/contracts/shell";
import { LAYOUT, brandRow, foundUsb, hueRow, lightsFound, lightsNow, stripRow } from "@/test/lights";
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

// The flash's own timing and IPC are covered in stripFlash.test.ts; here it only has to light.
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
const WLED_STRIP = stripRow("unreachable", { id: "strip-2", brand: "wled", address: "192.168.1.42", deviceZones: 60 });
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


describe("DevicesPage — from one strip to the next", () => {
  // Every strip has a page of its own, which stays mounted: what is typed in one is for that strip alone.
  it("a name that was typed goes to its own strip, and is in no field of the next", async () => {
    const user = userEvent.setup();
    useHueOnboardingMock.mockReturnValue(createHueHookState());
    const strips = [SERIAL_STRIP, stripRow("ready", { id: "shelf", name: "Shelf", address: "/dev/cu.usbserial-9" })];
    updateLight.mockReset().mockResolvedValue({ status: { code: "LIGHT_UPDATED", message: "", details: null }, snapshot: lightsNow(...strips) });
    listed(...strips);
    render(<DevicesPage {...switches} />);
    const [first, second] = await screen.findAllByTestId("device-entry-strip");
    const page = () => within(screen.getAllByTestId("strip-page").find((each) => !each.hidden)!);

    await user.click(first!);
    await user.click(page().getByTestId("strip-rename"));
    await user.type(page().getByTestId("strip-name-input"), "Desk");
    await user.click(second!);

    expect(updateLight).toHaveBeenCalledExactlyOnceWith("strip-1", { name: "Desk" });
    expect(page().getByRole("heading", { level: 1 })).toHaveTextContent("Shelf");
    expect(page().queryByTestId("strip-name-input")).toBeNull();
    await user.click(page().getByTestId("strip-rename"));
    expect(page().getByTestId("strip-name-input")).toHaveValue("Shelf");

    // The first strip goes, and the page of the second does not take its place in the list for its own.
    listed(strips[1]!);
    expect(page().getByTestId("strip-name-input")).toHaveValue("Shelf");
  });
});

describe("DevicesPage — Hue page states", () => {
  beforeEach(() => {
    stopHueMock.mockReset();
    useHueOnboardingMock.mockReturnValue(createHueHookState());
  });

  it("renders the ready state with the area name", async () => {
    await renderHueTab(createHueHookState({
      selectedArea: { id: "test-area", name: "Living Room", readiness: { ready: true } },
      selectedBridge: { id: "test-bridge", name: "Test Bridge", ip: "192.168.1.100" },
      runtimeStatus: null,
      isReadinessStale: false,
    }));

    await waitFor(() => {
      expect(screen.getByTestId("hue-area-row")).toHaveTextContent("Living Room");
      expect(screen.getByTestId("hue-state")).toHaveTextContent("lights:state.ready");
    });
  });

  // Start used to sit here disabled for as long as the state lasted; Validate is the way on.
  it("offers Validate, not a Start that cannot be pressed, when readiness is stale", async () => {
    await renderHueTab(createHueHookState({
      canStartHue: false,
      isReadinessStale: true,
      selectedArea: { id: "test-area", name: "Living Room", readiness: { ready: false, reasons: [] } },
      selectedBridge: { id: "test-bridge", name: "Test Bridge", ip: "192.168.1.100" },
      runtimeStatus: null,
    }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "hue:page.validate" }).className).toMatch(/primary/);
    });
    expect(screen.queryByRole("button", { name: "hue:page.startAgain" })).toBeNull();
  });

  // One correction drives every light. With no strip there was no page to see it on, or to reset it.
  it("shows the colour correction on the bridge's page, and resets it", async () => {
    const warm = { ...DEFAULT_COLOR_CORRECTION, kelvin: 4000 };
    vi.mocked(shellStore.load).mockResolvedValue({ roomMap: null, colorCorrection: warm } as unknown as ShellState);
    try {
      await renderHueTab(createHueHookState());
      const row = within(screen.getByTestId("hue-page")).getByTestId("strip-color");
      await waitFor(() => expect(row).toHaveTextContent("device:strip.color.summary"));

      fireEvent.click(within(row).getByTestId("strip-color-edit"));
      fireEvent.click(await screen.findByTestId("strip-color-reset"));
      expect(row).toHaveTextContent("device:strip.color.default");
      expect(retuneLightingMock).toHaveBeenLastCalledWith({ colorCorrection: DEFAULT_COLOR_CORRECTION });
      await waitFor(() => expect(shellStore.update).toHaveBeenCalled());
      const write = vi.mocked(shellStore.update).mock.lastCall![0];
      expect(write({ ledStrips: [], colorCorrection: warm } as unknown as ShellState)).toEqual({
        colorCorrection: DEFAULT_COLOR_CORRECTION,
      });
    } finally {
      vi.mocked(shellStore.load).mockResolvedValue({ roomMap: null } as unknown as ShellState);
    }
  });

  it("says Streaming when runtimeStatus state is Running", async () => {
    await renderHueTab(createHueHookState({
      selectedArea: { id: "test-area", name: "Test Zone", readiness: { ready: true } },
      selectedBridge: { id: "test-bridge", name: "Test Bridge", ip: "192.168.1.100" },
      runtimeStatus: {
        state: "Running",
        code: "HUE_STREAM_RUNNING",
        message: "Streaming",
        triggerSource: HUE_RUNTIME_TRIGGER_SOURCE.DEVICE_SURFACE,
      },
    }));

    await waitFor(() => {
      expect(screen.getByTestId("hue-state")).toHaveTextContent("lights:state.lit");
    });
  });

  it("tells the user it is checking on its own while it waits for the link button", async () => {
    await renderHueTab(createHueHookState({
      credentialState: "needs_repair",
      isPairing: true,
      selectedAreaId: null,
      selectedArea: null,
      canStartHue: false,
      status: {
        code: "HUE_PAIRING_PENDING_LINK_BUTTON",
        message: "Waiting for the bridge link button to be pressed.",
        details: null,
      },
    }));

    await waitFor(() => {
      expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.pairingLinkButton");
    });
    const live = screen.getByText("hue:pair.linkButtonHint hue:pair.safetyNote").closest("[aria-live]");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(screen.queryByText("hue:state.authError")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "hue:page.cancel" })).toBeInTheDocument();
  });

  it("offers Try again instead of auth error once the link-button window has run out", async () => {
    const pair = vi.fn();
    const selectBridge = vi.fn();
    const user = userEvent.setup();
    await renderHueTab(createHueHookState({
      credentialState: "needs_repair",
      selectedAreaId: null,
      selectedArea: null,
      canStartHue: false,
      pair,
      selectBridge,
      status: {
        code: "HUE_PAIRING_LINK_BUTTON_NOT_PRESSED",
        message: "Press the bridge link button and retry within 30 seconds.",
        details: null,
      },
    }));

    await waitFor(() => {
      expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.pairingTimedOut");
    });
    expect(screen.queryByText("hue:state.authError")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "hue:pair.tryAgain" }));
    expect(pair).toHaveBeenCalledWith();

    await user.click(screen.getByRole("button", { name: "hue:page.cancel" }));
    expect(selectBridge).toHaveBeenCalledWith(null);
  });

  it("still shows auth error when credentials genuinely expired", async () => {
    await renderHueTab(createHueHookState({
      credentialState: "needs_repair",
      selectedAreaId: null,
      selectedArea: null,
      canStartHue: false,
      status: {
        code: "AUTH_INVALID_RE_PAIR_REQUIRED",
        message: "Bridge rejected the stored application key.",
        details: null,
      },
    }));

    await waitFor(() => {
      expect(screen.getByTestId("hue-state")).toHaveTextContent("hue:state.authError");
    });
  });
});

describe("DevicesPage hue runtime controls", () => {
  beforeEach(() => {
    stopHueMock.mockReset();
    switchHueOffMock.mockClear();
    switchLightMock.mockClear();
    retryLight.mockReset().mockImplementation(async () => ({
      status: { code: "LIGHT_RETRYING", message: "", details: null },
      snapshot: lightsNow(hueRow("connecting")),
    }));
    useHueOnboardingMock.mockReturnValue(createHueHookState());
  });

  it("shows the revalidate hint and no Start in the stale state", async () => {
    await renderHueTab(createHueHookState({
      credentialState: "valid",
      isValidatingCredential: true,
      isReadinessStale: true,
      canStartHue: true,
    }));

    await waitFor(() => {
      expect(screen.getAllByText("hue:runtime.checklist.revalidate")[0]).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "hue:page.startAgain" })).toBeNull();
  });

  // Through its switch, never `stopHue` itself: a running mode that
  // names Hue has to let go of it before the stream stops.
  it("switches Hue off for Stop retrying", async () => {
    const user = userEvent.setup();
    await renderHueTab(createHueHookState({
      runtimeStatus: {
        state: "Reconnecting",
        code: "TRANSIENT_RETRY_SCHEDULED",
        message: "reconnecting",
        triggerSource: HUE_RUNTIME_TRIGGER_SOURCE.DEVICE_SURFACE,
      },
    }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "hue:page.stopRetrying" })).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "hue:page.stopRetrying" }));

    expect(switchHueOffMock).toHaveBeenCalledOnce();
    expect(stopHueMock).not.toHaveBeenCalled();
  });

  it("tries Hue again for Reconnect, behind …, while it streams", async () => {
    const user = userEvent.setup();
    retryLight.mockClear();
    await renderHueTab(createHueHookState({
      runtimeStatus: {
        state: "Running",
        code: "HUE_STREAM_RUNNING",
        message: "Streaming",
        triggerSource: HUE_RUNTIME_TRIGGER_SOURCE.DEVICE_SURFACE,
      },
    }));

    await user.click(await screen.findByRole("button", { name: "hue:page.more" }));
    await user.click(screen.getByRole("button", { name: "hue:page.reconnectNow" }));

    expect(retryLight).toHaveBeenCalledExactlyOnceWith("hue");
  });

  it("tries Hue again for Reconnect while it reconnects", async () => {
    const user = userEvent.setup();
    retryLight.mockClear();

    await renderHueTab(createHueHookState({
      runtimeStatus: {
        state: "Reconnecting",
        code: "TRANSIENT_RETRY_SCHEDULED",
        message: "reconnecting",
        triggerSource: HUE_RUNTIME_TRIGGER_SOURCE.DEVICE_SURFACE,
      },
    }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "hue:page.reconnectNow" })).toBeInTheDocument();
    });
    await user.click(screen.getByRole("button", { name: "hue:page.reconnectNow" }));

    expect(retryLight).toHaveBeenCalledExactlyOnceWith("hue");
  });

  // `retry_light` has nothing to try there, and the button would have done nothing.
  it("switches a Hue that is off on for Start again", async () => {
    const user = userEvent.setup();
    listed(hueRow("off"));
    await renderHueTab(createHueHookState({
      runtimeStatus: {
        state: "Failed",
        code: "TRANSIENT_RETRY_EXHAUSTED",
        message: "",
        triggerSource: HUE_RUNTIME_TRIGGER_SOURCE.SYSTEM,
      },
    }));

    await user.click(await screen.findByRole("button", { name: "hue:page.startAgain" }));

    expect(switchLightMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "hue" }), true);
    expect(retryLight).not.toHaveBeenCalled();
  });
});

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

  it("a light of another brand stays in the list once it is lit, with the way to its place, and has a page of its own", async () => {
    const found = foundUsb("COM9", { brands: ["skydimo"] });
    const kit = brandRow("lit", {
      id: "kit",
      brand: "skydimo",
      on: true,
      device: { called: "Skydimo", partKind: null, model: null, shape: "chain", sides: null, settings: {}, counts: [], countFrom: "user", hint: null, confirmed: true, colorOrder: null },
    });
    listedWith([found], SERIAL_STRIP);
    addLight.mockImplementation(async () => answers("LIGHT_ADDED", kit, SERIAL_STRIP) as Awaited<ReturnType<typeof lightsApi.addLight>>);
    const onNavigateToLedSetup = vi.fn<(stripId: string) => void>();
    const onNavigateToRoomMap = vi.fn<() => void>();
    const user = userEvent.setup();
    await renderSettled({ onNavigateToLedSetup, onNavigateToRoomMap });
    const page = await openAdd(user);
    await user.click(within(page).getByTestId("found-press"));
    await user.click(await within(page).findByTestId("lit-show-place"));
    expect(onNavigateToRoomMap).toHaveBeenCalledOnce();
    expect(screen.getByTestId("device-entry-add")).toHaveAttribute("aria-current", "page");
    expect(onNavigateToLedSetup).not.toHaveBeenCalled();
    await user.click(screen.getAllByTestId("device-entry-strip")[1]!);
    expect(screen.getByTestId("brand-light-page")).toBeVisible();
  });

  it("does not pull the user back who went on while it was added", async () => {
    listedWith([foundUsb("COM4")], SERIAL_STRIP, PAIRED);
    let answer!: () => void;
    addLight.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = () => resolve(answers("LIGHT_ADDED", SECOND, SERIAL_STRIP, PAIRED) as Awaited<ReturnType<typeof lightsApi.addLight>>);
        }),
    );
    const onNavigateToLedSetup = vi.fn<(stripId: string) => void>();
    const user = userEvent.setup();
    await renderSettled({ onNavigateToLedSetup });
    await user.click(within(await openAdd(user)).getByTestId("found-press"));
    await user.click(screen.getByTestId("device-entry-hue"));
    await act(async () => answer());
    expect(screen.getAllByTestId("device-entry-strip")).toHaveLength(2);
    expect(screen.getByTestId("device-entry-hue")).toHaveAttribute("aria-current", "page");
    expect(onNavigateToLedSetup).not.toHaveBeenCalled();
  });

  it("gives the missing strip the port, and leaves its LEDs as they are", async () => {
    const shelf = { ...stripRow("notConnected", { id: "shelf", name: "Shelf", address: "COM8" }), layout: LAYOUT };
    listedWith([foundUsb("COM4", { maybeLightId: "shelf" })], SERIAL_STRIP, shelf);
    replaceLight.mockImplementation(
      async () =>
        answers("LIGHT_REPLACED", { ...shelf, address: "COM4", state: "ready" }, SERIAL_STRIP) as Awaited<ReturnType<typeof lightsApi.replaceLight>>,
    );
    const onNavigateToLedSetup = vi.fn<(stripId: string) => void>();
    const user = userEvent.setup();
    await renderSettled({ onNavigateToLedSetup });
    await user.click(within(await openAdd(user)).getByTestId("found-press"));
    await user.click(await screen.findByTestId("found-same"));
    expect(replaceLight).toHaveBeenCalledExactlyOnceWith("shelf", "usb:COM4");
    await waitFor(() => expect(screen.getAllByTestId("device-entry-strip")[1]).toHaveAttribute("aria-current", "page"));
    expect(onNavigateToLedSetup).not.toHaveBeenCalled();
  });

  it("changes a strip's controller from its menu, on the page that adds one, and has a way back", async () => {
    listedWith([foundUsb("COM4")], { ...SERIAL_STRIP, name: "Desk" });
    const user = userEvent.setup();
    await renderSettled();
    const openChange = async () => {
      await user.click(screen.getByTestId("strip-more"));
      await user.click(await screen.findByRole("button", { name: "device:strip.action.changeController" }));
    };
    await openChange();
    const page = () => screen.getAllByTestId("add-light").find((each) => !each.hidden)!;
    expect(within(page()).getByRole("heading", { name: "Desk" })).toBeInTheDocument();
    await user.click(within(page()).getByTestId("add-light-cancel"));
    expect(screen.getByTestId("strip-page")).toBeVisible();

    replaceLight.mockImplementation(
      async () => answers("LIGHT_REPLACED", { ...SERIAL_STRIP, name: "Desk", address: "COM4" }) as Awaited<ReturnType<typeof lightsApi.replaceLight>>,
    );
    await openChange();
    await user.click(within(page()).getByTestId("found-press"));
    expect(replaceLight).toHaveBeenCalledExactlyOnceWith("strip-1", "usb:COM4");
    await waitFor(() => expect(screen.getByTestId("strip-page")).toBeVisible());
  });

  it("gives a strip without a controller one, on its own page", async () => {
    listedWith([foundUsb("COM4", { maybeLightId: "wall" })], stripRow("noController", { id: "wall", name: "Wall", brand: null, address: null, on: false }));
    replaceLight.mockImplementation(async () => answers("LIGHT_REPLACED", SECOND) as Awaited<ReturnType<typeof lightsApi.replaceLight>>);
    await renderSettled();
    const page = screen.getAllByTestId("add-light").find((each) => !each.hidden)!;
    expect(within(page).getByRole("heading", { name: "Wall" })).toBeInTheDocument();
    expect(within(page).queryByTestId("add-light-cancel")).toBeNull();
    await userEvent.setup().click(within(page).getByTestId("found-press"));
    expect(replaceLight).toHaveBeenCalledExactlyOnceWith("wall", "usb:COM4");
  });

  // A saved bridge without its key, after Cancel: the page was a heading and nothing under it.
  it("goes to the page that adds a light once no bridge is shown", async () => {
    listed(SERIAL_STRIP, PAIRED);
    useHueOnboardingMock.mockReturnValue(createHueHookState({ credentials: null }));
    const user = userEvent.setup();
    const view = await renderSettled();
    await user.click(screen.getByTestId("device-entry-hue"));
    expect(screen.getByTestId("hue-page")).toBeVisible();
    useHueOnboardingMock.mockReturnValue(createHueHookState({ credentials: null, selectedBridgeId: null, selectedBridge: null }));
    view.rerender(<DevicesPage {...switches} />);
    expect(screen.getByTestId("device-entry-add")).toHaveAttribute("aria-current", "page");
    await act(async () => {});
  });

  it("looks for nothing under LED Setup", async () => {
    listed();
    const view = await renderSettled();
    const page = () => screen.getByTestId("add-light");
    expect(page().hidden).toBe(false);
    // No layout yet, so it is laid out over the page that adds one.
    view.rerender(<DevicesPage {...switches} ledSetup={{ stripId: null }} renderLedSetup={() => <p>LED Setup</p>} />);
    expect(page().hidden).toBe(true);
    await act(async () => {});
  });

  // Its page goes with the bridge, and what is left to do on the bridge's side has to be read.
  it("says what became of a forgotten bridge on the page that adds a light", async () => {
    const forgetBridge = async () => ({ code: "HUE_FORGET_PARTIAL" as const, message: "", details: null });
    useHueOnboardingMock.mockReturnValue(createHueHookState({ forgetBridge }));
    const user = userEvent.setup();
    await renderSettled();
    await user.click(screen.getByTestId("device-entry-hue"));
    await user.click(screen.getByRole("button", { name: "hue:page.more" }));
    await user.click(screen.getByRole("button", { name: "hue:page.forgotBridge" }));
    await user.click(await screen.findByTestId("hue-forget-confirm-yes"));
    expect(await screen.findByTestId("hue-forget-result")).toHaveTextContent("hue:page.forgetResult.partial");
    expect(screen.getByTestId("device-entry-add")).toHaveAttribute("aria-current", "page");
  });
});

describe("DevicesPage — a Hue channel save that fails", () => {
  beforeEach(async () => {
    vi.mocked(shellStore.save).mockReset().mockResolvedValue(undefined);
    useHueOnboardingMock.mockReturnValue(createHueHookState());
  });

  it("raises the channel-map banner", async () => {
    vi.mocked(shellStore.update).mockRejectedValueOnce(new Error("disk full"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const user = userEvent.setup();
    render(<DevicesPage {...switches} />);
    await user.click(await screen.findByText("stub:moveChannel"));

    await waitFor(() => {
      expect(screen.getByText("hue:channelMap.saveError")).toBeInTheDocument();
    });
    consoleError.mockRestore();
  });
});

describe("DevicesPage — a Hue channel save beside another room-map writer", () => {
  const STRIP = { id: "usb-new", portName: "/dev/cu.usbserial-1420", ledCount: 60 };

  beforeEach(async () => {
    vi.mocked(shellStore.save).mockReset().mockResolvedValue(undefined);
    useHueOnboardingMock.mockReturnValue(createHueHookState());
  });

  // A save replaces the whole `roomMap` key, so a strip the USB roster added
  // between the page's read and its write was reverted.
  it("writes the channels into the room map as stored, keeping what another writer added", async () => {
    const { DEFAULT_ROOM_MAP } = await import("@/shared/contracts/roomMap");
    vi.mocked(shellStore.load).mockResolvedValue({
      roomMap: { ...DEFAULT_ROOM_MAP, usbStrips: [] },
    } as never);
    const written: Array<Record<string, unknown> | null> = [];
    vi.mocked(shellStore.update).mockImplementation(async (update) => {
      const patch = update({ roomMap: { ...DEFAULT_ROOM_MAP, usbStrips: [STRIP] } } as never);
      written.push(patch as Record<string, unknown> | null);
      return {} as never;
    });

    try {
      const user = userEvent.setup();
      render(<DevicesPage {...switches} />);
      await user.click(await screen.findByText("stub:moveChannel"));

      await waitFor(() => expect(written).toHaveLength(1));
      expect(written[0]).toMatchObject({ roomMap: { usbStrips: [STRIP] } });
      expect(written[0]).not.toHaveProperty("roomMapVersion");
      expect(shellStore.save).not.toHaveBeenCalledWith(expect.objectContaining({ roomMap: expect.anything() }));
    } finally {
      vi.mocked(shellStore.load).mockResolvedValue({ roomMap: null } as never);
      vi.mocked(shellStore.update).mockImplementation(async (update) => update({ roomMap: null } as never) as never);
    }
  });
});

describe("DevicesPage — what Off does to the Hue lights", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(shellStore.save).mockReset().mockResolvedValue(undefined);
  });

  // Existing installs never saved a choice; they get "turn off".
  it("shows turning the lights off when nothing is saved", async () => {
    await renderHueTab(createHueHookState());

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "hue:offBehavior.turnOff" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
    });
  });

  it("shows a saved choice to put them back", async () => {
    listed({ ...PAIRED, afterOff: "restore" });
    await renderHueTab(createHueHookState());

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "hue:offBehavior.restore" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
    });
  });

  // Rust reads the saved value when an Off runs: the save is all it takes.
  it("saves the pick", async () => {
    updateLight.mockImplementation(async () => ({
      status: { code: "LIGHT_UPDATED", message: "", details: null },
      snapshot: lightsNow({ ...PAIRED, afterOff: "restore" }),
    }));
    const user = userEvent.setup();
    await renderHueTab(createHueHookState());

    await user.click(await screen.findByRole("radio", { name: "hue:offBehavior.restore" }));

    expect(updateLight).toHaveBeenCalledWith("hue", { afterOff: "restore" });
    expect(screen.getByRole("radio", { name: "hue:offBehavior.restore" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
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

const rowLabels = () => within(screen.getByRole("navigation", { name: "device:page.rail.label" }))
  .getAllByRole("button")
  .map((button) => button.textContent);

describe("DevicesPage — the rail lists the devices", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    useHueOnboardingMock.mockReturnValue(createHueHookState());
    listed(PAIRED);
  });

  it("with nothing added, has the one way to a light", async () => {
    listed();
    useHueOnboardingMock.mockReturnValue(
      createHueHookState({ bridges: [], selectedBridge: null, selectedBridgeId: null, credentials: null }),
    );
    await renderSettled();

    expect(rowLabels()).toEqual(["lights:stage.addLight"]);
    expect(screen.getByTestId("device-entry-add")).toHaveAttribute("aria-current", "page");
  });

  // The name holds still whether the controller is plugged in or not; a bridge that reports no name
  // is shown without the address Rust appends to it.
  it("names a USB strip plainly, a WLED strip by its address, and says how each is in the word Lights has", async () => {
    listed(SERIAL_STRIP, WLED_STRIP, PAIRED);
    useHueOnboardingMock.mockReturnValue(
      createHueHookState({ selectedBridge: { id: "test-bridge", name: "Hue Bridge (192.168.1.100)", ip: "192.168.1.100" } }),
    );
    await renderSettled();

    expect(rowLabels()).toEqual([
      "device:page.rail.usbStrip, lights:state.ready",
      "device:page.rail.wledStrip, lights:state.unreachable",
      "Hue Bridge, lights:state.ready",
      "lights:stage.addLight",
    ]);
    // The first strip is where the page opens.
    expect(screen.getAllByTestId("device-entry-strip")[0]).toHaveAttribute("aria-current", "page");
  });

  it("numbers strips of the same kind", async () => {
    listed(SERIAL_STRIP, { ...SERIAL_STRIP, id: "strip-3", address: "COM4" });
    await renderSettled();

    expect(rowLabels().slice(0, 2)).toEqual([
      "device:page.rail.usbStrip 1, lights:state.ready",
      "device:page.rail.usbStrip 2, lights:state.ready",
    ]);
  });

  it("a strip the user named is listed and headed by that name", async () => {
    listed({ ...SERIAL_STRIP, name: "Desk" });
    await renderSettled();

    expect(rowLabels()[0]).toBe("Desk, lights:state.ready");
    expect(screen.getByRole("heading", { level: 1, name: "Desk" })).toBeInTheDocument();
  });

  // Each USB strip has a page of its own; a found port and "add a strip" keep the old pane for now.
  it("a USB strip opens its own page, and only the chosen one shows", async () => {
    listed(SERIAL_STRIP, { ...SERIAL_STRIP, id: "strip-3", address: "COM4" });
    await renderSettled();

    const pages = screen.getAllByTestId("strip-page");
    expect(pages).toHaveLength(2);
    expect(pages.filter((page) => !page.hidden)).toHaveLength(1);
    await userEvent.setup().click(screen.getAllByTestId("device-entry-strip")[1]!);
    expect(pages[0]).not.toBeVisible();
    expect(pages[1]).toBeVisible();
  });

  // LED Setup is a strip's layout, opened over its page: the strip is the one named, the page stays
  // mounted under it, and back finds the rail on that strip.
  it("LED Setup opens over the page on the strip asked for, and back lands on it", async () => {
    const second = { ...SERIAL_STRIP, id: "strip-3", address: "COM4" };
    listed(SERIAL_STRIP, second);
    const renderLedSetup = vi.fn<NonNullable<React.ComponentProps<typeof DevicesPage>["renderLedSetup"]>>(() => (
      <p data-testid="led-setup-editor" />
    ));
    const view = await renderSettled({ ledSetup: { stripId: "strip-3" }, renderLedSetup });

    expect(screen.getByTestId("led-setup-editor")).toBeInTheDocument();
    expect(renderLedSetup).toHaveBeenLastCalledWith({
      strip: expect.objectContaining({ id: "strip-3" }),
      name: "device:page.rail.usbStrip 2",
      primary: false,
      port: "COM4",
    });
    expect(screen.getByRole("navigation", { name: "device:page.rail.label", hidden: true })).not.toBeVisible();

    view.rerender(<DevicesPage {...switches} ledSetup={null} renderLedSetup={renderLedSetup} />);
    expect(screen.queryByTestId("led-setup-editor")).toBeNull();
    expect(screen.getAllByTestId("device-entry-strip")[1]).toHaveAttribute("aria-current", "page");
  });

  // Not the "no strip yet" of a first layout: that would lay out another strip with this draft.
  it("a strip forgotten while LED Setup is open on it closes LED Setup", async () => {
    listed(SERIAL_STRIP);
    const renderLedSetup = vi.fn<NonNullable<React.ComponentProps<typeof DevicesPage>["renderLedSetup"]>>(() => null);
    const onLedSetupStripGone = vi.fn<() => void>();
    await renderSettled({ ledSetup: { stripId: "gone" }, renderLedSetup, onLedSetupStripGone });

    expect(onLedSetupStripGone).toHaveBeenCalled();
    expect(renderLedSetup).not.toHaveBeenCalled();
  });

  it("with no strip named, LED Setup lays out the strip the lighting reads", async () => {
    listed(SERIAL_STRIP);
    const renderLedSetup = vi.fn<NonNullable<React.ComponentProps<typeof DevicesPage>["renderLedSetup"]>>(() => null);
    await renderSettled({ ledSetup: { stripId: null }, renderLedSetup });

    expect(renderLedSetup).toHaveBeenLastCalledWith(
      expect.objectContaining({ strip: expect.objectContaining({ id: SERIAL_STRIP.id }), primary: true }),
    );
  });

  it("dots the bridge while it streams", async () => {
    await renderSettled();
    const dotted = () => screen.getByTestId("device-entry-hue").querySelector("[class*=dotOn]") !== null;
    expect(dotted()).toBe(false);
    listed(hueRow("lit"));
    expect(screen.getByTestId("device-entry-hue")).toHaveTextContent("lights:state.lit");
    expect(dotted()).toBe(true);
  });

  // Rows only toggle `hidden`, so they share the page's one scroller, beside the rail.
  it("returns to the top when the row changes, every time", async () => {
    const user = userEvent.setup();
    await renderSettled();
    const main = document.querySelector("nav")!.nextElementSibling as HTMLElement;

    main.scrollTop = 420;
    await user.click(screen.getByTestId("device-entry-hue"));
    await waitFor(() => expect(main.scrollTop).toBe(0));

    main.scrollTop = 300;
    await user.click(screen.getByTestId("device-entry-add"));
    await waitFor(() => expect(main.scrollTop).toBe(0));
  });

  it("opens on the row left open when the section comes back, until a new deep link", async () => {
    listed(SERIAL_STRIP);
    const user = userEvent.setup();
    const first = await renderSettled();
    await user.click(screen.getByTestId("device-entry-hue"));
    first.unmount();

    const back = await renderSettled();
    expect(screen.getByTestId("device-entry-hue")).toHaveAttribute("aria-current", "page");
    back.unmount();

    const request = { category: "strips" as const, nonce: 1 };
    const linked = await renderSettled({ categoryRequest: request });
    expect(screen.getByTestId("device-entry-strip")).toHaveAttribute("aria-current", "page");
    await user.click(screen.getByTestId("device-entry-hue"));
    linked.unmount();

    // The same request still held by the shell is not a new one.
    await renderSettled({ categoryRequest: request });
    expect(screen.getByTestId("device-entry-hue")).toHaveAttribute("aria-current", "page");
  });

  // "Desk · Not connected ›" opened whichever strip came first.
  it("lands on the very strip a link names", async () => {
    const second = { ...SERIAL_STRIP, id: "strip-3", address: "COM4" };
    listed(SERIAL_STRIP, second);
    const onVisibleCategoryChange = vi.fn<(category: string | null, stripId?: string) => void>();
    await renderSettled({ categoryRequest: { category: "strips", nonce: 7, stripId: "strip-3" }, onVisibleCategoryChange });
    expect(screen.getAllByTestId("device-entry-strip")[1]).toHaveAttribute("aria-current", "page");
    expect(onVisibleCategoryChange).toHaveBeenLastCalledWith("strips", "strip-3");
  });

  // The list is held for the session, so a strip saved elsewhere since the last visit is in it.
  it("opens on a strip saved since the last visit, for its page and for its layout", async () => {
    listed(SERIAL_STRIP);
    (await renderSettled()).unmount();
    listed(SERIAL_STRIP, { ...SERIAL_STRIP, id: "strip-3", address: "COM4" });
    const page = await renderSettled({ categoryRequest: { category: "strips", nonce: 8, stripId: "strip-3" } });
    expect(screen.getAllByTestId("device-entry-strip")[1]).toHaveAttribute("aria-current", "page");
    page.unmount();

    const renderLedSetup = vi.fn<NonNullable<React.ComponentProps<typeof DevicesPage>["renderLedSetup"]>>(() => null);
    const onLedSetupStripGone = vi.fn<() => void>();
    await renderSettled({ ledSetup: { stripId: "strip-3" }, renderLedSetup, onLedSetupStripGone });
    expect(onLedSetupStripGone).not.toHaveBeenCalled();
    expect(renderLedSetup).toHaveBeenLastCalledWith(expect.objectContaining({ strip: expect.objectContaining({ id: "strip-3" }) }));
  });

  // "Add a strip" under its name would have been wrong: it has a controller, and this build cannot say which.
  it("says that a strip of a newer build needs an update, and lets it be forgotten", async () => {
    listed(stripRow("needsUpdate", { brand: null, address: null, name: "Porch", detail: "artnet" }));
    await renderSettled();
    const page = within(screen.getByTestId("unknown-strip-page"));
    expect(page.getByTestId("strip-state")).toHaveTextContent("lights:state.needsUpdate");
    expect(page.getByTestId("strip-why")).toHaveTextContent("lights:why.newerVersion");
    expect(page.queryByTestId("strip-connect")).toBeNull();
    fireEvent.click(page.getByTestId("strip-more"));
    expect(await screen.findByRole("button", { name: "device:strip.action.forget" })).toBeInTheDocument();
  });

  it("shows a light of a brand it does not drive, which can be named and forgotten and nothing else", async () => {
    listed(brandRow());
    updateLight.mockResolvedValue({ status: { code: "LIGHT_UPDATED", message: "", details: null }, snapshot: lightsNow(brandRow("notSupported", { name: "Shelf" })) });
    await renderSettled();
    expect(rowLabels()[0]).toBe("Govee, lights:state.notSupported");
    const page = within(screen.getByTestId("unknown-strip-page"));
    expect(page.getByTestId("strip-state")).toHaveTextContent("lights:state.notSupported");
    expect(page.getByTestId("strip-why")).toHaveTextContent("lights:why.notOffered");
    expect(page.getByTestId("strip-controller")).toHaveTextContent("10.0.0.7");
    expect(page.queryByRole("switch")).toBeNull();

    fireEvent.click(page.getByTestId("strip-rename"));
    const field = page.getByTestId("strip-name-input");
    fireEvent.change(field, { target: { value: "Shelf" } });
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    expect(updateLight).toHaveBeenCalledWith("bars", { name: "Shelf" });
    // Its own name took the place of its brand's.
    expect(page.getByTestId("strip-controller")).toHaveTextContent("Govee · 10.0.0.7");

    fireEvent.click(page.getByTestId("strip-more"));
    const menu = within(await screen.findByRole("dialog"));
    expect(menu.getAllByRole("button").map(({ textContent }) => textContent)).toEqual(["device:strip.action.forget"]);
  });

  it("shows a rename made on the strip's page in the rail at once, and one made elsewhere on both", async () => {
    listed(SERIAL_STRIP);
    updateLight.mockImplementation(async (_id, { name }) => ({
      status: { code: "LIGHT_UPDATED", message: "", details: null },
      snapshot: lightsNow({ ...SERIAL_STRIP, name: name ?? null }),
    }));
    await renderSettled();
    fireEvent.click(screen.getByTestId("strip-rename"));
    const field = screen.getByTestId("strip-name-input");
    fireEvent.change(field, { target: { value: "Desk" } });
    await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
    expect(rowLabels()[0]).toBe("Desk, lights:state.ready");

    listed({ ...SERIAL_STRIP, name: "Shelf" });
    expect(rowLabels()[0]).toBe("Shelf, lights:state.ready");
    expect(screen.getByRole("heading", { level: 1, name: "Shelf" })).toBeInTheDocument();
  });

  // Rust sends the list again whenever a light changes: what is typed and not kept yet must stand.
  it("keeps a name being typed through a new list, and drops an older one", async () => {
    listed(SERIAL_STRIP);
    await renderSettled();
    const late = lightsNow({ ...SERIAL_STRIP, name: "Old" });
    fireEvent.click(screen.getByTestId("strip-rename"));
    fireEvent.change(screen.getByTestId("strip-name-input"), { target: { value: "Des" } });
    listed({ ...SERIAL_STRIP, state: "lit" });
    act(() => void lightsStore.ingest(late));
    expect(screen.getByTestId("strip-name-input")).toHaveValue("Des");
    expect(rowLabels()[0]).toBe("device:page.rail.usbStrip, lights:state.lit");
  });

  // The shell hides the Hue notices only while this page says they are up.
  it("reports the category on view, and none once it unmounts", async () => {
    const user = userEvent.setup();
    const onVisibleCategoryChange = vi.fn<(category: string | null) => void>();
    const { unmount } = await renderSettled({ onVisibleCategoryChange });
    expect(onVisibleCategoryChange).toHaveBeenLastCalledWith("add");

    await user.click(screen.getByTestId("device-entry-hue"));
    expect(onVisibleCategoryChange).toHaveBeenLastCalledWith("hue");

    unmount();
    expect(onVisibleCategoryChange).toHaveBeenLastCalledWith(null);
  });
});

describe("DevicesPage — a failed store read is logged", () => {
  beforeEach(() => {
    useHueOnboardingMock.mockReturnValue(createHueHookState());
  });

  it("logs the room map's read when the store rejects", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(shellStore.load).mockRejectedValue(new Error("store unreadable"));
    try {
      render(<DevicesPage {...switches} />);
      await waitFor(() => {
        expect(errorSpy).toHaveBeenCalledWith(
          "[LumaSync] Devices: loading room-map placements failed:",
          expect.any(Error),
        );
      });
    } finally {
      vi.mocked(shellStore.load).mockResolvedValue({ roomMap: null } as never);
      errorSpy.mockRestore();
    }
  });
});
