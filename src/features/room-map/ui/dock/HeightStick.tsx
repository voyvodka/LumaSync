import { type CSSProperties, type KeyboardEvent, type PointerEvent, useId, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { formatNumber } from "@/shared/lib/formatNumber";
import { clamp, roundTo } from "@/shared/lib/math";

import type { FollowSpot } from "../../state/useStandingSpot";
import type { StickField } from "./card";
import { HeightNumber } from "./CardParts";
import { ROOM_MAP_FIT_INSETS } from "./dockGeometry";
import styles from "./HeightStick.module.css";
import { placeStick } from "./stickPlacement";

const STEP_M = 0.05;
const COARSE_STEP_M = 0.5;
/** How far a dragged height is taken to the stop beside it: the ceiling, or the piece under the light. */
const STOP_REACH_M = 0.04;
/** A press this close to the thumb takes hold of it; one further off moves it there. */
const GRAB_PX = 14;

/** Takes a drag to the stop beside it. A key's steps are left as they are: 1 cm off the stop, each
 *  one would have been taken back to it. */
function takenToStop({ stop }: StickField, metres: number): { metres: number; stop: boolean } {
  const near = stop !== undefined && Math.abs(metres - stop.at) < STOP_REACH_M;
  return { metres: near ? stop.at : metres, stop: near };
}

/** The one place a height is set: a stick beside the thing in the room, from its floor to its ceiling at
 *  `ceiling` metres, what it can reach of that marked on it. Its number is pressed to type the height whole. */
export function HeightStick({
  id,
  field,
  ceiling,
  follow,
  under = null,
  onLeave,
}: {
  id: string;
  field: StickField;
  ceiling: number;
  follow: FollowSpot;
  /** The top of the piece under it, named on the stick from straight above, where nothing else says how high it is. */
  under?: { name: string; at: number } | null;
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const stickRef = useRef<HTMLDivElement | null>(null);
  const grab = useRef<{ offset: number; moved: boolean } | null>(null);
  const keyed = useRef(false);
  /** The height as the drag or the held key found it. */
  const from = useRef({ metres: 0, stop: false, unset: false });
  // The room's height at the stick's two ends, as the view last placed it.
  const ends = useRef({ low: 0, high: 1 });
  const { stop, hint, disabled = false } = field;
  const hintId = useId();
  const described = hint ? hintId : undefined;
  const shares = {
    "--at": field.value / ceiling,
    "--from": field.min / ceiling,
    "--to": field.max / ceiling,
    "--stop": stop && stop.at / ceiling,
    "--under": under && under.at / ceiling,
  } as CSSProperties;

  useLayoutEffect(
    () =>
      // Written straight to the element, a frame at a time: a render per frame would cost the room its budget.
      follow((spot) => {
        const stick = stickRef.current;
        if (!stick) return;
        const place = spot?.id === id ? placeStick(spot, ROOM_MAP_FIT_INSETS) : null;
        stick.toggleAttribute("data-away", place === null);
        if (!place) return;
        ends.current = place;
        stick.style.setProperty("--low", String(place.low));
        stick.style.setProperty("--high", String(place.high));
        stick.dataset.side = place.side;
        stick.toggleAttribute("data-above", spot?.above === true);
        stick.style.height = `${place.height}px`;
        stick.style.transform = `translate(${place.left}px, ${place.top}px)`;
      }),
    [follow, id],
  );

  const latest = useRef({ field, onLeave });
  latest.current = { field, onLeave };
  // Gone under the hand or with the focus on it: the card may stay, still holding, and the keys go
  // nowhere. Steps saved as they came stay; writing them back from here could bring a deleted thing back.
  useLayoutEffect(() => {
    const stick = stickRef.current;
    return () => {
      const holding = grab.current !== null || keyed.current;
      grab.current = null;
      keyed.current = false;
      if (holding) latest.current.field.onCancel?.();
      if (stick?.contains(document.activeElement)) latest.current.onLeave();
    };
  }, []);

  // Locked under the focus: what had it takes no more keys.
  useLayoutEffect(() => {
    if (disabled && stickRef.current?.contains(document.activeElement)) latest.current.onLeave();
  }, [disabled]);

  // Past the stick's ends too: where the dock or the top row cuts it, the drag goes on.
  const metresAt = (event: PointerEvent<HTMLElement>, offset: number) => {
    const box = event.currentTarget.getBoundingClientRect();
    const { low, high } = ends.current;
    return (high - ((event.clientY + offset - box.top) / Math.max(1, box.height)) * (high - low)) * ceiling;
  };
  const dragTo = (event: PointerEvent<HTMLElement>) => {
    const held = grab.current;
    if (!held) return;
    const { metres, stop: onStop } = takenToStop(field, clamp(roundTo(metresAt(event, held.offset), 2), field.min, field.max));
    if (metres === roundTo(field.value, 2)) return;
    field.onChange(metres, { stop: onStop, held: held.moved, typed: false });
    held.moved = true;
  };
  const letGo = () => {
    if (!grab.current && !keyed.current) return;
    grab.current = null;
    keyed.current = false;
    field.onRelease?.();
  };

  const markFrom = () => {
    from.current = { metres: field.value, stop: stop?.on ?? false, unset: field.fallback?.inUse ?? false };
  };
  const giveUp = () => {
    if (!grab.current && !keyed.current) return;
    grab.current = null;
    keyed.current = false;
    if (field.onCancel?.()) return;
    const { metres, stop: onStop, unset } = from.current;
    if (unset) {
      if (!field.fallback?.inUse) field.fallback?.onRestore(true);
    } else if (metres !== field.value) field.onChange(metres, { stop: onStop, held: true, typed: false });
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
      if (grab.current || keyed.current) giveUp();
      else onLeave();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      stickRef.current?.querySelector("input")?.focus();
      return;
    }
    const next = to[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    // The editor's arrows move the light across the floor.
    event.preventDefault();
    event.stopPropagation();
    const metres = clamp(roundTo(next, 2), field.min, field.max);
    if (disabled || metres === field.value) return;
    if (!keyed.current) markFrom();
    keyed.current = true;
    field.onChange(metres, { stop: false, held: event.repeat, typed: false });
  };

  return (
    <div ref={stickRef} className={styles.stick} style={shares} data-away="" data-held={disabled || undefined} data-testid="height-stick">
      <div
        role="slider"
        tabIndex={0}
        className={styles.track}
        aria-label={t("roomMap:inspector.hueHeightAriaLabel")}
        aria-orientation="vertical"
        aria-disabled={disabled || undefined}
        aria-describedby={described}
        aria-valuemin={roundTo(field.min, 2)}
        aria-valuemax={roundTo(field.max, 2)}
        aria-valuenow={roundTo(field.value, 2)}
        aria-valuetext={field.valueText ?? `${formatNumber(field.value, 2)} m`}
        onPointerDown={(event) => {
          if (event.button !== 0 || disabled) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          markFrom();
          const box = event.currentTarget.getBoundingClientRect();
          const { low, high } = ends.current;
          const light = box.top + ((high - field.value / ceiling) / (high - low)) * box.height;
          // The thumb waits at the stick's end while the light is past it.
          const near = Math.abs(clamp(light, box.top, box.bottom) - event.clientY) <= GRAB_PX;
          grab.current = { offset: near ? light - event.clientY : 0, moved: false };
          dragTo(event);
        }}
        onPointerMove={dragTo}
        onPointerUp={letGo}
        onPointerCancel={giveUp}
        onKeyDown={onKeyDown}
        onKeyUp={letGo}
        onBlur={letGo}
      >
        <span className={styles.line} aria-hidden="true">
          <span className={styles.reach} />
          <span className={styles.fill} />
        </span>
        {stop && <span className={styles.notch} aria-hidden="true" />}
        {under && <span className={cx(styles.notch, styles.underNotch)} aria-hidden="true" />}
        <span className={styles.thumb} aria-hidden="true" />
      </div>
      <span className={styles.ends} aria-hidden="true">
        <span>{t("roomMap:above.ceiling")}</span>
        <span>{t("roomMap:above.floor")}</span>
      </span>
      {under && (
        <span className={cx(styles.stopWord, styles.underName)} data-over={under.at > field.value || undefined} aria-hidden="true">
          {under.name}
        </span>
      )}
      {stop && !stop.on && !disabled && (
        <button
          type="button"
          className={styles.stop}
          data-over={stop.at >= field.value || undefined}
          aria-label={stop.title}
          title={stop.title}
          onClick={(event) => {
            // It goes with its own press, and the keys would go with it.
            if (event.detail === 0) stickRef.current?.querySelector<HTMLElement>("[role=slider]")?.focus();
            stop.onPress();
          }}
        >
          <span className={styles.stopWord}>{stop.label}</span>
        </button>
      )}
      <span className={styles.value} title={hint}>
        <HeightNumber field={field} describedBy={described} className={styles.number} />
        {stop?.on && <span className={styles.standing} aria-hidden="true">{`· ${stop.label}`}</span>}
      </span>
      {hint && (
        <span id={hintId} hidden>
          {hint}
        </span>
      )}
    </div>
  );
}
