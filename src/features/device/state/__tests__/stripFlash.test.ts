import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type * as lightsApi from "@/features/lights/lightsApi";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { BlinkLightStatusCode } from "@/shared/contracts/lights";
import { lightsNow, stripRow } from "@/test/lights";

const blinkLight = vi.hoisted(() => vi.fn<typeof lightsApi.blinkLight>());
vi.mock("@/features/lights/lightsApi", () => ({ getLights: () => new Promise(() => {}), blinkLight }));

import { flashStrip, markStripLit, useStripUnlit } from "../stripFlash";

const answers = (code: BlinkLightStatusCode) =>
  blinkLight.mockResolvedValueOnce({ status: { code, message: "", details: null }, snapshot: lightsNow(stripRow("ready")) });

describe("flashStrip", () => {
  it.each([
    ["LIGHT_BLINKED", "lit"],
    ["LIGHT_NOT_REACHED", "notSent"],
    ["LIGHT_BUSY", "busy"],
    ["LIGHT_NOT_FOUND", "failed"],
  ] as const)("blinks that strip alone: %s is %s", async (code, outcome) => {
    answers(code);
    expect(await flashStrip("desk")).toBe(outcome);
    expect(blinkLight).toHaveBeenLastCalledWith("desk");
  });

  it("takes the list the answer brings, and says a call that failed", async () => {
    answers("LIGHT_BLINKED");
    await flashStrip("desk");
    expect(lightsStore.store.get().snapshot?.lights[0]?.state).toBe("ready");

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    blinkLight.mockRejectedValueOnce(new Error("not allowed"));
    expect(await flashStrip("desk")).toBe("failed");
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe("the strips that did not light", () => {
  it("are remembered per strip until one lights", () => {
    const { result } = renderHook(() => ({ a: useStripUnlit("flash-a"), b: useStripUnlit("flash-b") }));
    expect(result.current).toEqual({ a: false, b: false });
    act(() => markStripLit("flash-a", false));
    expect(result.current).toEqual({ a: true, b: false });
    act(() => markStripLit("flash-a", true));
    expect(result.current).toEqual({ a: false, b: false });
  });
});
