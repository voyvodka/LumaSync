import { createStore, useStoreSelector } from "@/shared/lib/store";

/** How often the room is drawn in the strips' own colours: 15 times a second, 5, or never. */
export type LivePace = "full" | "slow" | "still";

const NEXT: Record<LivePace, LivePace> = { full: "slow", slow: "still", still: "still" };

// Found out once and kept while the app runs, like the lighter room (`lean` in `RoomView3D.tsx`): judged
// again on the lighter work, it would swap back and forth.
const store = createStore<LivePace>("full");

/** The room was slow to draw at the pace it has. */
export function stepLivePaceDown(): void {
  const next = NEXT[store.get()];
  if (next === store.get()) return;
  store.set(next);
  console.info(`[LumaSync] room 3D: slow to draw the lights' own colours, ${next === "slow" ? "drawn 5 times a second" : "left as a still picture"} from here on`);
}

export function useLivePace(): LivePace {
  return useStoreSelector(store, (pace) => pace);
}

export function __resetLivePaceForTests(): void {
  store.set("full");
}
