import { useRef } from "react";

import type { FloorPlan } from "@/features/room-view/ui/aboveView";

import { type PictureSize, PLAN_CORNERS, type PlanCorner, type PlanRect, pulledCorner } from "../../model/floorPlan";
import { type SketchBook, useSketch } from "../../state/useAboveGround";
import { usePointerDrag } from "../objects/usePointerDrag";
import styles from "./AbovePlan.module.css";

/** The picked floor plan's frame, with a corner to pull at each end. The rest of it is carried from anywhere on it. */
export function AbovePlan({
  plan,
  scale,
  locked,
  keepsRatio,
  book,
  onHold,
  onChange,
}: {
  plan: FloorPlan;
  /** Pixels a metre on screen. */
  scale: number;
  locked: boolean;
  keepsRatio: boolean;
  book: SketchBook;
  onHold: (at: PlanRect | null) => void;
  onChange: (to: PlanRect, sized: boolean) => void;
}) {
  const sketch = useSketch(book);
  const at = sketch?.kind === "plan" ? sketch.rect : plan;
  const size: PictureSize = { width: plan.image.naturalWidth, height: plan.image.naturalHeight };
  const from = useRef<PlanRect>(plan);
  const pulled = (corner: PlanCorner, dx: number, dy: number) => pulledCorner(from.current, corner, dx / scale, dy / scale, size, keepsRatio);
  const end = () => {
    book.draw(null);
    onHold(null);
  };
  const drag = usePointerDrag<PlanCorner>({
    move({ dx, dy }, corner) {
      const rect = pulled(corner, dx, dy);
      book.draw({ kind: "plan", rect });
      onHold(rect);
    },
    drop({ dx, dy }, corner) {
      end();
      onChange(pulled(corner, dx, dy), true);
    },
    cancel: end,
  });
  return (
    <div className={styles.frame} data-locked={locked || undefined} style={{ left: at.x * scale, top: at.y * scale, width: at.width * scale, height: at.depth * scale }} aria-hidden="true" data-testid="above-plan">
      {!locked &&
        PLAN_CORNERS.map((corner) => (
          <span
            key={corner}
            className={styles.corner}
            data-corner={corner}
            data-reach="handle"
            data-mark-px={10}
            data-testid={`above-plan-${corner}`}
            onPointerDown={(event) => {
              from.current = plan;
              drag.start(event, corner);
            }}
            {...drag.bind}
          />
        ))}
    </div>
  );
}
