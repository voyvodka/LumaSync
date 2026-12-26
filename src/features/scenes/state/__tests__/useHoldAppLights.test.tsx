import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const holdAppLights = vi.hoisted(() => vi.fn<(held: boolean, reason: string) => Promise<void>>(() => Promise.resolve()));
vi.mock("@/features/app-light/appLightApi", () => ({ holdAppLights }));

import { __resetScenesForTests, setSceneEdit } from "../scenesStore";
import { useHoldAppLights, useHoldForLedSetup } from "../useHoldAppLights";

const edit = { sceneId: null, name: "", before: { mode: { kind: "off" as const }, smoothing: "moderate" as const, forApp: false } };
const told = () => holdAppLights.mock.calls.map(([held]) => held);

afterEach(() => {
  __resetScenesForTests();
  holdAppLights.mockClear();
});

describe("useHoldAppLights", () => {
  it("holds while a scene is edited in a window that can be seen, and says so once at the start", () => {
    const { rerender } = renderHook(({ visible }) => useHoldAppLights(visible), { initialProps: { visible: true } });
    expect(told()).toEqual([false]);

    act(() => setSceneEdit(edit));
    // Left open behind the tray, it would keep every app's light off for good.
    rerender({ visible: false });
    rerender({ visible: true });
    act(() => setSceneEdit(null));

    expect(told().slice(1)).toEqual([true, false, true, false]);
  });
});

it("holds for LED Setup by a word of its own, so neither lets go for the other", () => {
  const { rerender } = renderHook(({ open }) => useHoldForLedSetup(open), { initialProps: { open: false } });
  rerender({ open: true });
  expect(holdAppLights.mock.calls).toEqual([[false, "ledSetup"], [true, "ledSetup"]]);
});
