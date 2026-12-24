import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { clamp, roundTo } from "@/shared/lib/math";

import type { FollowSpot } from "../../state/useStandingSpot";
import type { HeightField } from "./card";
import { takenToStop } from "./CardParts";
import { ROOM_MAP_FIT_INSETS } from "./dockGeometry";
import styles from "./HeightStick.module.css";
import { placeStick } from "./stickPlacement";

const STEP_M = 0.05;
const COARSE_STEP_M = 0.5;
/** A press this close to the thumb takes hold of it; one further off moves it there. */
const GRAB_PX = 14;

/** The card's height as a stick beside the light in the room, from its floor to its ceiling. */
export function HeightStick({ id, field, follow, onLeave }: { id: string; field: HeightField; follow: FollowSpot; onLeave: () => void }) {
  const { t } = useTranslation();
  const stickRef = useRef<HTMLDivElement | null>(null);
  const grab = useRef<{ offset: number; moved: boolean } | null>(null);
  const keyed = useRef(false);
  const span = Math.max(1e-6, field.max - field.min);
  const share = clamp((field.value - field.min) / span, 0, 1) * 100;
  const { stop } = field;
  const stopShare = stop ? clamp((stop.at - field.min) / span, 0, 1) * 100 : 0;
  // Clear of the value's own label where the two are close.
  const stopTop = stopShare >= share ? `min(${100 - stopShare}%, ${100 - share}% - 28px)` : `max(${100 - stopShare}%, ${100 - share}% + 28px)`;

  useLayoutEffect(
    () =>
      // Written straight to the element, a frame at a time: a render per frame would cost the room its budget.
      follow((spot) => {
        const stick = stickRef.current;
        if (!stick) return;
        const place = spot?.id === id ? placeStick(spot, ROOM_MAP_FIT_INSETS) : null;
        stick.toggleAttribute("data-away", place === null);
        if (!place) return;
        stick.dataset.side = place.side;
        stick.style.height = `${place.height}px`;
        stick.style.transform = `translate(${place.left}px, ${place.top}px)`;
      }),
    [follow, id],
  );

  const metresAt = (event: PointerEvent<HTMLElement>, offset: number) => {
    const box = event.currentTarget.getBoundingClientRect();
    return field.min + (1 - clamp((event.clientY + offset - box.top) / Math.max(1, box.height), 0, 1)) * span;
  };
  const dragTo = (event: PointerEvent<HTMLElement>) => {
    const held = grab.current;
    if (!held) return;
    const { metres, stop: onStop } = takenToStop(field, clamp(roundTo(metresAt(event, held.offset), 2), field.min, field.max));
    if (metres === field.value) return;
    field.onChange(metres, { stop: onStop, held: held.moved, typed: false });
    held.moved = true;
  };
  const letGo = () => {
    if (!grab.current && !keyed.current) return;
    grab.current = null;
    keyed.current = false;
    field.onRelease?.();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? COARSE_STEP_M : STEP_M;
    const to: Record<string, number> = {
      ArrowUp: field.value + step,
      ArrowRight: field.value + step,
      ArrowDown: field.value - step,
      ArrowLeft: field.value - step,
      PageUp: field.value + COARSE_STEP_M,
      PageDown: field.value - COARSE_STEP_M,
      Home: field.min,
      End: field.max,
    };
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onLeave();
      return;
    }
    const next = to[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    // The editor's arrows move the light across the floor.
    event.preventDefault();
    event.stopPropagation();
    const metres = clamp(roundTo(next, 2), field.min, field.max);
    if (metres === field.value) return;
    keyed.current = true;
    field.onChange(metres, { stop: false, held: event.repeat, typed: false });
  };

  return (
    <div ref={stickRef} className={styles.stick} data-away="" data-testid="height-stick">
      <div
        role="slider"
        tabIndex={0}
        className={styles.track}
        aria-label={t("roomMap:inspector.hueHeightAriaLabel")}
        aria-orientation="vertical"
        aria-valuemin={roundTo(field.min, 2)}
        aria-valuemax={roundTo(field.max, 2)}
        aria-valuenow={roundTo(field.value, 2)}
        aria-valuetext={field.valueText ?? `${field.value.toFixed(2)} m`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          const box = event.currentTarget.getBoundingClientRect();
          const toThumb = box.top + (1 - share / 100) * box.height - event.clientY;
          grab.current = { offset: Math.abs(toThumb) <= GRAB_PX ? toThumb : 0, moved: false };
          dragTo(event);
        }}
        onPointerMove={dragTo}
        onPointerUp={letGo}
        onPointerCancel={letGo}
        onKeyDown={onKeyDown}
        onKeyUp={letGo}
        onBlur={letGo}
      >
        <span className={styles.line} aria-hidden="true">
          <span className={styles.fill} style={{ transform: `scaleY(${share / 100})` }} />
        </span>
        {stop && <span className={styles.notch} style={{ top: `${100 - stopShare}%` }} aria-hidden="true" />}
        <span className={styles.thumb} style={{ top: `${100 - share}%` }} aria-hidden="true" />
      </div>
      {/* The card has the same button in its row; here it is the pointer's. */}
      {stop && !stop.on && (
        <button type="button" tabIndex={-1} aria-hidden="true" className={styles.stop} style={{ top: stopTop }} title={stop.title} onClick={stop.onPress}>
          <span className={styles.stopWord}>{stop.label}</span>
        </button>
      )}
      <span className={styles.value} style={{ top: `${100 - share}%` }} aria-hidden="true">
        {field.value.toFixed(2)} m{stop?.on ? ` · ${stop.label}` : ""}
      </span>
    </div>
  );
}
