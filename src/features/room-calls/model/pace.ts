import { nextTurn, SLICE_MS } from "@/shared/lib/nextTurn";

import { refuse } from "./wire";

/** The time of one call. `begun`: what it does is on its way, and its end is the answer however long it takes. */
export interface Turn {
  until: number;
  begun: boolean;
}

/** What one call may work in all. Its changes are as many as a call can have and its room as full as one can be long
 *  before that. */
const WORK_MS = 3000;

/** The work of one call in slices, so that no press of the user's waits for all of it. */
export class Pace {
  private began = performance.now();
  private spent = 0;

  /** `until`, by `Date.now()`: nobody waits for the answer after it. */
  constructor(private readonly until: number) {}

  /** Between two steps: lets the page in once a slice is used up, and gives the whole call up when its time is. */
  async rest(): Promise<void> {
    const used = performance.now() - this.began;
    if (used < SLICE_MS) return;
    this.spent += used;
    if (Date.now() > this.until) refuse("busy");
    if (this.spent > WORK_MS) refuse("failed");
    await nextTurn();
    this.began = performance.now();
  }
}
