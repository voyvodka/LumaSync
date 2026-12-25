import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as stripFlash from "@/features/device/state/stripFlash";

const flashStrip = vi.hoisted(() => vi.fn<typeof stripFlash.flashStrip>());
vi.mock("@/features/device/state/stripFlash", () => ({ flashStrip }));

import { useStripBlink } from "../useStripBlink";

beforeEach(() => void flashStrip.mockReset().mockResolvedValue("lit"));

describe("useStripBlink", () => {
  it("blinks the saved strip, and is busy on the drawing that asked", async () => {
    let lit: (outcome: "lit") => void = () => {};
    flashStrip.mockReturnValueOnce(new Promise((resolve) => (lit = resolve)));
    const { result } = renderHook(() => useStripBlink());
    act(() => void result.current.blink("tv", "strip-1"));
    expect(flashStrip).toHaveBeenCalledExactlyOnceWith("strip-1");
    expect(result.current.busyId).toBe("tv");
    await act(async () => lit("lit"));
    expect(result.current).toMatchObject({ busyId: null, failure: null });
  });

  it("says on the drawing why it did not blink, until the next press", async () => {
    flashStrip.mockResolvedValueOnce("notSent");
    const { result } = renderHook(() => useStripBlink());
    await act(() => result.current.blink("usb-s1", "strip-1"));
    expect(result.current.failure).toEqual({ id: "usb-s1", outcome: "notSent" });
    await act(() => result.current.blink("usb-s1", "strip-1"));
    expect(result.current.failure).toBeNull();
  });

  // It blinked the first strip enabled instead: another strip than the one asked about.
  it("blinks nothing for a drawing that is no saved strip", async () => {
    const { result } = renderHook(() => useStripBlink());
    await act(() => result.current.blink("tv", null));
    expect(flashStrip).not.toHaveBeenCalled();
    expect(result.current.failure).toEqual({ id: "tv", outcome: "failed" });
  });
});
