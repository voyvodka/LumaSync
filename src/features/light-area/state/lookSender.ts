import type { SetOnScreenLookPayload } from "@/shared/contracts/onScreen";

export interface LookSender {
  push: (look: SetOnScreenLookPayload) => void;
  /** Once everything pushed has been answered. */
  settled: () => Promise<void>;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const isSameLamp = (a: SetOnScreenLookPayload, b: SetOnScreenLookPayload) => a.channelIds.join() === b.channelIds.join();

/**
 * One look on its way at a time, and while a drag goes on at most one for each frame, always the newest. One that is
 * to be saved is never passed over by a later one.
 */
export function createLookSender(send: (look: SetOnScreenLookPayload) => Promise<void>): LookSender {
  let waiting: SetOnScreenLookPayload[] = [];
  let running: Promise<void> | null = null;

  const run = async () => {
    while (waiting[0]) {
      if (!waiting[0].keep) await nextFrame();
      const next = waiting.shift();
      if (next) await send(next);
    }
    running = null;
  };

  return {
    push: (look) => {
      waiting = [...waiting.filter((other) => other.keep || !isSameLamp(other, look)), look];
      running ??= run();
    },
    settled: () => running ?? Promise.resolve(),
  };
}
