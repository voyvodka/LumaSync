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
    const { result } = renderHook(() => useStageChange(changeMode));

    result.current(dimmed);
    expect(changeMode).toHaveBeenLastCalledWith(dimmed);

    act(() => setSceneEdit({ sceneId: null, name: "", before: { mode: dimmed, smoothing: "moderate" } }));
    result.current(dimmed);
    expect(changeMode).toHaveBeenLastCalledWith(dimmed, { level: 0.2 });

    act(() => setSceneEdit(null));
    result.current(dimmed);
    expect(changeMode).toHaveBeenLastCalledWith(dimmed);
  });
});
