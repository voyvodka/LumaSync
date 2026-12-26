import type { StripShape } from "@/features/strips/model/stripShape";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { resolveScreenAspect, screenHeightPerWidth } from "@/shared/contracts/roomMap";

import styles from "./StripThumb.module.css";

const WIDTH = 44;
const HEIGHT = 26;
/** Drawn in from the box by this much, so the tape is inside the screen's outline as it is on its back. */
const INSET = 3.5;
/** Of the second lap from the first. */
const INNER = 3;
/** The leftover's lines, however many rows it is folded in, and the room between two. */
const SPARE_LINES = 3;
const SPARE_STEP = 2.5;

/** The strip as it runs behind the screen, seen from the front: a card's mark. */
export function StripThumb({ shape, tv }: { shape: StripShape; tv: NonNullable<RoomMapConfig["tvAnchor"]> }) {
  const [w, h] = [tv.width, tv.width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect))];
  const scale = Math.min((WIDTH - 2) / w, (HEIGHT - 2) / h);
  const [bw, bh] = [w * scale, h * scale];
  // A tape a couple of pixels from the outline would touch it: its box is the outline's, drawn in.
  const [sx, sy] = [(bw - 2 * INSET) / w, (bh - 2 * INSET) / h];
  /** The second lap is drawn as far inside the first as it has to be to be seen there. */
  const inner = (v: number, half: number) => v * (1 - INNER / half);
  const at = (x: number, y: number) => [(WIDTH / 2 + x * sx).toFixed(2), (HEIGHT / 2 - y * sy).toFixed(2)] as const;
  const { spare } = shape;
  const xs = spare.flatMap((row) => [row.x0, row.x1]);
  const [left, y] = at(Math.min(...xs), spare.length > 0 ? (spare[0]!.y0 + spare[spare.length - 1]!.y0) / 2 : 0);
  const [right] = at(Math.max(...xs), 0);
  return (
    <svg className={styles.thumb} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} aria-hidden="true" focusable="false" data-testid="strip-thumb">
      <rect className={styles.screen} x={(WIDTH - bw) / 2} y={(HEIGHT - bh) / 2} width={bw} height={bh} rx="2.5" />
      {shape.runs.map((run, i) => {
        const ends = [[run.x0, run.y0], [run.x1, run.y1]].map(([x, y]) => (run.inner ? at(inner(x!, bw / 2 - INSET), inner(y!, bh / 2 - INSET)) : at(x!, y!)));
        const [[x1, y1], [x2, y2]] = [ends[0]!, ends[1]!];
        return <line key={i} className={styles.run} data-edge={run.edge} x1={x1} y1={y1} x2={x2} y2={y2} />;
      })}
      {spare.length > 0 &&
        Array.from({ length: SPARE_LINES }, (_, i) => Number(y) + (i - 1) * SPARE_STEP).map((line) => (
          <line key={line} className={styles.spare} data-spare="" x1={left} y1={line} x2={right} y2={line} />
        ))}
    </svg>
  );
}
