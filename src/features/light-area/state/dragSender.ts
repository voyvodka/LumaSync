/** Something that is dragged on the real screen, as it is sent. */
interface Dragged {
  /** Let go, so it is saved. */
  keep: boolean;
}

export interface DragSender<T extends Dragged> {
  push: (next: T) => void;
  /** Once everything pushed has been answered. */
  settled: () => Promise<void>;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * One value on its way at a time, and while a drag goes on at most one for each frame, always the newest. One that is
 * to be saved is never passed over by a later one, and of two things dragged neither passes over the other.
 */
export function createDragSender<T extends Dragged>(send: (next: T) => Promise<void>, thingOf: (dragged: T) => string = () => ""): DragSender<T> {
  let waiting: T[] = [];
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
    push: (next) => {
      waiting = [...waiting.filter((other) => other.keep || thingOf(other) !== thingOf(next)), next];
      running ??= run();
    },
    settled: () => running ?? Promise.resolve(),
  };
}
