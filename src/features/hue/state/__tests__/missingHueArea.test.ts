import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as hueOnboardingApiModule from "../../hueOnboardingApi";
import { __setMissingHueAreaForTests, noteHueAreas, useFollowMissingHueArea, useMissingHueArea } from "../missingHueArea";

const listMock = vi.fn<typeof hueOnboardingApiModule.listHueEntertainmentAreas>();
vi.mock("../../hueOnboardingApi", () => ({
  listHueEntertainmentAreas: (...args: Parameters<typeof listMock>) => listMock(...args),
}));

const file = vi.hoisted(() => ({ state: {} as Record<string, unknown>, listeners: new Set<(saved: object) => void>() }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => ({ ...file.state }),
    onSaved: (listener: (saved: object) => void) => {
      file.listeners.add(listener);
      return () => file.listeners.delete(listener);
    },
  },
}));
const save = (partial: Record<string, unknown>) =>
  act(async () => {
    file.state = { ...file.state, ...partial };
    for (const listener of file.listeners) listener(partial);
  });

const PAIRED = { lastHueBridge: { id: "b", ip: "192.168.1.2", name: "Bridge" }, credentialStorageBackend: "keychain" };
const EMPTY = { status: { code: "HUE_AREA_LIST_EMPTY" as const, message: "", details: null }, areas: [] };
const SOME = { status: { code: "HUE_AREA_LIST_OK" as const, message: "", details: null }, areas: [] };
const SILENT = { status: { code: "HUE_AREA_LIST_FAILED" as const, message: "", details: null }, areas: [] };

const follow = () =>
  renderHook(() => {
    useFollowMissingHueArea();
    return useMissingHueArea();
  });

describe("what a paired bridge lacks", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __setMissingHueAreaForTests(null);
    file.listeners.clear();
    file.state = { ...PAIRED };
    listMock.mockResolvedValue(EMPTY);
  });

  it.each([
    ["one to be made, where the bridge has none", EMPTY, "create"],
    ["one to be chosen, where it has some", SOME, "choose"],
    ["one to be chosen, while it does not answer", SILENT, "choose"],
  ] as const)("is %s", async (_what, list, expected) => {
    listMock.mockResolvedValue(list);
    const { result } = follow();
    await waitFor(() => expect(listMock).toHaveBeenCalledWith("192.168.1.2", ""));
    await waitFor(() => expect(result.current).toBe(expected));
  });

  it.each([
    ["with an area chosen", { ...PAIRED, lastHueAreaId: "tv" }],
    ["with no bridge paired", {}],
    ["with a bridge found and no key", { lastHueBridge: PAIRED.lastHueBridge }],
  ])("is nothing %s, and the bridge is not asked", async (_what, state) => {
    file.state = state;
    const { result } = follow();
    await act(async () => {});
    expect(result.current).toBeNull();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("goes once an area is chosen, comes back when it is deleted, and minds no other save", async () => {
    const { result } = follow();
    await waitFor(() => expect(result.current).toBe("create"));
    await save({ lastHueAreaId: "tv" });
    expect(result.current).toBeNull();
    listMock.mockClear();
    await save({ language: "tr" });
    expect(listMock).not.toHaveBeenCalled();
    await save({ lastHueAreaId: undefined });
    await waitFor(() => expect(result.current).toBe("create"));
  });

  it("takes the Hue page's word for how many there are, but not while none is missing", async () => {
    const { result } = follow();
    await waitFor(() => expect(result.current).toBe("create"));
    act(() => noteHueAreas(2));
    expect(result.current).toBe("choose");
    await save({ lastHueAreaId: "tv" });
    act(() => noteHueAreas(0));
    expect(result.current).toBeNull();
  });
});
