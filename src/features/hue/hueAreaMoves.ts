// An undone delete makes the area again under another id, and Rust moves what the settings kept under the
// old one. The room that is open holds a copy of its own and would write the old id back.

import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

export interface HueAreaMove {
  from: string;
  to: string;
}

export const hueAreaMoves: EventBus<HueAreaMove> = createEventBus("hueAreaMoves");
