import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { useHeldEdit } from "../useHeldEdit";

/** `keep`: what the map makes of a saved value; the same object back when it changes nothing. */
function renderHeld(shows = true, keep: (stored: { n: number }, held: { n: number }) => { n: number } = (_, held) => held) {
  const preview = vi.fn<(next: { n: number } | null) => boolean>(() => shows);
  const commit = vi.fn<(held: { n: number }) => void>();
  const { result } = renderHook(() => {
    const [stored, setStored] = useState({ n: 0 });
    commit.mockImplementation((held) => setStored(keep(stored, held)));
    return useHeldEdit({ stored, preview, same: (held) => held.n === stored.n, commit });
  });
  return { result, preview, commit };
}

describe("useHeldEdit", () => {
  it("shows each step and saves the last once on release", () => {
    const { result, preview, commit } = renderHeld();
    act(() => void result.current.hold({ n: 1 }));
    act(() => void result.current.hold({ n: 2 }));
    expect(result.current.held).toEqual({ n: 2 });
    expect(commit).not.toHaveBeenCalled();
    act(() => result.current.release());
    act(() => result.current.release());
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith({ n: 2 });
    expect(preview).not.toHaveBeenCalledWith(null);
  });

  // A light at its zone's edge dragged further out: the map keeps it where it was.
  it("puts the stored value back when saving it changed nothing", () => {
    const { result, preview, commit } = renderHeld(true, (stored) => stored);
    act(() => void result.current.hold({ n: 1 }));
    act(() => result.current.release());
    expect(commit).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenLastCalledWith(null);
  });

  it("puts the stored value back instead of saving when it ends where it began", () => {
    const { result, preview, commit } = renderHeld();
    act(() => void result.current.hold({ n: 0 }));
    act(() => result.current.release());
    expect(preview).toHaveBeenLastCalledWith(null);
    expect(commit).not.toHaveBeenCalled();
  });

  it("drops what is held when it is given up, and says whether anything was", () => {
    const { result, preview, commit } = renderHeld();
    const cancel = () => {
      let dropped = false;
      act(() => {
        dropped = result.current.cancel();
      });
      return dropped;
    };
    expect(cancel()).toBe(false);
    act(() => void result.current.hold({ n: 1 }));
    expect(cancel()).toBe(true);
    expect(result.current.held).toBeNull();
    expect(preview).toHaveBeenLastCalledWith(null);
    act(() => result.current.release());
    expect(commit).not.toHaveBeenCalled();
  });

  it("holds nothing where the value cannot be shown", () => {
    const { result, commit } = renderHeld(false);
    let held = true;
    act(() => {
      held = result.current.hold({ n: 1 });
    });
    expect(held).toBe(false);
    act(() => result.current.release());
    expect(commit).not.toHaveBeenCalled();
  });

  // The 3D room gave way to the flat picture mid-drag: the steps after it are saved as they come, and the one
  // held before them, saved last, put an older height over them.
  it("forgets what it held once a later step cannot be shown", () => {
    const { result, preview, commit } = renderHeld();
    act(() => void result.current.hold({ n: 1 }));
    preview.mockReturnValue(false);
    act(() => void result.current.hold({ n: 2 }));
    expect(result.current.held).toBeNull();
    act(() => result.current.release());
    expect(commit).not.toHaveBeenCalled();
  });
});
