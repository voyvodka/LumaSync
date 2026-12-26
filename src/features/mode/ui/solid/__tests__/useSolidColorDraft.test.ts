import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { __forgetPaintingForTests, type SolidDraft, useSolidColorDraft } from "../useSolidColorDraft";

const one = (b: number) => ({ desk: [{ from: 0, to: 10_000, r: 0, g: 0, b }] });
const SOLID = { r: 10, g: 20, b: 30, brightness: 0.5 };

beforeEach(() => {
  vi.useFakeTimers();
  __forgetPaintingForTests();
});
afterEach(() => void vi.useRealTimers());

it("sends a painting with the colour of all as it is, and still does where a brightness overtakes it", () => {
  const onCommit = vi.fn<(draft: SolidDraft) => void>();
  const { result } = renderHook(() => useSolidColorDraft({ incoming: SOLID, isRunning: true, onCommit }));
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

it("keeps the painting of before through a drag whose answers lag it, and lets it go at a colour from elsewhere", () => {
  const onCommit = vi.fn<(draft: SolidDraft) => void>();
  const painted: SolidDraft = { ...SOLID, painted: one(1) };
  const { result, rerender } = renderHook(({ incoming }: { incoming: SolidDraft }) => useSolidColorDraft({ incoming, isRunning: true, onCommit }), { initialProps: { incoming: painted } });
  const step = (r: number) => act(() => result.current.setColor({ r, g: 0, b: 0 }));
  const rest = () => act(() => void vi.runAllTimers());
  step(100);
  step(110);
  rest();
  // The answer to the first step comes after the second was sent, and the wheel goes on from there.
  rerender({ incoming: { r: 100, g: 0, b: 0, brightness: 0.5 } });
  expect(result.current.putBack).not.toBeNull();
  step(120);
  rest();
  rerender({ incoming: { r: 110, g: 0, b: 0, brightness: 0.5 } });
  act(() => result.current.putBack!());
  rest();
  expect(onCommit).toHaveBeenLastCalledWith(painted);

  step(130);
  rest();
  rerender({ incoming: { r: 1, g: 1, b: 1, brightness: 0.5 } });
  expect(result.current.putBack).toBeNull();
});

it("drops the step that waits as another mode comes or the lights go off", () => {
  const onCommit = vi.fn<(draft: SolidDraft) => void>();
  const { result, rerender } = renderHook(({ isRunning }) => useSolidColorDraft({ incoming: SOLID, isRunning, onCommit }), { initialProps: { isRunning: true } });
  act(() => result.current.setPainted(one(1)));
  act(() => result.current.setPainted(one(2)));
  rerender({ isRunning: false });
  act(() => void vi.runAllTimers());
  expect(onCommit).toHaveBeenCalledTimes(1);
});
