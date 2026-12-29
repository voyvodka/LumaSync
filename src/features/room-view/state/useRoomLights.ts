/**
 * The lights' own colours while the 3D room is looked at. Asked for as `on` rises and let go as it falls;
 * Rust sends none in between.
 *
 * Frames never render the page: they go to whoever listens. What renders is which strips the run
 * drives, which changes with the mode.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import type { LightId } from "@/shared/contracts/lights";
import type { RoomLightsLayout } from "@/shared/contracts/roomLights";

import { frameRevision, readRoomLights, type RoomColours } from "../model/roomLightsFrame";
import { subscribeRoomLights, unsubscribeRoomLights } from "../roomLightsApi";
import { listenRoomLightsLayout } from "../roomLightsEventsApi";
import { useLivePace } from "./livePace";

type Draw = (colours: RoomColours | null) => void;

export interface RoomLights {
  /** The lights the run drives a strip by; `null` until it is known, and while nobody asks. */
  driven: ReadonlySet<LightId> | null;
  /** Hands on the last frame at once, then each as it comes, and `null` once none follow. */
  listen: (draw: Draw) => () => void;
}

/** `isSlow`: 5 a second do, for small pictures in a list. */
export function useRoomLights(on: boolean, isSlow = false): RoomLights {
  const pace = useLivePace();
  const asks = on && pace !== "still";
  const [driven, setDriven] = useState<ReadonlySet<LightId> | null>(null);
  const [listeners] = useState(() => new Set<Draw>());
  const last = useRef<RoomColours | null>(null);

  useEffect(() => {
    if (!asks) return;
    let alive = true;
    let unlisten: (() => void) | null = null;
    let layout: RoomLightsLayout | null = null;
    // Rust sends a mode that has no worker its one frame before the answer brings the layout.
    let held: ArrayBuffer | null = null;

    const hand = (colours: RoomColours | null) => {
      last.current = colours;
      for (const listener of listeners) listener(colours);
    };
    const draw = (frame: ArrayBuffer, of: RoomLightsLayout) => {
      const colours = readRoomLights(frame, of);
      if (colours) hand(colours.strips.size + colours.lamps.size > 0 ? colours : null);
    };
    const adopt = (next: RoomLightsLayout) => {
      if (!alive || (layout && next.layoutRevision <= layout.layoutRevision)) return;
      layout = next;
      setDriven(new Set(next.strips.flatMap(({ id }) => id ?? [])));
      // No frame need follow one that names nothing.
      if (next.strips.length + next.lamps.length === 0) hand(null);
      const waiting = held;
      held = null;
      if (waiting) draw(waiting, next);
    };

    // Listening first: a layout between the answer and a listener put up after it would be missed.
    const asked = listenRoomLightsLayout(adopt)
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch((error: unknown) => console.error("[LumaSync] room lights layout listen failed:", error))
      .then(() =>
        alive
          ? subscribeRoomLights((frame) => {
              if (!alive) return;
              if (layout && (frameRevision(frame) ?? 0) <= layout.layoutRevision) draw(frame, layout);
              else held = frame;
            }, isSlow || pace === "slow")
          : null,
      );
    void asked.then((answer) => {
      if (answer?.layout) adopt(answer.layout);
    });

    return () => {
      alive = false;
      unlisten?.();
      void asked.then((answer) => {
        if (answer && answer.subscription !== null) void unsubscribeRoomLights(answer.subscription);
      });
    };
  }, [asks, pace, isSlow, listeners]);

  // Its own effect, so that a slower pace asks anew without the colours going meanwhile.
  useEffect(() => {
    if (!asks) return;
    return () => {
      last.current = null;
      setDriven(null);
      for (const listener of listeners) listener(null);
    };
  }, [asks, listeners]);

  return useMemo(
    () => ({
      driven,
      listen: (draw) => {
        listeners.add(draw);
        if (last.current) draw(last.current);
        return () => {
          listeners.delete(draw);
        };
      },
    }),
    [driven, listeners],
  );
}
