type Scheduler = { postTask?: (run: () => void) => Promise<void> };

/** How long work done in slices holds the page before it lets a press in. */
export const SLICE_MS = 8;

/** The next task, after any press that waits. Never by a timer: a chain of them waits 4 ms between two, and a second in a
 *  page that is hidden. */
export function nextTurn(): Promise<void> {
  return new Promise((resolve) => {
    const { scheduler } = globalThis as { scheduler?: Scheduler };
    if (scheduler?.postTask) void scheduler.postTask(() => resolve());
    else {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        resolve();
      };
      port2.postMessage(null);
    }
  });
}
