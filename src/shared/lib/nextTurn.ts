type Scheduler = { postTask?: (run: () => void) => Promise<void> };

/** How long work done in slices holds the page before it lets a press in. */
export const SLICE_MS = 8;

/** The next task, after any press that waits. A chain of timers waits 4 ms between two, so only where there is no scheduler. */
export function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    const { scheduler } = globalThis as { scheduler?: Scheduler };
    if (scheduler?.postTask) void scheduler.postTask(() => resolve());
    else setTimeout(resolve, 0);
  });
}
