import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { HueOffBehavior } from "@/shared/contracts/hue";
import type { UpdateLightStatusCode } from "@/shared/contracts/lights";
import { hueRow, lightsNow, stripRow } from "@/test/lights";

const updateLight = vi.hoisted(() => vi.fn<typeof lightsApi.updateLight>());
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), updateLight }));
vi.mock("@/features/lights/lightsEventsApi", () => ({ listenLightsChanged: () => new Promise(() => {}) }));

import { useHueOffBehavior } from "../useHueOffBehavior";

const area = (afterOff: HueOffBehavior) => lightsNow(stripRow(), hueRow("ready", { afterOff }));
const answer = (code: UpdateLightStatusCode, saved: HueOffBehavior) => ({ status: { code, message: "", details: null }, snapshot: area(saved) });

describe("useHueOffBehavior", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    updateLight.mockReset();
    act(() => lightsStore.store.set({ snapshot: null }));
  });

  function mounted() {
    act(() => void lightsStore.ingest(area("turnOff")));
    return renderHook(() => useHueOffBehavior());
  }

  it("says nothing before the area is known, and then what is saved of it, whoever saves it", () => {
    const { result } = renderHook(() => useHueOffBehavior());
    expect(result.current[0]).toBeNull();
    act(() => void lightsStore.ingest(area("restore")));
    expect(result.current[0]).toBe("restore");
    act(() => void lightsStore.ingest(area("turnOff")));
    expect(result.current[0]).toBe("turnOff");
  });

  it("saves the pick on the Hue area by its id, and shows it meanwhile", async () => {
    let land: () => void = () => {};
    updateLight.mockReturnValueOnce(new Promise((resolve) => (land = () => resolve(answer("LIGHT_UPDATED", "restore")))));
    const { result } = mounted();
    act(() => result.current[1]("restore"));
    expect(updateLight).toHaveBeenCalledExactlyOnceWith("hue", { afterOff: "restore" });
    expect(result.current[0]).toBe("restore");
    await act(async () => land());
    expect(result.current[0]).toBe("restore");
  });

  // The second rollback put back the first click's value, which was never saved.
  it("goes back to what is saved when two quick choices both fail", async () => {
    updateLight.mockRejectedValueOnce(new Error("disk full")).mockImplementationOnce(async () => answer("LIGHT_NOT_SAVED", "turnOff"));
    const { result } = mounted();

    act(() => result.current[1]("restore"));
    act(() => result.current[1]("turnOff"));
    await act(async () => {});

    expect(result.current[0]).toBe("turnOff");
  });

  it("keeps the newest choice when an older save fails behind it", async () => {
    let failFirst: (error: Error) => void = () => {};
    updateLight
      .mockReturnValueOnce(new Promise((_, reject) => (failFirst = reject)))
      .mockImplementationOnce(async () => answer("LIGHT_UPDATED", "restore"));
    const { result } = mounted();

    act(() => result.current[1]("turnOff"));
    await act(async () => result.current[1]("restore"));
    await act(async () => failFirst(new Error("disk full")));

    expect(result.current[0]).toBe("restore");
  });
});
