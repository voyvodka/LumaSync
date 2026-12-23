import { useEffect, useMemo, useRef } from "react";

import { markDragging, stillAClick, useEscapeCancels } from "./dragIntent";

/** Screen pixels from the press. */
export interface DragTravel {
  dx: number;
  dy: number;
  altKey: boolean;
}

export interface PointerDragHandlers<T> {
  /** The pointer moved, past the click slop. */
  move: (travel: DragTravel, data: T) => void;
  /** Let go after being carried. */
  drop: (travel: DragTravel, data: T) => void;
  /** A click, Esc, a pointer the system took or the object going away: put back, write nothing. */
  cancel: (data: T, carried: boolean) => void;
}

/** One press-and-carry on the plan: `start` on pointer down, `bind` on the same element. */
export function usePointerDrag<T = void>(handlers: PointerDragHandlers<T>) {
  const latest = useRef(handlers);
  latest.current = handlers;
  const held = useRef<{ x: number; y: number; element: Element; data: T } | null>(null);

  const drag = useMemo(() => {
    const travel = (from: { x: number; y: number }, e: React.PointerEvent): DragTravel => ({
      dx: e.clientX - from.x,
      dy: e.clientY - from.y,
      altKey: e.altKey,
    });
    const end = (release: React.PointerEvent | null) => {
      const press = held.current;
      if (!press) return;
      held.current = null;
      const carried = press.element.hasAttribute("data-dragging");
      markDragging(press.element, false);
      if (release && carried) latest.current.drop(travel(press, release), press.data);
      else latest.current.cancel(press.data, carried);
    };
    return {
      start(e: React.PointerEvent, data: T) {
        e.currentTarget.setPointerCapture(e.pointerId);
        held.current = { x: e.clientX, y: e.clientY, element: e.currentTarget, data };
      },
      active: () => held.current !== null,
      cancel: () => end(null),
      bind: {
        onPointerMove(e: React.PointerEvent) {
          const press = held.current;
          if (!press || stillAClick(press.element, press.x, press.y, e.clientX, e.clientY)) return;
          markDragging(press.element, true);
          latest.current.move(travel(press, e), press.data);
        },
        onPointerUp: (e: React.PointerEvent) => end(e),
        onPointerCancel: () => end(null),
        onLostPointerCapture: () => end(null),
      },
    };
  }, []);

  useEscapeCancels(drag.active, drag.cancel);
  useEffect(() => drag.cancel, [drag]);
  return drag;
}
