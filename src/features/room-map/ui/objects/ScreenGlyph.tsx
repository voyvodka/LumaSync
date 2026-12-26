// The screen from above, as the 3D room builds it: a thin dark panel lit along the side it faces, a
// TV's wide case behind it or a monitor's narrow one and its foot, a wide monitor bent round the
// sitter. It faces the plan's foot, as it does in the room.
import { useId } from "react";

import { hexCss, screenBend } from "@/features/room-view/model/furnitureModel";
import { armPost, type ScreenHold } from "@/features/room-view/model/screenHold";
import { SCREEN_KINDS, SCREEN_STYLES, type ScreenAspect, type ScreenKind } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";

import styles from "./ScreenGlyph.module.css";

const PANEL = hexCss(0x121315);
const CASE = hexCss(0x2b2d31);
const FOOT = hexCss(0x5c6168);
const STEEL = hexCss(0xa9aeb6);
const OAK = hexCss(0xb88d63);
/** Round the frame, or it was lost on a unit of the same oak. */
const OAK_EDGE = hexCss(0x5a3c28);
/** How far its light is drawn into the room, metres. */
const THROW = 0.24;

/** A box `width` by `depth` metres, the screen across its middle; it fills whatever holds it. */
export function ScreenGlyph({
  width,
  depth,
  kind,
  aspect,
  bent,
  hold = null,
  middle = 0,
  dark = false,
  className,
}: {
  width: number;
  depth: number;
  kind: ScreenKind;
  aspect: ScreenAspect;
  /** How it was picked to be bent, as stored. */
  bent?: unknown;
  /** What holds it, for a style other than the kind's own; without it the kind's own is drawn. */
  hold?: ScreenHold | null;
  /** How far from the TV wall its middle is drawn: the 3D room moves a monitor out from there. */
  middle?: number;
  /** One the lights do not follow: it has no picture, and throws no light into the room. */
  dark?: boolean;
  className?: string;
}) {
  const glow = useId();
  const w = Math.max(width, 0.05);
  const d = Math.max(depth, 0.02);
  const monitor = kind === SCREEN_KINDS.MONITOR;
  const curve = screenBend(kind, aspect, w, bent);
  const mid = d / 2;
  // Twice the bend, where a quadratic's middle handle sits.
  const bend = curve === null ? 0 : (w * w) / (8 * curve);
  const face = (y: number) => `M0 ${y + bend} Q${w / 2} ${y - bend} ${w} ${y + bend}`;
  const caseW = monitor ? Math.min(w * 0.5, 0.42) : w * 0.78;
  const front = mid + 0.014;
  const by = hold?.by;
  const ownStand = monitor && (!hold || hold.style === SCREEN_STYLES.COLUMN || by === "column");
  const post = by === "arm" && hold ? armPost({ ...hold, y: middle }) : null;
  const disc = curve === null ? Math.min(0.12, w * 0.2) : 0.14;
  return (
    <svg className={cx(styles.screen, className)} viewBox={`0 0 ${w} ${d}`} preserveAspectRatio="none" aria-hidden="true" focusable="false" data-screen={kind}>
      {!dark && (
        <>
          <defs>
            <linearGradient id={glow} gradientUnits="userSpaceOnUse" x1="0" y1={front} x2="0" y2={front + THROW}>
              <stop offset="0" stopColor="currentColor" stopOpacity="0.45" />
              <stop offset="1" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={`${face(front)} L${w * 1.04} ${front + THROW} L${w * -0.04} ${front + THROW} Z`} fill={`url(#${glow})`} />
        </>
      )}
      {by === "plate" && <rect data-stand="plate" x={w / 2 - Math.min(0.23, w * 0.21)} y={mid - 0.08} width={Math.min(0.46, w * 0.42)} height={0.22} rx={0.01} fill={STEEL} />}
      {by === "disc" && <circle data-stand="disc" cx={w / 2} cy={mid + Math.max(-0.025, disc - 0.134)} r={disc} fill={STEEL} />}
      {post && (
        <g data-stand="arm" transform={`translate(${w / 2} ${mid})`}>
          <path className={styles.foot} d={`M0 -0.05 L${post.dx * 0.42} ${Math.max((post.dy - 0.05) / 2 - 0.045, 0.02 - middle)} L${post.dx} ${post.dy}`} fill="none" stroke={FOOT} />
          <rect x={post.dx - 0.0375} y={post.dy - 0.031} width={0.075} height={0.062} rx={0.01} fill={CASE} transform={`rotate(${post.turn} ${post.dx} ${post.dy})`} />
        </g>
      )}
      {hold?.pole && (
        <g data-stand="pole" transform={`translate(${w / 2} ${mid})`}>
          <path className={styles.foot} d={`M0 -0.05 L${hold.pole.dx} ${hold.pole.dy}`} fill="none" stroke={FOOT} />
          <circle cx={hold.pole.dx} cy={hold.pole.dy} r={0.035} fill={CASE} />
        </g>
      )}
      {ownStand &&
        (curve !== null ? (
          <path className={styles.foot} d={`M${w * 0.27} ${mid + 0.07} L${w / 2} ${mid - 0.05} L${w * 0.73} ${mid + 0.07}`} fill="none" stroke={FOOT} />
        ) : (
          <rect x={w / 2 - Math.min(0.125, w * 0.21)} y={mid - 0.09} width={Math.min(0.25, w * 0.42)} height={0.18} rx={0.01} fill={FOOT} />
        ))}
      <rect x={w / 2 - caseW / 2} y={mid - 0.05} width={caseW} height={0.05} rx={0.012} fill={CASE} />
      <path className={styles.panel} d={face(mid)} fill="none" stroke={PANEL} />
      {hold?.style === SCREEN_STYLES.FRAME && <rect data-stand="frame" x={-0.034} y={mid - 0.036} width={w + 0.068} height={0.05} rx={0.006} fill={OAK} stroke={OAK_EDGE} strokeWidth={1.5} />}
      <path className={styles.glass} d={face(front)} fill="none" stroke={dark ? FOOT : "currentColor"} data-dark={dark || undefined} />
    </svg>
  );
}
