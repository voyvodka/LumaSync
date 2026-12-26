// Rust writes the chosen area as well: a deleted one is none any more, and an undone delete is one again
// under a new id. The page showed the area it had chosen itself, and kept it.

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HUE_CREDENTIAL_STATUS } from "@/shared/contracts/hue";
import type { ShellState } from "@/shared/contracts/shell";
import type * as hueOnboardingApiModule from "../../hueOnboardingApi";
import { __resetHueHealthStoreForTests } from "../hueHealthStore";
import { useHueOnboardingCore } from "../useHueOnboardingCore";

const store = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  listeners: new Set<(saved: Record<string, unknown>) => void>(),
  /** Holds the window's own saves until released. */
  gate: null as Promise<void> | null,
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => ({ ...store.state }),
    onSaved: (listener: (saved: Record<string, unknown>) => void) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    save: async (partial: Record<string, unknown>) => {
      await store.gate;
      written(partial);
    },
  },
}));

const BRIDGE = { id: "bridge-1", ip: "192.168.1.20", name: "Bridge" };
const area = (id: string) => ({ id, name: id, roomName: null, kind: "screen", channelCount: 1, lightCount: 1, activeStreamer: false });
const listAreasMock = vi.fn<typeof hueOnboardingApiModule.listHueEntertainmentAreas>();

vi.mock("../../hueOnboardingApi", () => ({
  listHueEntertainmentAreas: (...args: Parameters<typeof listAreasMock>) => listAreasMock(...args),
  validateHueCredentials: vi.fn<typeof hueOnboardingApiModule.validateHueCredentials>().mockResolvedValue({
    status: { code: "HUE_CREDENTIAL_VALID", message: "ok", details: null },
    valid: true,
  }),
}));

function written(partial: Partial<ShellState>) {
  store.state = { ...store.state, ...partial };
  for (const listener of store.listeners) listener(partial);
}

async function opened() {
  const { result } = renderHook(() => useHueOnboardingCore());
  await waitFor(() => expect(result.current.state.areasRead).toBe(true));
  expect(result.current.state.selectedAreaId).toBe("area-1");
  return result;
}

describe("useHueOnboardingCore, the chosen area in the settings", () => {
  beforeEach(() => {
    __resetHueHealthStoreForTests();
    store.listeners.clear();
    store.gate = null;
    store.state = { lastHueBridge: BRIDGE, credentialStorageBackend: "keychain", lastHueAreaId: "area-1" };
    listAreasMock.mockResolvedValue({ status: { code: "HUE_AREA_LIST_OK", message: "ok", details: null }, areas: [area("area-1"), area("area-2")] });
  });

  it("follows it when Rust takes it out, and when Rust puts another in its place", async () => {
    const result = await opened();
    act(() => written({ lastHueAreaId: undefined }));
    expect(result.current.state.selectedAreaId).toBeNull();
    act(() => written({ lastHueAreaId: "area-1b" }));
    expect(result.current.state.selectedAreaId).toBe("area-1b");
  });

  it("is not moved by the save of anything else", async () => {
    const result = await opened();
    act(() => written({ language: "tr" }));
    expect(result.current.state.selectedAreaId).toBe("area-1");
  });

  it("keeps the newer of two quick choices while the older one is still being saved", async () => {
    const result = await opened();
    let release = () => {};
    store.gate = new Promise((resolve) => (release = resolve));
    act(() => result.current.selectArea("area-2"));
    act(() => result.current.selectArea("area-1"));
    await act(async () => release());
    expect(result.current.state.selectedAreaId).toBe("area-1");
  });

  it("takes the list a change was answered with, and keeps its own when none was read", async () => {
    const result = await opened();
    const answer = { code: "HUE_AREA_SAVED", message: "", details: null };
    act(() => result.current.takeAreaAnswer({ ...answer, areas: [area("area-1")] }));
    expect(result.current.state.areaGroups.flatMap(({ areas }) => areas.map(({ id }) => id))).toEqual(["area-1"]);
    act(() => result.current.takeAreaAnswer({ ...answer, areas: null }));
    expect(result.current.state.areaGroups).toHaveLength(1);
  });

  it("asks for a new pairing when a change is answered with a refused key", async () => {
    const result = await opened();
    act(() => result.current.takeAreaAnswer({ code: "AUTH_INVALID_RE_PAIR_REQUIRED", message: "", details: null, areas: null }));
    expect(result.current.state.credentialState).toBe(HUE_CREDENTIAL_STATUS.NEEDS_REPAIR);
  });
});
