import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { WledDiscoveryResponse } from "@/shared/contracts/device";

import { useWledBrowse } from "../useWledBrowse";

const ok = (...ips: string[]): WledDiscoveryResponse => ({
  status: { code: "WLED_BROWSE_OK", message: "ok", details: null },
  devices: ips.map((ip) => ({ ip, ledCount: 30 })),
});

describe("useWledBrowse", () => {
  it("pages open during a browse share it, and each opening after it browses again", async () => {
    let answer: (found: WledDiscoveryResponse) => void = () => {};
    const browse = vi.fn<() => Promise<WledDiscoveryResponse>>(() => new Promise((resolve) => (answer = resolve)));
    const first = renderHook(({ active }) => useWledBrowse(active, browse), { initialProps: { active: true } });
    const second = renderHook(() => useWledBrowse(true, browse));
    expect(browse).toHaveBeenCalledTimes(1);
    expect(first.result.current.browsing).toBe(true);

    await act(async () => answer(ok("10.0.0.5")));
    expect(first.result.current).toMatchObject({ browsing: false, ended: "found", devices: [{ ip: "10.0.0.5", ledCount: 30 }] });
    expect(second.result.current.devices).toHaveLength(1);

    first.rerender({ active: false });
    first.rerender({ active: true });
    expect(browse).toHaveBeenCalledTimes(2);
    // The shared browse is module state: it ends here, not in the next test.
    await act(async () => answer(ok()));
  });

  it("searches again when asked, and forgets how the last one ended meanwhile", async () => {
    const answers: ((found: WledDiscoveryResponse) => void)[] = [];
    const browse = vi.fn<() => Promise<WledDiscoveryResponse>>(() => new Promise((resolve) => answers.push(resolve)));
    const hook = renderHook(() => useWledBrowse(true, browse));
    await act(async () => answers[0]!(ok()));
    expect(hook.result.current).toMatchObject({ browsing: false, ended: "none" });

    act(() => hook.result.current.again());
    expect(hook.result.current).toMatchObject({ browsing: true, ended: null });
    await act(async () => answers[1]!(ok("10.0.0.5")));
    expect(hook.result.current).toMatchObject({ browsing: false, ended: "found" });
    expect(browse).toHaveBeenCalledTimes(2);
  });

  it("stops searching when it goes inactive mid-browse, and ignores the answer that lands after", async () => {
    let answer: (found: WledDiscoveryResponse) => void = () => {};
    const browse = vi.fn<() => Promise<WledDiscoveryResponse>>(() => new Promise((resolve) => (answer = resolve)));
    const hook = renderHook(({ active }) => useWledBrowse(active, browse), { initialProps: { active: true } });
    expect(hook.result.current.browsing).toBe(true);

    hook.rerender({ active: false });
    expect(hook.result.current).toMatchObject({ browsing: false, ended: null, devices: [] });
    await act(async () => answer(ok("10.0.0.5")));
    expect(hook.result.current).toMatchObject({ browsing: false, ended: null, devices: [] });
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("ipc"))],
    [
      "throws",
      () => {
        throw new Error("no such export");
      },
    ],
  ])("does not browse while inactive, and a browse that %s ends as failed", async (_, fails) => {
    const browse = vi.fn<() => Promise<WledDiscoveryResponse>>(fails);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const hook = renderHook(({ active }) => useWledBrowse(active, browse), { initialProps: { active: false } });
    expect(browse).not.toHaveBeenCalled();

    hook.rerender({ active: true });
    await act(async () => {});
    expect(hook.result.current).toMatchObject({ browsing: false, ended: "failed", devices: [] });
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
