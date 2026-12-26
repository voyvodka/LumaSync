import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OnScreenResult, OnScreenStatusCode } from "@/shared/contracts/onScreen";
import { mockCommands } from "@/test/mockCommands";

vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
let code: OnScreenStatusCode;
const invoke = mockCommands({
  get_on_screen: () => ({ state: "closed" as const, endedBy: null }),
  open_on_screen: (): OnScreenResult => ({ session: { state: "closed", endedBy: null }, status: { code, message: "", details: null } }),
});
vi.mock("@/shared/ipcApi", () => ({ invokeCommand: (...args: unknown[]) => (invoke as (...args: unknown[]) => unknown)(...args) }));

import { setOnScreen, useCanSetOnScreen, useFollowOnScreen } from "../onScreenStore";

beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const press = (answer: OnScreenStatusCode) => {
  code = answer;
  return act(() => setOnScreen({ show: "delay" }));
};

it("says what a press ended with, and nothing of one the user ended", async () => {
  const { result } = renderHook(() => useFollowOnScreen());
  await press("ON_SCREEN_NOT_OPEN");
  expect(result.current).toBeNull();
  await press("ON_SCREEN_NO_LIGHT");
  expect(result.current).toBe("ON_SCREEN_NO_LIGHT");
});

it("offers the drawing on the page instead once the system has refused, and on Linux from the start", async () => {
  const { result, rerender } = renderHook(() => ({ can: useCanSetOnScreen(), trouble: useFollowOnScreen() }));
  expect(result.current.can).toBe(true);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
  rerender();
  expect(result.current.can).toBe(false);
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 6.1)");
  await press("ON_SCREEN_UNSUPPORTED");
  expect(result.current).toEqual({ can: false, trouble: null });
});
