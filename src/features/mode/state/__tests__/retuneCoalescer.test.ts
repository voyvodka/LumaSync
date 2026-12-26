import { describe, expect, it, vi } from "vitest";

import type { LightingTuning, RetuneLightingResult } from "@/shared/contracts/lightingRuntime";

import { createRetuneCoalescer } from "../retuneCoalescer";

type Send = (tuning: LightingTuning) => Promise<RetuneLightingResult>;

const APPLIED: RetuneLightingResult = { status: { code: "RETUNE_APPLIED", message: "", details: null } };

/** A backend whose answers the test releases one at a time. */
function heldBackend() {
  const answers: Array<() => void> = [];
  const send = vi.fn(
    (_tuning: LightingTuning) =>
      new Promise<RetuneLightingResult>((resolve) => {
        answers.push(() => resolve(APPLIED));
      }),
  );
  const answerNext = async () => {
    answers.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { send, answerNext };
}

const brightness = (value: number): LightingTuning => ({
  solid: { r: 10, g: 20, b: 30, brightness: value },
});

describe("createRetuneCoalescer", () => {
  // The storm this replaces: every drag commit was its own mode apply.
  it("sends the first and the last of a burst, never the ones in between", async () => {
    const { send, answerNext } = heldBackend();
    const retunes = createRetuneCoalescer(send);

    for (let i = 1; i <= 20; i += 1) retunes.push(brightness(i / 20));
    expect(send).toHaveBeenCalledTimes(1);

    await answerNext();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toEqual(brightness(1));

    await answerNext();
    expect(send).toHaveBeenCalledTimes(2);
  });

  // Pressed and then dimmed while an earlier value was on its way: without the press, the dim would
  // have been the user's brightness instead of the scene's.
  it("sends a scene that waits before the value that came after it", async () => {
    const { send, answerNext } = heldBackend();
    const retunes = createRetuneCoalescer(send);
    const scene = { ...brightness(0.12), scene: { level: 0.12 } };

    retunes.push(brightness(0.35));
    retunes.push(brightness(0.3));
    retunes.push(scene);
    retunes.push(brightness(0.1));
    retunes.push(brightness(0.35));
    await answerNext();
    await answerNext();
    await answerNext();

    expect(send.mock.calls.map(([tuning]) => tuning)).toEqual([brightness(0.35), scene, brightness(0.35)]);
  });

  it("drops the waiting value when the drag comes back to the one in flight", async () => {
    const { send, answerNext } = heldBackend();
    const retunes = createRetuneCoalescer(send);

    retunes.push(brightness(0.5));
    retunes.push(brightness(0.7));
    retunes.push(brightness(0.5));
    await answerNext();

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keeps going after a failed send", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const send = vi.fn<Send>().mockRejectedValueOnce(new Error("lost")).mockResolvedValue(APPLIED);
    const retunes = createRetuneCoalescer(send);

    retunes.push(brightness(0.2));
    retunes.push(brightness(0.3));
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1][0]).toEqual(brightness(0.3));
  });

  // Each window keeps its own coalescer: the popup retuning the light does not reach the main window's.
  describe("against what runs", () => {
    // A drag's own lagging publishes arrive while a send is in flight; they must not cost its last value.
    it("keeps the waiting value through a snapshot that lands mid-drag", async () => {
      const { send, answerNext } = heldBackend();
      const retunes = createRetuneCoalescer(send);

      retunes.push(brightness(0.2));
      retunes.push(brightness(0.6));
      retunes.observe(brightness(0.1));
      await answerNext();

      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls[1][0]).toEqual(brightness(0.6));
    });
  });
});
