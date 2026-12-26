import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { SavedStrip } from "@/features/strips/model/placementStrip";
import { PAINT_LENGTH } from "@/shared/contracts/painting";
import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";
import { type Rgb, rgbToHex } from "@/shared/lib/color";
import { cx } from "@/shared/lib/cx";

import type { Reach } from "../../model/lightParts";
import { bandPath, type BandRun, placeUnder, type SeenRun, type Spot, spotAt, stripBand } from "../../model/stripBand";
import type { RoomSight } from "./roomSight";
import styles from "./StripBand.module.css";
import { CATCH_PX, type LightAlong, useStretchHand } from "./useStretchHand";

/** A strip whose ends are this close goes all the way round. */
const RING_PX = 40;

const isAt = (a: Spot, b: Spot) => Math.abs(a.x - b.x) < 0.05 && Math.abs(a.y - b.y) < 0.05;

function seenNow(runs: readonly BandRun[], sight: RoomSight): SeenRun[] {
  const project = sight.project();
  return project ? runs.map(({ a, b, from, to }) => ({ from, to, a: project(a), b: project(b) })) : [];
}

/** `own` and what is between, cut at the ends of `chosen`, each in its colour. */
function pieces({ own, chosen }: LightAlong, all: Rgb): (Reach & { colour: string; isMeant: boolean })[] {
  const cuts = [...new Set([0, PAINT_LENGTH, ...[...own, ...(chosen ? [chosen] : [])].flatMap(({ from, to }) => [from, to])])].sort((a, b) => a - b);
  return cuts.slice(1).map((to, i) => {
    const from = cuts[i]!;
    const look = own.find((one) => one.from <= from && to <= one.to);
    return { from, to, colour: rgbToHex(look ?? all), isMeant: !chosen || (chosen.from <= from && to <= chosen.to) };
  });
}

/**
 * The strip that is picked, brought out as a band over the room: a hand outside its screen and before whatever stands
 * there, as wide on screen at every zoom. It is worked as the bar in the dock is, which has the keys; a drag beside it
 * turns the room.
 */
export function StripBand({ config, strips, strip, along, all, sight }: { config: RoomMapConfig; strips: readonly SavedStrip[]; strip: UsbStripPlacement; along: LightAlong; all: Rgb; sight: RoomSight }) {
  const runs = useMemo(() => stripBand(config, strips, strip), [config, strips, strip]);
  const [seen, setSeen] = useState<SeenRun[]>([]);
  const rootRef = useRef<SVGSVGElement | null>(null);
  const lineRef = useRef<SVGPathElement | null>(null);

  useLayoutEffect(() => {
    const look = () =>
      setSeen((was) => {
        const now = seenNow(runs, sight);
        return now.length === was.length && now.every((run, i) => run.from === was[i]!.from && run.to === was[i]!.to && isAt(run.a, was[i]!.a) && isAt(run.b, was[i]!.b)) ? was : now;
      });
    look();
    return sight.listen(look);
  }, [runs, sight]);

  const [first, last] = [seen[0]?.a, seen[seen.length - 1]?.b];
  const { isHeld, take, handlers } = useStretchHand({
    along,
    placeAt: (clientX, clientY) => {
      const { left, top } = rootRef.current!.getBoundingClientRect();
      return placeUnder(seen, { x: clientX - left, y: clientY - top }, CATCH_PX);
    },
    isRing: first !== undefined && last !== undefined && seen.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < RING_PX,
    ref: lineRef,
  });

  // The wheel zooms the room over the band too. Not passive, or a pinch zoomed the page.
  useEffect(() => {
    const root = rootRef.current;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      root?.parentElement?.querySelector("canvas")?.dispatchEvent(new WheelEvent("wheel", event));
    };
    root?.addEventListener("wheel", onWheel, { passive: false });
    return () => root?.removeEventListener("wheel", onWheel);
  }, []);

  const { chosen } = along;
  const whole = bandPath(seen, { from: 0, to: PAINT_LENGTH });
  const laid = pieces(along, all);
  const line = ({ from, to, colour, isMeant }: (typeof laid)[number]) => <path key={from} className={styles.piece} data-aside={!isMeant || undefined} d={bandPath(seen, { from, to })} style={{ color: colour }} />;
  // Under the corners and the two ends, where one colour's line stops square.
  const joints = seen.flatMap(({ a, b, from, to }, i) => [{ at: a, place: from }, ...(i === seen.length - 1 ? [{ at: b, place: to - 1 }] : [])]);
  const ends = chosen ? [{ end: "from", at: spotAt(seen, chosen.from, true), stays: chosen.to }, { end: "to", at: spotAt(seen, chosen.to), stays: chosen.from }] : [];

  return (
    <svg ref={rootRef} className={cx(styles.band, isHeld && styles.held)} aria-hidden="true" data-testid="strip-band">
      <path className={styles.ground} d={whole} />
      {joints.map(({ at, place }) => {
        const own = laid.find(({ to }) => place < to)!;
        return <circle key={place} className={styles.joint} data-aside={!own.isMeant || undefined} cx={at.x} cy={at.y} r={6} style={{ color: own.colour }} />;
      })}
      {laid.filter(({ isMeant }) => !isMeant).map(line)}
      {chosen && <path className={styles.frame} d={bandPath(seen, chosen)} />}
      {laid.filter(({ isMeant }) => isMeant).map(line)}
      <path ref={lineRef} className={styles.hit} d={whole} {...handlers} data-testid="strip-band-line" />
      {ends.map(
        ({ end, at, stays }) =>
          at && (
            <g key={end} className={styles.end} transform={`translate(${at.x.toFixed(1)} ${at.y.toFixed(1)})`} onPointerDown={(event) => take(event, stays)} data-end={end}>
              <circle r={15} className={styles.reach} />
              <circle r={8} className={styles.knob} />
            </g>
          ),
      )}
    </svg>
  );
}
