import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { PAINT_LENGTH } from "@/shared/contracts/painting";
import { cx } from "@/shared/lib/cx";

import { caughtAt, edgeAt, isSameReach, type LightSide, partsIn, type Reach, reachBetween, sideAt, stepped } from "../../model/lightParts";
import { usePaletteKeys } from "../../state/usePaletteKeys";
import styles from "./LightBar.module.css";
import { reachName, SIDE_KEY } from "./reachName";
import type { LightPaint } from "./useLightPaint";

/** Under this it is a press. */
const DRAG_PX = 4;
const CATCH_PX = 9;
const FAR = 10;

const percent = (at: number) => `${(at / PAINT_LENGTH) * 100}%`;
const reachOf = ({ from, to }: Reach): Reach => ({ from, to });

/**
 * The light that is picked laid out straight, first LED to last with its sides named, or a zone at a time: for one that
 * stands hidden or has no place in the room too. A press takes a side and another the whole again, a drag any stretch;
 * the ends can be pulled, and corners and the edges of colours catch them. ←/→ move the stretch, with ⇧ its end.
 */
export function LightBar({ along, all, background }: { along: NonNullable<LightPaint["along"]>; all: string; background: string | null }) {
  const { t } = useTranslation();
  const { parts, own, chosen, onChoose } = along;
  const { sides, isZoned } = parts;
  const barRef = useRef<HTMLDivElement | null>(null);
  const hand = useRef<{ pointer: number; x: number; anchor: number; moved: boolean; pulls: boolean } | null>(null);
  const [isHeld, setIsHeld] = useState(false);
  const toKeys = useRef(false);
  // A press moves the focus as well, and only the keys show where it is.
  const [byHand, setByHand] = useState(false);
  useLayoutEffect(() => {
    if (!toKeys.current || isHeld) return;
    toKeys.current = false;
    barRef.current?.querySelector<HTMLElement>('[role="slider"]')?.focus({ preventScroll: true });
  });
  const nameOf = ({ name }: LightSide) => (typeof name === "number" ? String(name) : t(SIDE_KEY[name]));
  const { tileProps } = usePaletteKeys([sides.map((_, at) => String(at))]);

  const placeAt = (clientX: number) => {
    const { left, width } = barRef.current!.getBoundingClientRect();
    return { place: Math.min(Math.max((clientX - left) / width, 0), 1) * PAINT_LENGTH, catches: (CATCH_PX / width) * PAINT_LENGTH };
  };
  const edgeUnder = (clientX: number) => {
    const { place, catches } = placeAt(clientX);
    return isZoned ? edgeAt(place, parts) : caughtAt(place, parts, own, catches);
  };
  const toggle = (side: LightSide) => onChoose(isSameReach(chosen, side) || sides.length === 1 ? null : reachOf(side));

  const take = (event: PointerEvent<HTMLElement>, anchor: number, pulls: boolean) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    barRef.current?.setPointerCapture?.(event.pointerId);
    setByHand(true);
    hand.current = { pointer: event.pointerId, x: event.clientX, anchor, moved: false, pulls };
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const held = hand.current;
    if (!held || event.pointerId !== held.pointer) return;
    if (!held.moved && Math.abs(event.clientX - held.x) < DRAG_PX) return;
    if (!held.moved) {
      held.moved = true;
      if (!held.pulls) held.anchor = edgeUnder(held.x);
      setIsHeld(true);
    }
    onChoose(reachBetween(held.anchor, edgeUnder(event.clientX), parts));
  };
  const letGo = (event: PointerEvent<HTMLElement>) => {
    const held = hand.current;
    if (!held || event.pointerId !== held.pointer) return;
    hand.current = null;
    setIsHeld(false);
    // The keys go on from where the pointer left it.
    toKeys.current = true;
    if (!held.moved && !held.pulls && event.type === "pointerup") toggle(sideAt(placeAt(event.clientX).place, parts));
  };

  const said = chosen && partsIn(chosen, parts);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!chosen) return;
    const way = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1 : event.key === "PageUp" ? FAR : event.key === "PageDown" ? -FAR : 0;
    if (way === 0) return;
    event.preventDefault();
    onChoose(stepped(chosen, way, parts, event.shiftKey));
  };
  const onEscape = (event: KeyboardEvent<HTMLElement>) => {
    setByHand(false);
    if (event.key !== "Escape" || !chosen) return;
    event.preventDefault();
    event.stopPropagation();
    onChoose(null);
    barRef.current?.parentElement?.querySelector<HTMLElement>('button[tabindex="0"]')?.focus();
  };

  return (
    <div className={styles.parts} role="group" aria-label={t("roomMap:view.list.along")} onKeyDown={onEscape} data-testid="light-bar">
      <div className={styles.sides}>
        {sides.map((side, at) => (
          <button
            // One begun in the middle of a side has that side at both ends.
            key={at}
            type="button"
            {...tileProps(String(at))}
            aria-pressed={isSameReach(chosen, side)}
            style={{ left: percent(side.from), width: percent(side.to - side.from) }}
            onClick={() => toggle(side)}
          >
            {isZoned ? <span className="sr-only">{t("roomMap:view.list.zone", { number: side.name })}</span> : null}
            <span aria-hidden={isZoned || undefined}>{nameOf(side)}</span>
          </button>
        ))}
      </div>
      <div
        ref={barRef}
        className={cx(styles.bar, isHeld && styles.held, byHand && styles.byHand)}
        style={{ background: background ?? all }}
        onPointerDown={(event) => take(event, 0, false)}
        onPointerMove={onPointerMove}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        data-testid="light-bar-line"
      >
        {sides.slice(1).map((side) => (
          <i key={side.from} style={{ left: percent(side.from) }} />
        ))}
        {chosen && said && (
          <>
            <span className={styles.veil} style={{ left: 0, width: percent(chosen.from) }} />
            <span className={styles.veil} style={{ left: percent(chosen.to), right: 0 }} />
            <span
              className={styles.chosen}
              style={{ left: percent(chosen.from), width: percent(chosen.to - chosen.from) }}
              role="slider"
              tabIndex={0}
              aria-label={t("roomMap:view.list.stretch")}
              aria-valuemin={1}
              aria-valuemax={parts.count}
              aria-valuenow={said.first + 1}
              aria-valuetext={reachName(parts, chosen, t)}
              onKeyDown={onKeyDown}
              data-testid="light-bar-stretch"
            >
              <b onPointerDown={(event) => take(event, chosen.to, true)} data-end="from" />
              <b onPointerDown={(event) => take(event, chosen.from, true)} data-end="to" />
            </span>
          </>
        )}
      </div>
    </div>
  );
}
