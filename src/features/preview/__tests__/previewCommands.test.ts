import { describe, expect, it, vi } from "vitest";

import { PREVIEW_COMMANDS } from "@/shared/contracts/preview";

describe("PREVIEW_COMMANDS — Rust snake_case name regression", () => {
  it.each([
    ["START_TEST_PATTERN", "start_led_test_pattern"],
    ["STOP_TEST_PATTERN", "stop_led_test_pattern"],
    ["OPEN_PREVIEW", "open_preview"],
    ["CLOSE_PREVIEW", "close_preview"],
    ["GET_SESSION", "get_preview_session"],
    ["HOLD_PREVIEW", "hold_preview"],
    ["FIT_BAR", "fit_preview_bar"],
    ["EXPAND_BAR", "expand_preview_bar"],
    ["SUBSCRIBE_TWIN_FRAMES", "subscribe_twin_frames"],
    ["START_SCENE", "start_preview_scene"],
    ["STOP_SCENE", "stop_preview_scene"],
    ["SET_SCENE_BRIGHTNESS", "set_preview_scene_brightness"],
    ["SET_SCENE_BLACK_BORDERS", "set_preview_scene_black_borders"],
  ] as const)("%s maps to %s", (key, name) => {
    expect(PREVIEW_COMMANDS[key]).toBe(name);
  });
});

describe("preview session bridge", () => {
  it("answers null when the session read is rejected, never a made-up closed session", async () => {
    const { getPreviewSession } = await import("../previewApi");
    const rejecting = (() => Promise.reject(new Error("PREVIEW_SESSION_LOCK_FAILED: poisoned"))) as never;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(getPreviewSession(rejecting)).resolves.toBeNull();
    errors.mockRestore();
  });

  it("sends the hold for LED Setup as a payload", async () => {
    const { holdPreview } = await import("../previewApi");
    const calls: unknown[][] = [];
    const invoker = ((...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve({ session: { state: "closed" }, status: { code: "PREVIEW_NOT_OPEN", message: "", details: null } });
    }) as never;
    await holdPreview(true, invoker);
    expect(calls).toEqual([["hold_preview", { payload: { held: true } }]]);
  });

  it("sends a scene as a payload", async () => {
    const { startPreviewScene } = await import("../previewApi");
    const calls: unknown[][] = [];
    const invoker = ((...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve({ session: { state: "closed" }, status: { code: "PREVIEW_NOT_OPEN", message: "", details: null } });
    }) as never;
    await startPreviewScene("letterbox", invoker);
    expect(calls).toEqual([["start_preview_scene", { payload: { kind: "letterbox" } }]]);
  });

  // A rejected stop says nothing about the lights: never claim the scene stopped.
  it("answers a rejected scene stop as a failed restore", async () => {
    const { stopPreviewScene } = await import("../previewApi");
    const rejecting = (() => Promise.reject(new Error("LIGHTING_TRANSITION_WORKER_FAILED: gone"))) as never;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await stopPreviewScene(rejecting);
    expect(result.status.code).toBe("PREVIEW_RESTORE_FAILED");
    errors.mockRestore();
  });
});
