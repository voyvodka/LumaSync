import { beforeEach, describe, expect, it, vi } from "vitest";

import { CHOOSE_CAPTURE_DISPLAY_STATUS, type ChooseCaptureDisplayResult } from "@/shared/contracts/display";
import { displaySnapshot } from "@/test/displays";

const invokeMock = vi.hoisted(() => vi.fn<(command: string, args: { displayId: string }) => Promise<unknown>>());
vi.mock("@/shared/ipcApi", () => ({ invokeCommand: invokeMock }));

import { chooseCaptureDisplay } from "../calibrationApi";

const SAVED: ChooseCaptureDisplayResult = {
  status: { code: CHOOSE_CAPTURE_DISPLAY_STATUS.SAVED, message: "", details: null },
  snapshot: displaySnapshot([]),
};

describe("chooseCaptureDisplay", () => {
  let answers: Array<{ resolve: (result: unknown) => void; reject: (error: unknown) => void }>;
  const sent = () => invokeMock.mock.calls.map(([, args]) => args.displayId);

  beforeEach(() => {
    answers = [];
    invokeMock.mockReset().mockImplementation(
      () => new Promise((resolve, reject) => answers.push({ resolve, reject })),
    );
  });

  // Written the other way round, the older pick would stay saved and captured.
  it("sends the next choice only once the one before it has answered", async () => {
    const first = chooseCaptureDisplay("a");
    const second = chooseCaptureDisplay("b");
    await vi.waitFor(() => expect(sent()).toEqual(["a"]));

    answers[0]!.resolve(SAVED);
    await first;
    await vi.waitFor(() => expect(sent()).toEqual(["a", "b"]));
    answers[1]!.resolve(SAVED);
    await expect(second).resolves.toBe(SAVED);
  });

  it("sends the next choice also after one that failed", async () => {
    const first = chooseCaptureDisplay("a");
    const second = chooseCaptureDisplay("b");
    await vi.waitFor(() => expect(sent()).toEqual(["a"]));

    answers[0]!.reject(new Error("SHELL_STATE_WRITE_FAILED: disk full"));
    await expect(first).rejects.toThrow("disk full");
    await vi.waitFor(() => expect(sent()).toEqual(["a", "b"]));
    answers[1]!.resolve(SAVED);
    await second;
  });
});
