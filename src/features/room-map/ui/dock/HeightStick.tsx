import { type CSSProperties, type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { formatNumber } from "@/shared/lib/formatNumber";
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

/** The card's height as a stick beside the light in the room, from its floor to its ceiling at
 *  `ceiling` metres; what the light can reach of that is marked on it. */
export function HeightStick({
  id,
  field,
  ceiling,
  follow,
  under = null,
  onLeave,
}: {
  id: string;
  field: HeightField;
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
  const { stop } = field;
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
    const next = to[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    // The editor's arrows move the light across the floor.
    event.preventDefault();
    event.stopPropagation();
    const metres = clamp(roundTo(next, 2), field.min, field.max);
    if (metres === field.value) return;
    if (!keyed.current) markFrom();
    keyed.current = true;
    field.onChange(metres, { stop: false, held: event.repeat, typed: false });
  };

  return (
    <div ref={stickRef} className={styles.stick} style={shares} data-away="" data-testid="height-stick">
      <div
        role="slider"
        tabIndex={0}
        className={styles.track}
        aria-label={t("roomMap:inspector.hueHeightAriaLabel")}
        aria-orientation="vertical"
        aria-valuemin={roundTo(field.min, 2)}
        aria-valuemax={roundTo(field.max, 2)}
        aria-valuenow={roundTo(field.value, 2)}
        aria-valuetext={field.valueText ?? `${formatNumber(field.value, 2)} m`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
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
      {/* The card has the same button in its row; here it is the pointer's. */}
      {stop && !stop.on && (
        <button type="button" tabIndex={-1} aria-hidden="true" className={styles.stop} data-over={stop.at >= field.value || undefined} title={stop.title} onClick={stop.onPress}>
          <span className={styles.stopWord}>{stop.label}</span>
        </button>
      )}
      <span className={styles.value} aria-hidden="true">
        <span>{`${formatNumber(field.value, 2)} m`}</span>
        {stop?.on && <span className={styles.standing}>{`· ${stop.label}`}</span>}
      </span>
    </div>
  );
}
