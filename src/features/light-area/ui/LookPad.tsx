import { type KeyboardEvent, type PointerEvent, type ReactNode, useMemo, useRef } from "react";

import type { LightArea } from "@/shared/contracts/lightAreas";
import type { HueLookAt } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { clamp } from "@/shared/lib/math";

import { looksWith, middleOf, type Point, reachTo, stepAfterKey, stepTo } from "../model/lookStep";
import { AreaVeil } from "./AreaVeil";
import styles from "./LookPad.module.css";

export interface LampHeld {
  /** Of its parts, never none. */
  areas: readonly LightArea[];
  step: HueLookAt | null;
}

interface Props extends LampHeld {
  aspect: number;
  shareByHand: number;
  label: string;
  /** `isLetGo` once the hand is off it. */
  onStep: (step: HueLookAt, isLetGo: boolean) => void;
  /** The pad is one control of a page and takes the keys while it has the focus. */
  isControl?: boolean;
  children?: ReactNode;
}

/** How near a press comes to the middle to take hold of it: further off, the area comes to the press. */
const NEAR_PX = 24;

/** A picture that is bright where a lamp takes its colour from, dragged to where it should. */
export function LookPad({ areas, step, aspect, shareByHand, label, onStep, isControl = false, children }: Props) {
  const pad = useRef<HTMLDivElement>(null);
  const looks = useMemo(() => looksWith(areas, step, shareByHand), [areas, step, shareByHand]);
  const middle = middleOf(looks);
  const reach = looks[0]!.reach;
  // The weight has come down to half where the handle is.
  const edge = middle.x + reach / 2 <= 0.98 ? middle.x + reach / 2 : Math.max(0.02, middle.x - reach / 2);

  /** Set while a hand is on it; `last` is what it made, `null` for nothing yet. */
  const held = useRef<{ off: Point; last: HueLookAt | null } | null>(null);

  const at = (event: PointerEvent): Point => {
    const box = pad.current!.getBoundingClientRect();
    return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
  };
  const say = (next: HueLookAt) => {
    held.current!.last = next;
    onStep(next, false);
  };
  const letGo = () => {
    const last = held.current?.last;
    held.current = null;
    if (last) onStep(last, true);
  };
  const take = (event: PointerEvent<HTMLElement>, off: Point) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    held.current = { off, last: null };
  };

  const press = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const to = at(event);
    const box = pad.current!.getBoundingClientRect();
    const isOnMiddle = Math.hypot((to.x - middle.x) * box.width, (to.y - middle.y) * box.height) <= NEAR_PX;
    take(event, isOnMiddle ? { x: middle.x - to.x, y: middle.y - to.y } : { x: 0, y: 0 });
    if (!isOnMiddle) say(stepTo(areas, step, to));
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!held.current) return;
    const to = at(event);
    say(stepTo(areas, step, { x: to.x + held.current.off.x, y: to.y + held.current.off.y }));
  };
  const widen = (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    if (held.current) say(reachTo(step, 2 * Math.abs(at(event).x - middle.x)));
  };
  const key = (event: KeyboardEvent) => {
    const next = stepAfterKey(event, areas, step);
    if (!next) return;
    event.preventDefault();
    onStep(next, true);
  };

  return (
    <div
      ref={pad}
      className={styles.pad}
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={letGo}
      onPointerCancel={letGo}
      onKeyDown={isControl ? key : undefined}
      role={isControl ? "application" : "group"}
      tabIndex={isControl ? 0 : undefined}
      aria-label={label}
      data-testid="look-pad"
    >
      {children}
      <AreaVeil looks={looks} aspect={aspect} />
      <span
        className={cx(styles.handle, styles.move)}
        style={{ left: `clamp(15px, ${clamp(middle.x, 0, 1) * 100}%, 100% - 15px)`, top: `clamp(15px, ${clamp(middle.y, 0, 1) * 100}%, 100% - 15px)` }}
        aria-hidden
        data-testid="look-move"
      >
        <svg viewBox="0 0 16 16">
          <path d="M8 1.5v13M1.5 8h13M6 3.5l2-2 2 2M6 12.5l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2" />
        </svg>
      </span>
      <span
        className={cx(styles.handle, styles.width)}
        style={{ left: `clamp(15px, ${edge * 100}%, 100% - 15px)`, top: `clamp(15px, ${clamp(middle.y, 0, 1) * 100}%, 100% - 15px)` }}
        onPointerDown={(event) => event.button === 0 && take(event, { x: 0, y: 0 })}
        onPointerMove={widen}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        aria-hidden
        data-testid="look-width"
      >
        <svg viewBox="0 0 16 16">
          <path d="M5 4 1.5 8 5 12M11 4l3.5 4L11 12M2 8h12" />
        </svg>
      </span>
    </div>
  );
}
