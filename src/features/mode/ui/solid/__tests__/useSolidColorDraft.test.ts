import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type SolidDraft, useSolidColorDraft } from "../useSolidColorDraft";

const one = (b: number) => ({ desk: [{ from: 0, to: 10_000, r: 0, g: 0, b }] });
const SOLID = { r: 10, g: 20, b: 30, brightness: 0.5 };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("sends a painting with the colour of all as it is, and still does where a brightness overtakes it", () => {
  const onCommit = vi.fn<(draft: SolidDraft) => void>();
  const { result } = renderHook(() => useSolidColorDraft({ incoming: SOLID, onCommit }));
  act(() => result.current.setPainted(one(1)));
  expect(onCommit).toHaveBeenLastCalledWith({ ...SOLID, painted: one(1) });
  act(() => result.current.setPainted(one(2)));
  act(() => result.current.setBrightness(0.4));
  act(() => void vi.runAllTimers());
  expect(onCommit).toHaveBeenCalledTimes(2);
  expect(onCommit).toHaveBeenLastCalledWith({ ...SOLID, brightness: 0.4, painted: one(2) });
  // Sent by then, the painting is not named again.
  act(() => void vi.advanceTimersByTime(100));
  act(() => result.current.setBrightness(0.3));
  expect(onCommit).toHaveBeenLastCalledWith({ ...SOLID, brightness: 0.3 });
});
