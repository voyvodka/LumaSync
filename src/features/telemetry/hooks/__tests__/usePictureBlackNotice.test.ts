import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_RUNTIME_HEALTH_ISSUES, type RuntimeHealth } from "@/shared/contracts/telemetry";

import type * as telemetryApiModule from "../../telemetryApi";
import { __resetRuntimeHealthForTests } from "../../runtimeHealthSource";
import { __resetPictureBlackForTests, PICTURE_BLACK_NOTICE_MS, usePictureBlackNotice } from "../usePictureBlackNotice";

let push: (health: RuntimeHealth) => void = () => {};
vi.mock("../../runtimeHealthEventsApi", () => ({
  listenRuntimeHealth: (listener: (health: RuntimeHealth) => void) => {
    push = listener;
    return Promise.resolve(() => {});
  },
}));
vi.mock("../../telemetryApi", () => ({
  getFullTelemetrySnapshot: vi.fn<typeof telemetryApiModule.getFullTelemetrySnapshot>(() => new Promise(() => {})),
}));

let visible = true;
const listeners = new Set<(visible: boolean) => void>();
vi.mock("@/features/shell/windowVisibility", () => ({
  isWindowVisible: () => visible,
  subscribeWindowVisible: (listener: (visible: boolean) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
}));

function show(next: boolean) {
  visible = next;
  act(() => {
    for (const listener of [...listeners]) listener(next);
  });
}
const pictureIs = (black: boolean) => act(() => push({ ...NO_RUNTIME_HEALTH_ISSUES, pictureBlack: black }));
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  visible = true;
  listeners.clear();
  __resetPictureBlackForTests();
  __resetRuntimeHealthForTests();
});

afterEach(() => {
  cleanup();
  __resetRuntimeHealthForTests();
  vi.useRealTimers();
});

describe("usePictureBlackNotice", () => {
  it("waits for the window, though the picture is back by then", async () => {
    visible = false;
    const { result } = renderHook(() => usePictureBlackNotice());
    await act(async () => {});
    expect(result.current).toBe(false);

    pictureIs(true);
    pictureIs(false);
    pass(PICTURE_BLACK_NOTICE_MS * 10);
    expect(result.current).toBe(true);

    show(true);
    pass(PICTURE_BLACK_NOTICE_MS - 1);
    expect(result.current).toBe(true);
    pass(1);
    expect(result.current).toBe(false);
  });

  it("is said once each time the app runs", async () => {
    const { result } = renderHook(() => usePictureBlackNotice());
    await act(async () => {});
    pictureIs(true);
    pass(PICTURE_BLACK_NOTICE_MS);
    pictureIs(false);
    pictureIs(true);
    expect(result.current).toBe(false);
  });
});
