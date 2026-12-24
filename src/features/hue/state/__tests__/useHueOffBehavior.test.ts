import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { shellStore } from "@/features/persistence/shellStore";
import { DEFAULT_SHELL_STATE } from "@/shared/contracts/shell";

import { useHueOffBehavior } from "../useHueOffBehavior";

describe("useHueOffBehavior", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(shellStore, "load").mockResolvedValue({ ...DEFAULT_SHELL_STATE, hueOffBehavior: "turnOff" });
  });

  async function mounted() {
    const view = renderHook(() => useHueOffBehavior());
    await waitFor(() => expect(view.result.current[0]).toBe("turnOff"));
    return view;
  }

  // The second rollback put back the first click's value, which was never saved.
  it("goes back to what is saved when two quick choices both fail", async () => {
    vi.spyOn(shellStore, "save").mockRejectedValue(new Error("disk full"));
    const { result } = await mounted();

    act(() => result.current[1]("restore"));
    act(() => result.current[1]("turnOff"));
    await act(async () => {});

    expect(result.current[0]).toBe("turnOff");
  });

  it("goes back to the choice saved last, not to the one read at launch", async () => {
    const save = vi.spyOn(shellStore, "save").mockResolvedValueOnce(undefined);
    const { result } = await mounted();
    await act(async () => result.current[1]("restore"));

    save.mockRejectedValueOnce(new Error("disk full"));
    await act(async () => result.current[1]("turnOff"));

    expect(result.current[0]).toBe("restore");
  });

  it("keeps the newest choice when an older save fails behind it", async () => {
    let failFirst: (error: Error) => void = () => {};
    vi.spyOn(shellStore, "save")
      .mockReturnValueOnce(new Promise((_, reject) => (failFirst = reject)))
      .mockResolvedValueOnce(undefined);
    const { result } = await mounted();

    act(() => result.current[1]("turnOff"));
    await act(async () => result.current[1]("restore"));
    await act(async () => failFirst(new Error("disk full")));

    expect(result.current[0]).toBe("restore");
  });
});
