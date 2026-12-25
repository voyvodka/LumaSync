import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LightingControlActions } from "@/features/mode/state/lightingControl";
import { __resetScenesForTests, setSceneEdit } from "@/features/scenes/state/scenesStore";
import type { LightingModeConfig } from "@/shared/contracts/mode";

import { useStageChange } from "../useStageChange";

const dimmed: LightingModeConfig = { kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 0.2 } };

afterEach(() => act(() => __resetScenesForTests()));

describe("useStageChange", () => {
  it("dims the user's brightness, and the scene's while one is being made or edited", () => {
    const changeMode = vi.fn<LightingControlActions["changeMode"]>();
    const { result } = renderHook(() => useStageChange(changeMode, true));

    result.current(dimmed);
    expect(changeMode).toHaveBeenLastCalledWith(dimmed);

    act(() => setSceneEdit({ sceneId: null, name: "", before: { mode: dimmed, smoothing: "moderate", forApp: false } }));
    result.current(dimmed);
    expect(changeMode).toHaveBeenLastCalledWith(dimmed, { level: 0.2, adjusts: true });

    act(() => setSceneEdit(null));
    result.current(dimmed);
    expect(changeMode).toHaveBeenLastCalledWith(dimmed);
  });

  it("sends another mode as a step of the edit, and the lights turned on or off as a choice", () => {
    const changeMode = vi.fn<LightingControlActions["changeMode"]>();
    const { result, rerender } = renderHook(({ lit }) => useStageChange(changeMode, lit), { initialProps: { lit: true } });
    act(() => setSceneEdit({ sceneId: null, name: "", before: { mode: dimmed, smoothing: "moderate", forApp: true } }));

    result.current({ kind: "effect" });
    expect(changeMode).toHaveBeenLastCalledWith({ kind: "effect" }, { level: null, adjusts: true });
    result.current({ kind: "off" });
    expect(changeMode).toHaveBeenLastCalledWith({ kind: "off" });
    rerender({ lit: false });
    result.current({ kind: "solid" });
    expect(changeMode).toHaveBeenLastCalledWith({ kind: "solid" });
  });
});
