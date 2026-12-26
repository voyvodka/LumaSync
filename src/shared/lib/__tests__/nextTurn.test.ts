import { afterEach, expect, it, vi } from "vitest";

import { nextTurn } from "../nextTurn";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["with a scheduler", { postTask: async (run: () => void) => void setImmediate(run) }],
  ["without one", undefined],
])("lets others in between two slices and waits for no timer, %s", async (_name, scheduler) => {
  vi.stubGlobal("scheduler", scheduler);
  // A hidden page's timers come a second late.
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  let others = 0;
  setImmediate(() => (others += 1));
  for (let i = 0; i < 20; i++) await nextTurn();
  expect(others).toBe(1);
});
