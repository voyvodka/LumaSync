/**
 * useTwinFeed — the twin's layout and its frames, handed on as they come.
 *
 * The layout comes with the subscribe answer and then on `preview://twin-layout`;
 * frames come on the subscribed channel. A frame is handed on only against the
 * layout it was cut for, and only when it has one colour per LED of it — so a
 * frame from before a layout change never lights the wrong positions.
 *
 * Rust sends one frame while answering the subscribe, before the layout is
 * known here; the newest such frame is held and drawn once the layout lands,
 * or a still mode (Solid, Off) would leave the twin blank.
 */

import { useEffect } from "react";

import type { TwinLayout } from "@/shared/contracts/preview";
import { subscribeTwinFrames } from "../previewApi";
import { listenTwinLayout, type UnlistenFn } from "../previewEventsApi";
import { decodeTwinFrame, type TwinFrame } from "../twinFrame";

/** Where the feed goes. No state: a frame would render the page up to 60 times a second. */
export interface TwinView {
  /** A layout with no frame yet. */
  layout: (layout: TwinLayout) => void;
  /** A frame of the layout handed on last. */
  frame: (frame: TwinFrame, layout: TwinLayout) => void;
}

function fits(frame: TwinFrame, layout: TwinLayout): boolean {
  return frame.layoutRevision === layout.layoutRevision && frame.leds.length === (layout.leds?.totalLeds ?? 0);
}

/** `view` is subscribed for as long as it is the same object. */
export function useTwinFeed(view: TwinView): void {
  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | null = null;
    let current: TwinLayout | null = null;
    let held: TwinFrame | null = null;
    let drawn = false;

    const draw = (frame: TwinFrame, layout: TwinLayout) => {
      view.frame(frame, layout);
      if (drawn) return;
      drawn = true;
      console.info(
        `[LumaSync] twin drew its first frame: ${frame.leds.length} LEDs, ${frame.lamps.length} lamps, revision ${frame.layoutRevision}`,
      );
    };

    const adopt = (layout: TwinLayout) => {
      if (!alive) return;
      if (current && layout.layoutRevision <= current.layoutRevision) return;
      current = layout;
      const waiting = held;
      held = null;
      view.layout(layout);
      if (waiting && fits(waiting, layout)) draw(waiting, layout);
    };

    // Listening first: a layout change between the subscribe answer and a
    // listener registered after it would be missed.
    void listenTwinLayout(adopt)
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch((error) => {
        console.error("[LumaSync] useTwinFeed layout listen failed:", error);
      })
      .then(() =>
        subscribeTwinFrames((buffer) => {
          if (!alive) return;
          const frame = decodeTwinFrame(buffer);
          if (!frame) return;
          if (!current || frame.layoutRevision > current.layoutRevision) {
            held = frame;
            return;
          }
          if (fits(frame, current)) draw(frame, current);
        }),
      )
      .then((result) => {
        if (!alive) return;
        if (result.layout) adopt(result.layout);
        else console.warn(`[LumaSync] the twin got no frames (${result.status.code}): ${result.status.message}`);
      });

    return () => {
      alive = false;
      unlisten?.();
    };
  }, [view]);
}
