import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { PreviewSession } from "@/shared/contracts/preview";
import { SCENE_RENDERERS } from "../../scenes";

const session = vi.hoisted(() => ({ current: null as PreviewSession | null }));
vi.mock("../../state/usePreviewSession", () => ({ usePreviewSession: () => session.current }));

import { SceneApp } from "../SceneApp";

const SCENE = { state: "scene", scene: "edgeTour" } as PreviewSession;

let frames: Map<number, FrameRequestCallback>;
let now: number;

/** `count` refreshes of a screen that shows `rate` a second, each up to a millisecond off. */
function refresh(rate: number, count: number) {
  for (let i = 0; i < count; i++) {
    now += 1000 / rate;
    const due = [...frames.values()];
    frames.clear();
    for (const frame of due) frame(now + (i % 3) - 1);
  }
}

beforeEach(() => {
  frames = new Map();
  now = 1000;
  let id = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => {
    frames.set(++id, frame);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (which: number) => frames.delete(which));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect: () => {},
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([60, 144, 165, 240])("draws a scene 30 times a second on a screen of %i", (rate) => {
  const drawn = vi.spyOn(SCENE_RENDERERS, "edgeTour").mockImplementation(() => {});
  session.current = SCENE;
  render(<SceneApp />);

  refresh(rate, rate * 10);

  expect(drawn.mock.calls.length).toBeGreaterThanOrEqual(299);
  expect(drawn.mock.calls.length).toBeLessThanOrEqual(301);
});

it("draws every frame of a screen slower than that", () => {
  const drawn = vi.spyOn(SCENE_RENDERERS, "edgeTour").mockImplementation(() => {});
  session.current = SCENE;
  render(<SceneApp />);

  refresh(24, 24);

  expect(drawn).toHaveBeenCalledTimes(24);
});

it("draws again at once where the screen changed its size", () => {
  const drawn = vi.spyOn(SCENE_RENDERERS, "edgeTour").mockImplementation(() => {});
  session.current = SCENE;
  render(<SceneApp />);
  refresh(240, 1);
  expect(drawn).toHaveBeenCalledTimes(1);

  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  refresh(240, 1);

  expect(drawn).toHaveBeenCalledTimes(2);
});

it("draws nothing once the scene is over", () => {
  const drawn = vi.spyOn(SCENE_RENDERERS, "edgeTour").mockImplementation(() => {});
  session.current = SCENE;
  const { rerender } = render(<SceneApp />);
  refresh(60, 4);
  const before = drawn.mock.calls.length;

  session.current = { state: "closed" };
  rerender(<SceneApp />);
  refresh(60, 60);

  expect(drawn).toHaveBeenCalledTimes(before);
  expect(frames.size).toBe(0);
});
