import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { RoomDimensions } from "@/shared/contracts/roomMap";

import { slidShape } from "../../model/aboveWalls";
import { type FootprintShape, moveShapeTo, shapeGrip } from "../../model/roomFootprint";
import type { SketchBook } from "../../state/useAboveGround";
import { usePointerDrag } from "../objects/usePointerDrag";
import styles from "./AboveNotch.module.css";

/** In the cut of a room that has one: a mark that slides it along the walls or to another one, and a × that takes
 *  it away. The pointer's alone: the shape's own fields in the room's panel are the keyboard's way. */
export function AboveNotch({
  shape,
  dimensions,
  scale,
  book,
  onChange,
}: {
  shape: FootprintShape;
  dimensions: RoomDimensions;
  /** Pixels a metre on screen. */
  scale: number;
  book: SketchBook;
  onChange: (shape: FootprintShape) => void;
}) {
  const { t } = useTranslation();
  const [held, setHeld] = useState<FootprintShape | null>(null);
  const grip = shapeGrip(shape, dimensions);
  const slide = (dx: number, dy: number) => moveShapeTo(shape, dimensions, { x: grip!.x + dx / scale, y: grip!.y + dy / scale });
  const end = () => {
    setHeld(null);
    book.draw(null);
  };
  const drag = usePointerDrag({
    move({ dx, dy }) {
      const next = slide(dx, dy);
      setHeld(next);
      book.draw({ kind: "walls", wall: null, ...slidShape(next, dimensions) });
    },
    drop({ dx, dy }) {
      end();
      onChange(slide(dx, dy));
    },
    cancel: end,
  });
  const at = held ? shapeGrip(held, dimensions) : grip;
  if (!at) return null;
  return (
    <div
      className={styles.notch}
      style={{ left: at.x * scale, top: at.y * scale }}
      aria-hidden="true"
      // It is not the picked piece's, whose menu the marks over the room open.
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <span
        className={styles.move}
        title={t("roomMap:shape.moveHint")}
        data-testid="room-shape-grip"
        onPointerDown={(event) => drag.start(event)}
        {...drag.bind}
      >
        <svg viewBox="0 0 16 16">
          <path
            d="M8 1.5v13M1.5 8h13M8 1.5 6 3.5M8 1.5l2 2M8 14.5l-2-2M8 14.5l2-2M1.5 8l2-2M1.5 8l2 2M14.5 8l-2-2M14.5 8l-2 2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      </span>
      {/* No button: pressed, it took the focus along as it went, and the room's keys with it. */}
      <span className={styles.remove} title={t("roomMap:shape.removeHint")} data-testid="room-shape-remove" onClick={() => onChange({ kind: "rect" })}>
        <svg viewBox="0 0 12 12">
          <path d="M3 3l6 6M9 3l-6 6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      </span>
    </div>
  );
}
