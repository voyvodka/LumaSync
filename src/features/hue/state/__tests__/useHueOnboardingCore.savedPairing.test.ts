// The saved pairing while the card shows something else: another bridge's address typed, a
// pairing run cancelled or refused. The key is still stored, so it has to come back.

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HUE_CREDENTIAL_STATUS, HUE_FORGET_STATUS, type HuePairBridgeResponse } from "@/shared/contracts/hue";
import type { ShellState } from "@/shared/contracts/shell";
import { __resetHueHealthStoreForTests } from "../hueHealthStore";
import { useHueOnboardingCore } from "../useHueOnboardingCore";
import type * as hueOnboardingApiModule from "../../hueOnboardingApi";

const shellLoadMock = vi.fn<() => Promise<Partial<ShellState>>>();
const shellSaveMock = vi.fn<(partial: Partial<ShellState>) => Promise<void>>();
const discoverBridgesMock = vi.fn<typeof hueOnboardingApiModule.discoverHueBridges>();
const forgetBridgeMock = vi.fn<typeof hueOnboardingApiModule.forgetHueBridge>();
const migrateMock = vi.fn<typeof hueOnboardingApiModule.migrateHueCredentials>();
const pairBridgeMock = vi.fn<typeof hueOnboardingApiModule.pairHueBridge>();
const validateCredentialsMock = vi.fn<typeof hueOnboardingApiModule.validateHueCredentials>();
const verifyIpMock = vi.fn<typeof hueOnboardingApiModule.verifyHueBridgeIp>();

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
  forgetHueBridge: (...args: Parameters<typeof forgetBridgeMock>) => forgetBridgeMock(...args),
  listHueEntertainmentAreas: vi.fn<typeof hueOnboardingApiModule.listHueEntertainmentAreas>().mockResolvedValue({
    status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null },
    areas: [],
  }),
  migrateHueCredentials: (...args: Parameters<typeof migrateMock>) => migrateMock(...args),
  pairHueBridge: (...args: Parameters<typeof pairBridgeMock>) => pairBridgeMock(...args),
  validateHueCredentials: (...args: Parameters<typeof validateCredentialsMock>) => validateCredentialsMock(...args),
  verifyHueBridgeIp: (...args: Parameters<typeof verifyIpMock>) => verifyIpMock(...args),
}));

const LIVING = { id: "001788fffe7e57b1", ip: "192.168.1.20", name: "Living room" };
const OFFICE = { id: "001788fffe000002", ip: "192.168.1.30", name: "Office" };

const refusal = (code: HuePairBridgeResponse["status"]["code"]): HuePairBridgeResponse => ({
  status: { code, message: code, details: null },
  credentials: null,
});

const savedBridges = () =>
  shellSaveMock.mock.calls.flatMap(([partial]) => (partial.lastHueBridge ? [partial.lastHueBridge.id] : []));

async function pairedCore() {
  const { result } = renderHook(() => useHueOnboardingCore());
  await waitFor(() => expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.VALID));
  const key = result.current.state.credentials;
  expect(key?.username).toBe("living-key");
  return { result, key };
}

type Core = Awaited<ReturnType<typeof pairedCore>>["result"];

async function typeAddress(result: Core, bridge: typeof LIVING) {
  verifyIpMock.mockResolvedValue({ status: { code: "HUE_IP_VALID", message: "ok", details: null }, bridge });
  act(() => {
    result.current.setManualIp(bridge.ip);
  });
  await act(async () => {
    await result.current.submitManualIp();
  });
}

const cancel = (result: Core) =>
  act(async () => {
    result.current.selectBridge(null);
  });

describe("useHueOnboardingCore — what counts as paired", () => {
  // The place of a key without a bridge to use it on is no pairing: the room map said so, and this page did not.
  it("asks nothing of a bridge that is not saved, whatever is said of its key", async () => {
    vi.clearAllMocks();
    __resetHueHealthStoreForTests();
    shellLoadMock.mockResolvedValue({ credentialStorageBackend: "keychain", lastHueAreaId: "area-1" });
    const { result } = renderHook(() => useHueOnboardingCore());
    await waitFor(() => expect(result.current.state.selectedAreaId).toBe("area-1"));
    expect(result.current.state.credentials).toBeNull();
    expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.UNKNOWN);
  });
});

describe("useHueOnboardingCore — the saved pairing comes back", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetHueHealthStoreForTests();
    shellLoadMock.mockResolvedValue({ lastHueBridge: LIVING, hueAppKey: "living-key", hueClientKey: "AABB" });
    shellSaveMock.mockResolvedValue(undefined);
    validateCredentialsMock.mockResolvedValue({
      status: { code: "HUE_CREDENTIAL_VALID", message: "ok", details: null },
      valid: true,
    });
  });

  it("when another bridge's typed address is cancelled", async () => {
    const { result, key } = await pairedCore();
    await typeAddress(result, OFFICE);
    expect(result.current.state).toMatchObject({ selectedBridgeId: OFFICE.id, credentials: null });

    await cancel(result);

    expect(result.current.state).toMatchObject({
      selectedBridgeId: LIVING.id,
      credentials: key,
      credentialState: HUE_CREDENTIAL_STATUS.VALID,
    });
  });

  it("and another bridge's address, typed again, never becomes the saved bridge", async () => {
    const { result } = await pairedCore();

    await typeAddress(result, OFFICE);
    await cancel(result);
    await typeAddress(result, OFFICE);
    await typeAddress(result, { ...OFFICE, ip: "192.168.1.31" });

    expect(result.current.state).toMatchObject({ selectedBridgeId: OFFICE.id, credentials: null });
    expect(savedBridges()).toEqual([]);
  });

  it("but not once it was forgotten", async () => {
    const { result } = await pairedCore();
    pairBridgeMock.mockResolvedValue(refusal("HUE_PAIRING_FAILED"));
    forgetBridgeMock.mockResolvedValue({ code: HUE_FORGET_STATUS.OK, message: "", details: null });
    await act(async () => {
      await result.current.pair();
    });
    await act(async () => {
      await result.current.forgetBridge();
    });
    await typeAddress(result, OFFICE);

    await cancel(result);

    expect(result.current.state).toMatchObject({ selectedBridgeId: null, credentials: null });
  });
});
