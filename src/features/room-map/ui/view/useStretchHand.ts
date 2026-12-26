import { type PointerEvent, type RefObject, useRef, useState } from "react";

import { PAINT_LENGTH } from "@/shared/contracts/painting";

import { caughtAt, edgeAt, isSameReach, type LightSide, reachBetween, sideAt } from "../../model/lightParts";
import type { LightPaint } from "./useLightPaint";

/** Under this it is a press. */
const DRAG_PX = 4;
/** Within this of a corner, or of a colour's edge, it is taken for that. */
export const CATCH_PX = 9;

export type LightAlong = NonNullable<LightPaint["along"]>;

export interface StretchHandOptions {
  along: LightAlong;
  /** What of the light is under the pointer, and how much of it `CATCH_PX` are there. */
  placeAt: (clientX: number, clientY: number) => { place: number; catches: number };
  /** Its first end lies beside its last: a drag past the one does not go on from the other. */
  isRing?: boolean;
  /** Has the pointer for as long as it is held. */
  ref: RefObject<Element | null>;
  onTake?: () => void;
  onLetGo?: () => void;
}

/** One hand on a light laid out, straight or round a screen: a press takes a side and another the whole again, a drag any
 *  stretch, and an end can be pulled. */
export function useStretchHand({ along, placeAt, isRing = false, ref, onTake, onLetGo }: StretchHandOptions) {
  const { parts, own, chosen, onChoose } = along;
  const hand = useRef<{ pointer: number; x: number; y: number; anchor: number; last: number; moved: boolean; pulls: boolean } | null>(null);
  const [isHeld, setIsHeld] = useState(false);

  const caught = (place: number, catches: number) => (parts.isZoned ? edgeAt(place, parts) : caughtAt(place, parts, own, catches));
  const toggle = (side: LightSide) => onChoose(isSameReach(chosen, side) || parts.sides.length === 1 ? null : { from: side.from, to: side.to });

  /** `end`: the one that stays as the other is pulled; none for a press on the light itself. */
  const take = (event: PointerEvent, end?: number) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    ref.current?.setPointerCapture?.(event.pointerId);
    const { clientX: x, clientY: y } = event;
    hand.current = { pointer: event.pointerId, x, y, anchor: end ?? 0, last: placeAt(x, y).place, moved: false, pulls: end !== undefined };
    onTake?.();
  };
  const onPointerMove = (event: PointerEvent) => {
    const held = hand.current;
    if (!held || event.pointerId !== held.pointer) return;
    if (!held.moved) {
      if (Math.hypot(event.clientX - held.x, event.clientY - held.y) < DRAG_PX) return;
      held.moved = true;
      if (!held.pulls) {
        const { place, catches } = placeAt(held.x, held.y);
        held.anchor = caught(place, catches);
      }
      setIsHeld(true);
    }
    const { place, catches } = placeAt(event.clientX, event.clientY);
    const isOver = isRing && Math.min(held.last, place) < PAINT_LENGTH / 4 && Math.max(held.last, place) > (PAINT_LENGTH * 3) / 4;
    held.last = isOver ? (held.last < PAINT_LENGTH / 2 ? 0 : PAINT_LENGTH) : place;
    onChoose(reachBetween(held.anchor, isOver ? held.last : caught(place, catches), parts));
  };
  const letGo = (event: PointerEvent) => {
    const held = hand.current;
    if (!held || event.pointerId !== held.pointer) return;
    hand.current = null;
    setIsHeld(false);
    onLetGo?.();
    if (!held.moved && !held.pulls && event.type === "pointerup") toggle(sideAt(placeAt(event.clientX, event.clientY).place, parts));
  };

  return { isHeld, take, toggle, handlers: { onPointerDown: (event: PointerEvent) => take(event), onPointerMove, onPointerUp: letGo, onPointerCancel: letGo } };
}
