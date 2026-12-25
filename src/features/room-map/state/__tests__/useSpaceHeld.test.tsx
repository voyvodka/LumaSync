import { act, fireEvent, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useSpaceHeld } from "../useSpaceHeld";

describe("useSpaceHeld", () => {
  const space = (type: "keyDown" | "keyUp") => act(() => void fireEvent[type](window, { key: " " }));

  it("is on for as long as Space is", () => {
    const { result } = renderHook(() => useSpaceHeld());
    space("keyDown");
    expect(result.current).toBe(true);
    space("keyUp");
    expect(result.current).toBe(false);
  });

  // Let go in another window, it sent no keyup here and every press moved the view from then on.
  it("lets go when the window loses focus with it down", () => {
    const { result } = renderHook(() => useSpaceHeld());
    space("keyDown");
    act(() => void window.dispatchEvent(new Event("blur")));
    expect(result.current).toBe(false);
  });
});
