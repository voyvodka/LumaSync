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
  /** Its first end lies near its last: a drag past the one stops there, and does not go on from the other. */
  isRing?: boolean;
  /** Has the pointer for as long as it is held. */
  ref: RefObject<Element | null>;
  onTake?: () => void;
  onLetGo?: () => void;
}

interface Held {
  pointer: number;
  x: number;
  y: number;
  /** The end of the stretch that stays. */
  anchor: number;
  last: number;
  /** The end of a ring it went over. */
  stop: number | null;
  moved: boolean;
  pulls: boolean;
  isNearBoth: boolean;
}

/** This near an end of a ring, a place near the other one is past it. */
const SEAM = PAINT_LENGTH / 4;
const endBy = (place: number) => (place < PAINT_LENGTH / 2 ? 0 : PAINT_LENGTH);

/** One hand on a light laid out, straight or round a screen: a press takes a side and another the whole again, a drag any
 *  stretch, and an end can be pulled. */
export function useStretchHand({ along, placeAt, isRing = false, ref, onTake, onLetGo }: StretchHandOptions) {
  const { parts, own, chosen, onChoose } = along;
  const hand = useRef<Held | null>(null);
  const [isHeld, setIsHeld] = useState(false);

  const caught = (place: number, catches: number) => (parts.isZoned ? edgeAt(place, parts) : caughtAt(place, parts, own, catches));
  const toggle = (side: LightSide) => onChoose(isSameReach(chosen, side) || parts.sides.length === 1 ? null : { from: side.from, to: side.to });

  /** Where the hand is on the light. Gone over an end of a ring it stays there until it is back on that side. */
  const follow = (held: Held, place: number): { place: number; isStopped: boolean } => {
    if (!isRing) return { place, isStopped: false };
    if (held.stop === null && Math.min(held.last, place) < SEAM && Math.max(held.last, place) > PAINT_LENGTH - SEAM) held.stop = endBy(held.last);
    if (held.stop !== null && Math.abs(place - held.stop) > SEAM) return { place: held.stop, isStopped: true };
    held.stop = null;
    held.last = place;
    return { place, isStopped: false };
  };

  /** `end`: the one that stays as the other is pulled; none for a press on the light itself. `isNearBoth`: the other is
   *  under the pointer as well, and the first movement says which of them goes. */
  const take = (event: PointerEvent, end?: number, isNearBoth = false) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    ref.current?.setPointerCapture?.(event.pointerId);
    const { clientX: x, clientY: y } = event;
    // An end that is pulled is where it is, whichever end of the light the pointer is nearer to.
    const last = end === undefined || !chosen ? placeAt(x, y).place : end === chosen.from ? chosen.to : chosen.from;
    hand.current = { pointer: event.pointerId, x, y, anchor: end ?? 0, last, stop: null, moved: false, pulls: end !== undefined, isNearBoth };
    onTake?.();
  };
  const onPointerMove = (event: PointerEvent) => {
    const held = hand.current;
    if (!held || event.pointerId !== held.pointer) return;
    if (!held.moved) {
      if (Math.hypot(event.clientX - held.x, event.clientY - held.y) < DRAG_PX) return;
      held.moved = true;
      const now = placeAt(event.clientX, event.clientY).place;
      if (!held.pulls) {
        const { place, catches } = placeAt(held.x, held.y);
        // Where a ring begins and ends the drag is from the end it goes along.
        const isAtSeam = isRing && Math.min(place, PAINT_LENGTH - place) <= catches;
        held.anchor = isAtSeam ? endBy(now) : caught(place, catches);
        held.last = held.anchor;
      } else if (held.isNearBoth && chosen) {
        const isFirst = now < (chosen.from + chosen.to) / 2;
        held.anchor = isFirst ? chosen.to : chosen.from;
        held.last = isFirst ? chosen.from : chosen.to;
      }
      setIsHeld(true);
    }
    const { place, catches } = placeAt(event.clientX, event.clientY);
    const { place: now, isStopped } = follow(held, place);
    onChoose(reachBetween(held.anchor, isStopped ? now : caught(now, catches), parts));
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
