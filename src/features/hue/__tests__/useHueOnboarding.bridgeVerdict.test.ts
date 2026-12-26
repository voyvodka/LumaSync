// The page and the light's word say the same about the bridge: the health monitor's verdict on the
// saved bridge reaches the card, and a silent bridge is never taken for a refused key.

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  HUE_CREDENTIAL_STATUS,
  HUE_RUNTIME_STATES,
  type HueCredentialBackend,
} from "@/shared/contracts/hue";
import { HUE_BRIDGE_VERDICT, type HueBridgeVerdict } from "@/shared/contracts/hueHealth";
import type { ShellState } from "@/shared/contracts/shell";
import { deriveHueBridgeCardState } from "../model/hueBridgeCardState";
import { __resetHueHealthStoreForTests } from "../state/hueHealthStore";
import { useHueOnboarding } from "../useHueOnboarding";
import type * as hueOnboardingApiModule from "../hueOnboardingApi";
import { fakeHueHealthApi, publishHealth, resetHealth, runtimeStatus } from "./fakeHueHealth";

const shellLoadMock = vi.fn<() => Promise<Partial<ShellState>>>();
const shellSaveMock = vi.fn<(partial: Partial<ShellState>) => Promise<void>>();
const listAreasMock = vi.fn<typeof hueOnboardingApiModule.listHueEntertainmentAreas>();
const validateCredentialsMock = vi.fn<typeof hueOnboardingApiModule.validateHueCredentials>();
const verifyIpMock = vi.fn<typeof hueOnboardingApiModule.verifyHueBridgeIp>();

vi.mock("../hueHealthApi", async () => (await import("./fakeHueHealth")).fakeHueHealthApi);

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: () => () => {},
    load: () => shellLoadMock(),
    save: (...args: Parameters<typeof shellSaveMock>) => shellSaveMock(...args),
  },
}));

vi.mock("../hueOnboardingApi", () => ({
  checkHueStreamReadiness: vi.fn<typeof hueOnboardingApiModule.checkHueStreamReadiness>(),
  discoverHueBridges: vi.fn<typeof hueOnboardingApiModule.discoverHueBridges>(),
  forgetHueBridge: vi.fn<typeof hueOnboardingApiModule.forgetHueBridge>(),
  getHueAreaChannels: vi.fn<typeof hueOnboardingApiModule.getHueAreaChannels>().mockResolvedValue({
    status: { code: "HUE_AREA_CHANNELS_EMPTY", message: "", details: null },
    channels: [],
  }),
  getHueLightNames: vi.fn<typeof hueOnboardingApiModule.getHueLightNames>(),
  identifyHueLights: vi.fn<typeof hueOnboardingApiModule.identifyHueLights>(),
  listHueEntertainmentAreas: (...args: Parameters<typeof listAreasMock>) => listAreasMock(...args),
  migrateHueCredentials: vi.fn<typeof hueOnboardingApiModule.migrateHueCredentials>(),
  pairHueBridge: vi.fn<typeof hueOnboardingApiModule.pairHueBridge>(),
  validateHueCredentials: (...args: Parameters<typeof validateCredentialsMock>) => validateCredentialsMock(...args),
  verifyHueBridgeIp: (...args: Parameters<typeof verifyIpMock>) => verifyIpMock(...args),
}));

const BRIDGE = { id: "001788fffe7e57b1", ip: "192.168.1.20", name: "Living room" };
const OTHER = { id: "001788fffe000002", ip: "192.168.1.30", name: "Office" };
const AREA = { id: "area-1", name: "Living room", roomName: null, kind: "screen", channelCount: 2, lightCount: 2, activeStreamer: false };

type Validation = Awaited<ReturnType<typeof hueOnboardingApiModule.validateHueCredentials>>;
const answer = (code: Validation["status"]["code"]): Validation => ({
  status: { code, message: code, details: null },
  valid: code === "HUE_CREDENTIAL_VALID",
});

type Hue = ReturnType<typeof useHueOnboarding>;
const card = (hue: Hue) =>
  deriveHueBridgeCardState({
    selectedBridgeId: hue.selectedBridgeId,
    runtimeStatus: hue.runtimeStatus,
    runtimeStatusUnavailable: false,
    hueStatus: hue.status,
    credentialState: hue.credentialState,
    hasCredentials: hue.credentials !== null,
    bridgeUnreachable: hue.bridgeUnreachable,
    isPairing: hue.isPairing,
    selectedAreaId: hue.selectedAreaId,
    isReadinessStale: hue.isReadinessStale,
    readinessPassed: false,
    areaHeldByAnotherApp: false,
    leftOutReason: null,
  });

/** One probe, as the monitor publishes it: under way, then answered. */
async function probe(verdict: HueBridgeVerdict) {
  await act(async () => {
    publishHealth({ bridge: { probing: true } });
  });
  await act(async () => {
    publishHealth({ bridge: { probing: false, verdict } });
  });
}

async function opened(expected: ReturnType<typeof card>) {
  const { result } = renderHook(() => useHueOnboarding());
  await waitFor(() => expect(card(result.current)).toBe(expected));
  return result;
}

const savedCredentialStatuses = () =>
  shellSaveMock.mock.calls.flatMap(([partial]) => (partial.hueCredentialStatus ? [partial.hueCredentialStatus] : []));

describe("useHueOnboarding — the monitor's verdict on the saved bridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetHueHealthStoreForTests();
    resetHealth();
    shellLoadMock.mockResolvedValue({
      lastHueBridge: BRIDGE,
      lastHueAreaId: AREA.id,
      credentialStorageBackend: "keychain" satisfies HueCredentialBackend,
      hueCredentialStatus: HUE_CREDENTIAL_STATUS.VALID,
    });
    shellSaveMock.mockResolvedValue(undefined);
    listAreasMock.mockResolvedValue({
      status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null },
      areas: [AREA],
    });
    validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_VALID"));
  });

  it("turns the open card offline when the bridge goes silent", async () => {
    const result = await opened("idle");

    await probe(HUE_BRIDGE_VERDICT.UNREACHABLE);

    expect(card(result.current)).toBe("offline");
    expect(savedCredentialStatuses()).toEqual([HUE_CREDENTIAL_STATUS.VALID]);
  });

  it("brings the card and its areas back when the bridge answers again", async () => {
    validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_CHECK_FAILED"));
    resetHealth({ bridge: { verdict: HUE_BRIDGE_VERDICT.UNREACHABLE } });
    const result = await opened("offline");
    expect(savedCredentialStatuses()).toEqual([]);

    validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_VALID"));
    await probe(HUE_BRIDGE_VERDICT.REACHABLE);

    expect(card(result.current)).toBe("idle");
    expect(result.current.selectedArea?.id).toBe(AREA.id);
  });

  it("does not call the bridge silent over one failed readiness read", async () => {
    const result = await opened("idle");

    await act(async () => {
      publishHealth({
        area: {
          areaId: AREA.id,
          status: { code: "HUE_STREAM_READINESS_FAILED", message: "", details: null },
          readiness: { ready: false, reasons: [] },
          checkedAtMs: Date.now(),
        },
      });
    });

    expect(card(result.current)).toBe("idle");
  });

  it("does not hold a verdict from before the stream against a stream that runs", async () => {
    const result = await opened("idle");

    await act(async () => {
      publishHealth({
        bridge: { verdict: HUE_BRIDGE_VERDICT.UNREACHABLE },
        stream: { active: true, status: runtimeStatus(HUE_RUNTIME_STATES.STARTING, "HUE_STREAM_STARTING") },
      });
    });

    expect(result.current.bridgeUnreachable).toBe(false);
  });

  it("asks again, and says why, when the monitor finds the bridge refusing the key", async () => {
    const result = await opened("idle");
    validateCredentialsMock.mockResolvedValue(answer("HUE_BRIDGE_IDENTITY_MISMATCH"));

    await probe(HUE_BRIDGE_VERDICT.CREDENTIAL_REJECTED);

    expect(card(result.current)).toBe("pairingFailed");
  });

  it("has the monitor look again when Retry reaches a bridge it had given up on", async () => {
    validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_CHECK_FAILED"));
    resetHealth({ bridge: { verdict: HUE_BRIDGE_VERDICT.UNREACHABLE, gaveUp: true } });
    const result = await opened("offline");
    expect(fakeHueHealthApi.retryHueHealth).not.toHaveBeenCalled();

    validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_VALID"));
    await act(async () => {
      await result.current.recheckBridge();
    });

    expect(card(result.current)).toBe("idle");
    expect(fakeHueHealthApi.retryHueHealth).toHaveBeenCalledTimes(1);
  });

  // Asked before Retry was, that probe may still time out: Rust drops its answer once re-armed.
  it("has the monitor look again when Retry reaches the bridge while an older probe is out", async () => {
    validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_CHECK_FAILED"));
    const result = await opened("offline");
    await act(async () => {
      publishHealth({ bridge: { probing: true } });
    });

    validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_VALID"));
    await act(async () => {
      await result.current.recheckBridge();
    });

    expect(card(result.current)).toBe("idle");
    expect(fakeHueHealthApi.retryHueHealth).toHaveBeenCalledTimes(1);
  });

  describe("with another bridge on show", () => {
    async function typeAddress(result: { current: Hue }, bridge: typeof BRIDGE) {
      verifyIpMock.mockResolvedValue({ status: { code: "HUE_IP_VALID", message: "ok", details: null }, bridge });
      act(() => {
        result.current.setManualIp(bridge.ip);
      });
      await act(async () => {
        await result.current.submitManualIp();
      });
    }

    async function typeOther(result: { current: Hue }) {
      await typeAddress(result, OTHER);
      expect(card(result.current)).toBe("unpaired");
    }

    it("keeps the verdict off that bridge, and finds it on the saved one at Cancel", async () => {
      const result = await opened("idle");
      await typeOther(result);

      await probe(HUE_BRIDGE_VERDICT.UNREACHABLE);
      expect(card(result.current)).toBe("unpaired");

      validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_CHECK_FAILED"));
      await act(async () => {
        result.current.selectBridge(null);
      });
      expect(result.current.selectedBridgeId).toBe(BRIDGE.id);
      expect(card(result.current)).toBe("offline");
    });

    it.each([
      ["at Cancel", async (result: { current: Hue }) => act(async () => result.current.selectBridge(null))],
      ["when its own address is typed", (result: { current: Hue }) => typeAddress(result, BRIDGE)],
    ])("drops a late answer about the saved one, and asks again %s", async (_when, comeBack) => {
      const { result } = renderHook(() => useHueOnboarding());
      let finish: (value: Validation) => void = () => {};
      validateCredentialsMock.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      await waitFor(() => expect(card(result.current)).toBe("checkingCredentials"));
      await waitFor(() => expect(validateCredentialsMock).toHaveBeenCalledTimes(1));
      await typeOther(result);

      await act(async () => {
        finish(answer("HUE_CREDENTIAL_CHECK_FAILED"));
      });
      expect(card(result.current)).toBe("unpaired");
      expect(result.current.isValidatingCredential).toBe(false);

      validateCredentialsMock.mockResolvedValue(answer("HUE_CREDENTIAL_VALID"));
      await comeBack(result);
      expect(card(result.current)).toBe("idle");
    });
  });
});
