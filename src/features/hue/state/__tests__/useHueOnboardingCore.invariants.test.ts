import { act, renderHook, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HUE_CREDENTIAL_STATUS, type HueStreamReadinessStatusCode } from "@/shared/contracts/hue";
import { hueCredentialEvents } from "../../hueCredentialEvents";
import { __resetHueHealthStoreForTests } from "../hueHealthStore";
import { useHueOnboardingCore } from "../useHueOnboardingCore";
import type * as hueOnboardingApiModule from "../../hueOnboardingApi";

const shellLoadMock = vi.fn();
const shellSaveMock = vi.fn();
const discoverBridgesMock = vi.fn<typeof hueOnboardingApiModule.discoverHueBridges>();
const pairBridgeMock = vi.fn<typeof hueOnboardingApiModule.pairHueBridge>();
const listAreasMock = vi.fn<typeof hueOnboardingApiModule.listHueEntertainmentAreas>();
const validateCredentialsMock = vi.fn<typeof hueOnboardingApiModule.validateHueCredentials>();

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: () => shellLoadMock(),
    save: (...args: Parameters<typeof shellSaveMock>) => shellSaveMock(...args),
  },
}));

vi.mock("../../hueOnboardingApi", () => ({
  checkHueStreamReadiness: vi.fn<typeof hueOnboardingApiModule.checkHueStreamReadiness>(),
  discoverHueBridges: (...args: Parameters<typeof discoverBridgesMock>) => discoverBridgesMock(...args),
  listHueEntertainmentAreas: (...args: Parameters<typeof listAreasMock>) => listAreasMock(...args),
  migrateHueCredentials: vi.fn<typeof hueOnboardingApiModule.migrateHueCredentials>().mockResolvedValue({
    status: { code: "HUE_CREDENTIAL_MIGRATION_FAILED", message: "no keychain", details: null },
    backend: "plaintext-legacy",
  }),
  pairHueBridge: (...args: Parameters<typeof pairBridgeMock>) => pairBridgeMock(...args),
  validateHueCredentials: (...args: Parameters<typeof validateCredentialsMock>) => validateCredentialsMock(...args),
  verifyHueBridgeIp: vi.fn<typeof hueOnboardingApiModule.verifyHueBridgeIp>(),
}));

const BRIDGE = { id: "bridge-1", ip: "192.168.1.20", name: "Test Bridge" };

async function selectBridgeAndPair() {
  discoverBridgesMock.mockResolvedValue({
    status: { code: "HUE_DISCOVERY_OK", message: "ok", details: null },
    bridges: [BRIDGE],
  });

  const { result } = renderHook(() => useHueOnboardingCore());
  await waitFor(() => expect(shellLoadMock).toHaveBeenCalled());

  await act(async () => {
    await result.current.discover();
  });
  act(() => {
    result.current.selectBridge(BRIDGE.id);
  });
  await act(async () => {
    await result.current.pair();
  });

  return result;
}

describe("useHueOnboardingCore — credential invariants", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetHueHealthStoreForTests();
    shellLoadMock.mockResolvedValue({});
    shellSaveMock.mockResolvedValue(undefined);
    listAreasMock.mockResolvedValue({
      status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null },
      areas: [],
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("I1 — a silent bridge says nothing about the key", () => {
    it("marks the bridge unreachable and leaves the key's verdict open when the check fails at the network level", async () => {
      shellLoadMock.mockResolvedValue({ lastHueBridge: BRIDGE, hueAppKey: "app-key" });
      validateCredentialsMock.mockResolvedValue({
        status: { code: "HUE_CREDENTIAL_CHECK_FAILED", message: "offline", details: null },
        valid: false,
      });

      const { result } = renderHook(() => useHueOnboardingCore());

      await waitFor(() => expect(result.current.state.bridgeUnreachable).toBe(true));
      expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.UNKNOWN);
      expect(shellSaveMock).not.toHaveBeenCalled();
    });

    it("keeps the bridge reachable when the bridge answers and rejects the key", async () => {
      shellLoadMock.mockResolvedValue({ lastHueBridge: BRIDGE, hueAppKey: "app-key" });
      validateCredentialsMock.mockResolvedValue({
        status: { code: "HUE_CREDENTIAL_INVALID", message: "rejected", details: null },
        valid: false,
      });

      const { result } = renderHook(() => useHueOnboardingCore());

      await waitFor(() =>
        expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.NEEDS_REPAIR),
      );
      // A 403 is an auth problem, not an offline bridge — the card must show
      // the re-pair prompt rather than "offline".
      expect(result.current.state.bridgeUnreachable).toBe(false);
    });

    it("reads a validate call that itself rejects the same way", async () => {
      shellLoadMock.mockResolvedValue({ lastHueBridge: BRIDGE, hueAppKey: "app-key" });
      validateCredentialsMock.mockRejectedValue(new Error("ipc transport died"));

      const { result } = renderHook(() => useHueOnboardingCore());

      // A thrown IPC error is not a 403; rendering "credentials expired" here
      // would send the user to re-pair a bridge that is merely unreachable.
      await waitFor(() => expect(result.current.state.bridgeUnreachable).toBe(true));
      expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.UNKNOWN);
      expect(result.current.state.status?.code).toBe("HUE_CREDENTIAL_CHECK_FAILED");
    });
  });

  describe("a key refused mid-session", () => {
    const readiness = (code: HueStreamReadinessStatusCode) => ({
      status: { code, message: code, details: null },
      readiness: { ready: false, reasons: [] as string[] },
    });

    async function validatedCore() {
      shellLoadMock.mockResolvedValue({ lastHueBridge: BRIDGE, hueAppKey: "app-key" });
      validateCredentialsMock.mockResolvedValue({
        status: { code: "HUE_CREDENTIAL_VALID", message: "ok", details: null },
        valid: true,
      });
      const { result } = renderHook(() => useHueOnboardingCore());
      await waitFor(() =>
        expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.VALID),
      );
      return result;
    }

    it("moves the card to re-pair when a readiness poll comes back AUTH_INVALID_RE_PAIR_REQUIRED", async () => {
      const result = await validatedCore();

      act(() => {
        result.current.applyBackgroundReadiness("area-1", readiness("AUTH_INVALID_RE_PAIR_REQUIRED"), Date.now());
      });

      expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.NEEDS_REPAIR);
    });

    it("leaves a valid key alone when readiness fails for any other reason", async () => {
      const result = await validatedCore();

      act(() => {
        result.current.applyBackgroundReadiness("area-1", readiness("HUE_STREAM_READINESS_FAILED"), Date.now());
        result.current.applyBackgroundReadiness("area-1", readiness("HUE_STREAM_NOT_READY"), Date.now());
      });

      expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.VALID);
    });
  });

  describe("I3 — bridgeUnreachable is sticky on HUE_PAIRING_FAILED", () => {
    it("preserves an existing unreachable flag when pairing fails ambiguously", async () => {
      shellLoadMock.mockResolvedValue({ lastHueBridge: BRIDGE, hueAppKey: "app-key" });
      validateCredentialsMock.mockResolvedValue({
        status: { code: "HUE_CREDENTIAL_CHECK_FAILED", message: "offline", details: null },
        valid: false,
      });
      pairBridgeMock.mockResolvedValue({
        status: { code: "HUE_PAIRING_FAILED", message: "failed", details: null },
        credentials: null,
      });

      const { result } = renderHook(() => useHueOnboardingCore());
      await waitFor(() => expect(result.current.state.bridgeUnreachable).toBe(true));

      await act(async () => {
        await result.current.pair();
      });

      expect(result.current.state.bridgeUnreachable).toBe(true);
    });

    it("clears the flag when the bridge answers the pairing request", async () => {
      shellLoadMock.mockResolvedValue({ lastHueBridge: BRIDGE, hueAppKey: "app-key" });
      validateCredentialsMock.mockResolvedValue({
        status: { code: "HUE_CREDENTIAL_CHECK_FAILED", message: "offline", details: null },
        valid: false,
      });
      pairBridgeMock.mockResolvedValue({
        status: { code: "HUE_PAIRING_LINK_BUTTON_NOT_PRESSED", message: "press it", details: null },
        credentials: null,
      });

      const { result } = renderHook(() => useHueOnboardingCore());
      await waitFor(() => expect(result.current.state.bridgeUnreachable).toBe(true));

      await act(async () => {
        await result.current.pair();
      });

      expect(result.current.state.bridgeUnreachable).toBe(false);
    });

    it("does not invent an unreachable bridge when pairing fails from a clean slate", async () => {
      pairBridgeMock.mockResolvedValue({
        status: { code: "HUE_PAIRING_FAILED", message: "failed", details: null },
        credentials: null,
      });

      const result = await selectBridgeAndPair();

      expect(result.current.state.bridgeUnreachable).toBe(false);
      expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.NEEDS_REPAIR);
    });
  });
});

describe("useHueOnboardingCore — pairing announces itself", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetHueHealthStoreForTests();
    shellLoadMock.mockResolvedValue({});
    shellSaveMock.mockResolvedValue(undefined);
    listAreasMock.mockResolvedValue({
      status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null },
      areas: [],
    });
  });

  // Nothing else tells App a bridge was paired, so a missed emit leaves the
  // start-config mirror on null until the user happens to switch mode.
  it("emits once the credentials are persisted", async () => {
    pairBridgeMock.mockResolvedValue({
      status: { code: "HUE_PAIRING_OK", message: "ok", details: null },
      credentials: { username: "app-user", clientKey: "AABBCCDD" },
      credentialStorageBackend: "keychain",
    });
    const seen: string[] = [];
    const unsubscribe = hueCredentialEvents.subscribe((event) => seen.push(event.reason));

    await selectBridgeAndPair();

    expect(seen).toContain("paired");
    unsubscribe();
  });

  it("stays silent when the bridge refuses to pair", async () => {
    pairBridgeMock.mockResolvedValue({
      status: { code: "HUE_PAIRING_LINK_BUTTON_NOT_PRESSED", message: "press it", details: null },
      credentials: null,
    });
    const seen: string[] = [];
    const unsubscribe = hueCredentialEvents.subscribe((event) => seen.push(event.reason));

    await selectBridgeAndPair();

    expect(seen).not.toContain("paired");
    unsubscribe();
  });
});

describe("useHueOnboardingCore — an area choice whose save fails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetHueHealthStoreForTests();
    shellLoadMock.mockResolvedValue({});
    shellSaveMock.mockImplementation((partial: { lastHueAreaId?: string }) =>
      partial.lastHueAreaId === "area-1"
        ? Promise.reject(new Error("SHELL_STATE_WRITE_FAILED: disk full"))
        : Promise.resolve(undefined),
    );
  });

  it("logs the failed write, keeps the choice on screen, and announces nothing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen: string[] = [];
    const unsubscribe = hueCredentialEvents.subscribe((event) => seen.push(event.reason));
    const { result } = renderHook(() => useHueOnboardingCore());
    await waitFor(() => expect(shellLoadMock).toHaveBeenCalled());

    act(() => {
      result.current.selectArea("area-1");
    });

    await waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("saving the selected area failed"),
        expect.objectContaining({ message: expect.stringContaining("SHELL_STATE_WRITE_FAILED") }),
      ),
    );
    expect(result.current.state.selectedAreaId).toBe("area-1");
    expect(seen).not.toContain("area-selected");
    unsubscribe();
    errorSpy.mockRestore();
  });
});

describe("useHueOnboardingCore — an area listing that fails", () => {
  const AREA = {
    id: "area-1",
    name: "Living room",
    roomName: null,
    kind: "screen", channelCount: 2,
    lightCount: 2,
    activeStreamer: false,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    __resetHueHealthStoreForTests();
    shellLoadMock.mockResolvedValue({ lastHueBridge: BRIDGE, hueAppKey: "app-key", lastHueAreaId: "area-1" });
    shellSaveMock.mockResolvedValue(undefined);
    validateCredentialsMock.mockResolvedValue({
      status: { code: "HUE_CREDENTIAL_VALID", message: "ok", details: null },
      valid: true,
    });
    listAreasMock.mockResolvedValue({
      status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null },
      areas: [AREA],
    });
  });

  async function bootedWithSavedArea(wrapper?: typeof StrictMode) {
    const { result } = renderHook(() => useHueOnboardingCore(), { wrapper });
    await waitFor(() => expect(result.current.state.selectedAreaId).toBe("area-1"));
    await waitFor(() => expect(result.current.state.areaGroups).not.toHaveLength(0));
    shellSaveMock.mockClear();
    return result;
  }

  // The command answers a failure with the same empty list a bridge with no
  // areas gives; reading it as "no areas" deleted the saved one and greyed Start.
  it.each(["HUE_AREA_LIST_FAILED", "HUE_IP_INVALID"] as const)(
    "keeps the saved area and its row on %s, and shows the failure",
    async (code) => {
      const result = await bootedWithSavedArea();
      const seen: string[] = [];
      const unsubscribe = hueCredentialEvents.subscribe((event) => seen.push(event.reason));
      listAreasMock.mockResolvedValue({ status: { code, message: code, details: null }, areas: [] });

      await act(async () => {
        await result.current.refreshAreas();
      });

      expect(result.current.state.selectedAreaId).toBe("area-1");
      expect(result.current.state.areaGroups).not.toHaveLength(0);
      expect(result.current.state.isLoadingAreas).toBe(false);
      expect(result.current.state.status?.code).toBe(code);
      expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.VALID);
      expect(shellSaveMock).not.toHaveBeenCalledWith(expect.objectContaining({ lastHueAreaId: undefined }));
      expect(seen).not.toContain("area-selected");
      unsubscribe();
    },
  );

  it("moves the card to re-pair on a refused key, keeping the saved area", async () => {
    const result = await bootedWithSavedArea();
    listAreasMock.mockResolvedValue({
      status: { code: "AUTH_INVALID_RE_PAIR_REQUIRED", message: "refused", details: null },
      areas: [],
    });

    await act(async () => {
      await result.current.refreshAreas();
    });

    expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.NEEDS_REPAIR);
    expect(result.current.state.selectedAreaId).toBe("area-1");
    expect(shellSaveMock).not.toHaveBeenCalledWith(expect.objectContaining({ lastHueAreaId: undefined }));
  });

  // The same rule for the listing that follows a key check: boot, Retry, a rediscovery.
  it.each([
    ["HUE_AREA_LIST_FAILED", HUE_CREDENTIAL_STATUS.VALID],
    ["AUTH_INVALID_RE_PAIR_REQUIRED", HUE_CREDENTIAL_STATUS.NEEDS_REPAIR],
  ] as const)("keeps the areas when a re-check's listing answers %s", async (code, credentialState) => {
    const result = await bootedWithSavedArea();
    listAreasMock.mockResolvedValue({ status: { code, message: code, details: null }, areas: [] });

    await act(async () => {
      await result.current.recheckBridge();
    });

    expect(result.current.state.areaGroups).not.toHaveLength(0);
    expect(result.current.selectedArea?.id).toBe("area-1");
    expect(result.current.state.status?.code).toBe(code);
    expect(result.current.state.credentialState).toBe(credentialState);
  });

  // The first one listed used to be picked and saved without a word, which lit the lamps of another room.
  // StrictMode runs a state updater twice, so a write inside one is made twice.
  it("picks no other area when the stored one is gone, and says so once", async () => {
    const result = await bootedWithSavedArea(StrictMode);
    shellSaveMock.mockClear();
    listAreasMock.mockResolvedValue({ status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null }, areas: [{ ...AREA, id: "area-2" }] });
    const seen: string[] = [];
    const unsubscribe = hueCredentialEvents.subscribe((event) => seen.push(event.reason));

    await act(async () => {
      await result.current.refreshAreas();
    });

    expect(result.current.state.selectedAreaId).toBeNull();
    expect(result.current.state.areaGroups.flatMap((group) => group.areas)).toHaveLength(1);
    expect(shellSaveMock.mock.calls).toEqual([[{ lastHueAreaId: undefined }]]);
    expect(seen).toEqual(["area-selected"]);

    // Nor by opening the list, which reads the areas again.
    await act(async () => {
      await result.current.refreshAreas();
    });
    expect(result.current.state.selectedAreaId).toBeNull();
    expect(shellSaveMock).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("finds a stored area gone as the page opens", async () => {
    shellLoadMock.mockResolvedValue({ lastHueBridge: BRIDGE, hueAppKey: "app-key", lastHueAreaId: "area-gone" });
    const { result } = renderHook(() => useHueOnboardingCore(), { wrapper: StrictMode });
    await waitFor(() => expect(result.current.state.areaGroups).not.toHaveLength(0));
    expect(result.current.state.selectedAreaId).toBeNull();
    expect(shellSaveMock).toHaveBeenCalledWith({ lastHueAreaId: undefined });
    expect(shellSaveMock).not.toHaveBeenCalledWith({ lastHueAreaId: "area-1" });
  });

  // A key the bridge refuses is the usual way here, and a stream may still be on the area let go.
  it("picks none for the same bridge paired again after its area was let go", async () => {
    const result = await bootedWithSavedArea();
    const [other, first] = [{ ...AREA, id: "area-2" }, { ...AREA, id: "area-3" }];
    listAreasMock.mockResolvedValue({ status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null }, areas: [other, first] });
    await act(async () => {
      await result.current.refreshAreas();
    });
    expect(result.current.state.selectedAreaId).toBeNull();
    shellSaveMock.mockClear();
    pairBridgeMock.mockResolvedValue({
      status: { code: "HUE_PAIRING_OK", message: "Paired.", details: null },
      credentials: { username: "fresh", clientKey: "psk" },
      credentialStorageBackend: "keychain",
    });

    await act(async () => {
      await result.current.pair();
    });

    expect(result.current.state.credentials?.username).toBe("fresh");
    expect(result.current.state.areaGroups.flatMap((group) => group.areas)).toHaveLength(2);
    expect(result.current.state.selectedAreaId).toBeNull();
    expect(shellSaveMock).not.toHaveBeenCalledWith({ lastHueAreaId: "area-2" });
  });

  // Rust re-applies the running mode on every save that names the area.
  it("announces but does not save an area that is already the stored one", async () => {
    const result = await bootedWithSavedArea();
    const seen: string[] = [];
    const unsubscribe = hueCredentialEvents.subscribe((event) => seen.push(event.reason));

    await act(async () => {
      await result.current.refreshAreas();
    });

    expect(shellSaveMock).not.toHaveBeenCalled();
    expect(seen).toEqual(["area-selected"]);
    unsubscribe();
  });

  it("saves the area on show again when its own save had failed", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await bootedWithSavedArea();
    listAreasMock.mockResolvedValue({
      status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null },
      areas: [AREA, { ...AREA, id: "area-2" }],
    });
    shellSaveMock.mockRejectedValueOnce(new Error("SHELL_STATE_WRITE_FAILED: disk full"));
    await act(async () => {
      result.current.selectArea("area-2");
    });
    shellSaveMock.mockClear();

    await act(async () => {
      await result.current.refreshAreas();
    });

    expect(shellSaveMock.mock.calls).toEqual([[{ lastHueAreaId: "area-2" }]]);
    errorSpy.mockRestore();
  });

  it("still clears the area when the bridge answers that it has none", async () => {
    const result = await bootedWithSavedArea();
    listAreasMock.mockResolvedValue({
      status: { code: "HUE_AREA_LIST_EMPTY", message: "none", details: null },
      areas: [],
    });

    await act(async () => {
      await result.current.refreshAreas();
    });

    expect(result.current.state.selectedAreaId).toBeNull();
    expect(shellSaveMock).toHaveBeenCalledWith(expect.objectContaining({ lastHueAreaId: undefined }));
  });
});
