import type { StripShape } from "@/features/strips/model/stripShape";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { resolveScreenAspect, screenHeightPerWidth } from "@/shared/contracts/roomMap";

import styles from "./StripThumb.module.css";

const WIDTH = 44;
const HEIGHT = 26;
/** Drawn in from the box by this much, so the tape is inside the screen's outline as it is on its back. */
const INSET = 3.5;

/** The strip as it runs behind the screen, seen from the front: a card's mark. */
export function StripThumb({ shape, tv }: { shape: StripShape; tv: NonNullable<RoomMapConfig["tvAnchor"]> }) {
  const [w, h] = [tv.width, tv.width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect))];
  const scale = Math.min((WIDTH - 2) / w, (HEIGHT - 2) / h);
  const [bw, bh] = [w * scale, h * scale];
  // A tape a couple of pixels from the outline would touch it: its box is the outline's, drawn in.
  const [sx, sy] = [(bw - 2 * INSET) / w, (bh - 2 * INSET) / h];
  const at = (x: number, y: number) => [(WIDTH / 2 + x * sx).toFixed(2), (HEIGHT / 2 - y * sy).toFixed(2)] as const;
  return (
    <svg className={styles.thumb} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} aria-hidden="true" focusable="false" data-testid="strip-thumb">
      <rect className={styles.screen} x={(WIDTH - bw) / 2} y={(HEIGHT - bh) / 2} width={bw} height={bh} rx="2.5" />
      {shape.runs.map((run, i) => {
        const [[x1, y1], [x2, y2]] = [at(run.x0, run.y0), at(run.x1, run.y1)];
        return <line key={i} className={styles.run} data-edge={run.edge} x1={x1} y1={y1} x2={x2} y2={y2} />;
      })}
    </svg>
  );
}
