import { memo } from "react";

import { type DoorStructure, type RoomCorner, type RoomMapConfig, type RoomStructure, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";
import { cx } from "@/shared/lib/cx";

import type { WallMark } from "../../model/aboveMarks";
import { anchorWallItem, doorSwing, type WallAnchor, wallEnds } from "../../model/roomStructures";
import styles from "./AboveOverlay.module.css";

/** Drawn twice, white over a dark edge, so it reads on any floor. */
export function Outlined({ d, dashed = false, width = 1.5 }: { d: string; dashed?: boolean; width?: number }) {
  return (
    <>
      <path d={d} className={styles.under} strokeWidth={width + 2} />
      <path d={d} className={cx(styles.line, dashed && styles.dashed)} strokeWidth={width} />
    </>
  );
}

const path = (points: readonly RoomCorner[], scale: number, close = false) => `${points.map((p, i) => `${i ? "L" : "M"}${p.x * scale} ${p.y * scale}`).join("")}${close ? "Z" : ""}`;

/** Of the house itself: what cannot be made out from above, or is left out because it hangs over the room. */
export const AboveHouse = memo(function AboveHouse({ config, scale }: { config: Pick<RoomMapConfig, "structures" | "dimensions" | "footprint">; scale: number }) {
  return (
    <g>
      {resolveRoomStructures(config).map((s) => (
        <g key={s.id} data-structure={s.kind}>
          {shapeOf(s, config, scale)}
        </g>
      ))}
    </g>
  );
});

function shapeOf(s: RoomStructure, config: Pick<RoomMapConfig, "dimensions" | "footprint">, scale: number) {
  if (s.kind === STRUCTURE_KINDS.BEAM) {
    const length = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) || 1;
    const [ax, ay] = [(-(s.y2 - s.y1) / length) * (s.width / 2), ((s.x2 - s.x1) / length) * (s.width / 2)];
    return <Outlined d={path([{ x: s.x1 + ax, y: s.y1 + ay }, { x: s.x2 + ax, y: s.y2 + ay }, { x: s.x2 - ax, y: s.y2 - ay }, { x: s.x1 - ax, y: s.y1 - ay }], scale, true)} dashed width={1} />;
  }
  if (s.kind !== STRUCTURE_KINDS.NICHE) return null;
  const on = anchorWallItem(s, config);
  if (!on) return null;
  const [a, b] = wallEnds(on);
  const out = (p: RoomCorner) => (on.alongX ? { x: p.x, y: p.y - on.inward * s.depth } : { x: p.x - on.inward * s.depth, y: p.y });
  return <Outlined d={path([a, out(a), out(b), b], scale)} dashed width={1} />;
}

/** To each side of the wall's face: the glass in the wall, the frame before it. */
const GLASS_M = 0.05;
const FRAME_PX = 3.5;

/** Along what is on a wall, `into` pixels into the room from the wall's face. */
function inWall(on: WallAnchor, scale: number, into: number): string {
  const off = on.inward * into;
  const [a, b] = wallEnds(on).map((p) => ({ x: p.x * scale + (on.alongX ? 0 : off), y: p.y * scale + (on.alongX ? off : 0) })) as [RoomCorner, RoomCorner];
  return `M${a.x} ${a.y}L${b.x} ${b.y}`;
}

/** A window or a picture along its wall, a few pixels deep: from above each is an edge. */
export function WallBar({ mark: { on }, scale, colour, picked }: { mark: WallMark; scale: number; colour: string | null; picked: boolean }) {
  const line = inWall(on, scale, colour === null ? -GLASS_M * scale : FRAME_PX);
  return (
    <>
      <path d={line} className={cx(styles.edge, picked && styles.picked)} strokeWidth={picked ? 9 : 7} strokeLinecap="round" />
      <path d={line} fill="none" className={colour === null ? styles.glass : undefined} stroke={colour ?? undefined} strokeWidth={4} strokeLinecap="round" />
    </>
  );
}

/** A door's swing, its leaf open; picked, its gap in the wall is marked as a window is. */
export function DoorMark({ door, on, scale, picked }: { door: DoorStructure; on: WallAnchor; scale: number; picked: boolean }) {
  const { hinge, jamb, leafEnd, sweep } = doorSwing(door, on);
  const r = on.width * scale;
  const gap = inWall(on, scale, -GLASS_M * scale);
  return (
    <>
      <Outlined d={`M${jamb.x * scale} ${jamb.y * scale}A${r} ${r} 0 0 ${sweep} ${leafEnd.x * scale} ${leafEnd.y * scale}L${hinge.x * scale} ${hinge.y * scale}`} dashed width={1.25} />
      {picked && (
        <g strokeLinecap="round">
          <path d={gap} className={styles.picked} strokeWidth={9} />
          <path d={gap} className={styles.line} strokeWidth={4} />
        </g>
      )}
    </>
  );
}

/** The floor's lines, with the room's middle, inside its walls. */
export const AboveGrid = memo(function AboveGrid({ corners, dimensions, step, stroke, scale }: { corners: readonly RoomCorner[]; dimensions: RoomMapConfig["dimensions"]; step: number; stroke: number; scale: number }) {
  const { widthMeters: w, depthMeters: d } = dimensions;
  const lines = (length: number) => Array.from({ length: Math.floor(length / 2 / step) * 2 + 1 }, (_, i) => length / 2 + (i - Math.floor(length / 2 / step)) * step).filter((at) => Math.abs(at - length / 2) > 1e-6);
  return (
    <g data-testid="above-grid">
      <clipPath id="above-floor">
        <path d={path(corners, scale, true)} />
      </clipPath>
      <g clipPath="url(#above-floor)">
        <path className={styles.grid} strokeWidth={stroke} d={[...lines(w).map((x) => `M${x * scale} 0V${d * scale}`), ...lines(d).map((y) => `M0 ${y * scale}H${w * scale}`)].join("")} />
        <path className={styles.cross} strokeWidth={stroke} d={`M${(w / 2) * scale} 0V${d * scale}M0 ${(d / 2) * scale}H${w * scale}`} />
      </g>
    </g>
  );
});
