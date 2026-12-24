// The screen from above, as the 3D room builds it: a thin dark panel lit along the side it faces, a
// TV's wide case behind it or a monitor's narrow one and its foot, a wide monitor bent round the
// sitter. It faces the plan's foot, as it does in the room.
import { useId } from "react";

import { hexCss } from "@/features/room-view/model/furnitureModel";
import { SCREEN_KINDS, type ScreenAspect, type ScreenKind, screenHeightPerWidth } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";

import styles from "./ScreenGlyph.module.css";

const PANEL = hexCss(0x121315);
const CASE = hexCss(0x2b2d31);
const FOOT = hexCss(0x5c6168);
/** How far its light is drawn into the room, metres. */
const THROW = 0.24;

/** A box `width` by `depth` metres, the screen across its middle; it fills whatever holds it. */
export function ScreenGlyph({
  width,
  depth,
  kind,
  aspect,
  className,
}: {
  width: number;
  depth: number;
  kind: ScreenKind;
  aspect: ScreenAspect;
  className?: string;
}) {
  const glow = useId();
  const w = Math.max(width, 0.05);
  const d = Math.max(depth, 0.02);
  const monitor = kind === SCREEN_KINDS.MONITOR;
  const curved = monitor && screenHeightPerWidth(aspect) < 0.45;
  const mid = d / 2;
  // Twice the bend, where a quadratic's middle handle sits.
  const bend = curved ? (w * w) / (8 * 1.8) : 0;
  const face = (y: number) => `M0 ${y + bend} Q${w / 2} ${y - bend} ${w} ${y + bend}`;
  const caseW = monitor ? Math.min(w * 0.5, 0.42) : w * 0.78;
  const front = mid + 0.014;
  return (
    <svg className={cx(styles.screen, className)} viewBox={`0 0 ${w} ${d}`} preserveAspectRatio="none" aria-hidden="true" focusable="false" data-screen={kind}>
      <defs>
        <linearGradient id={glow} gradientUnits="userSpaceOnUse" x1="0" y1={front} x2="0" y2={front + THROW}>
          <stop offset="0" stopColor="currentColor" stopOpacity="0.45" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${face(front)} L${w * 1.04} ${front + THROW} L${w * -0.04} ${front + THROW} Z`} fill={`url(#${glow})`} />
      {monitor &&
        (curved ? (
          <path className={styles.foot} d={`M${w * 0.27} ${mid + 0.13} L${w / 2} ${mid - 0.05} L${w * 0.73} ${mid + 0.13}`} fill="none" stroke={FOOT} />
        ) : (
          <rect x={w / 2 - Math.min(0.125, w * 0.21)} y={mid - 0.09} width={Math.min(0.25, w * 0.42)} height={0.18} rx={0.01} fill={FOOT} />
        ))}
      <rect x={w / 2 - caseW / 2} y={mid - 0.05} width={caseW} height={0.05} rx={0.012} fill={CASE} />
      <path className={styles.panel} d={face(mid)} fill="none" stroke={PANEL} />
      <path className={styles.glass} d={face(front)} fill="none" stroke="currentColor" />
    </svg>
  );
}
