import { useRef, useState } from "react";

import { type PieceBox, resizeFromHandle } from "../../model/pieceGeometry";
import { type FrameHandle, handleSigns } from "./SelectionFrame";

/**
 * A piece's handles and its knob, over the box it is stored at. Held only while a gesture has it: let go, it is
 * drawn as stored, since the map may keep less than was dragged or nothing at all, and then no new placement
 * comes to say so.
 */
export function usePieceHandles(
  stored: PieceBox,
  options: {
    /** Pixels a metre on screen. */
    pxPerMetre: number;
    /** The least it may be, from what it was. */
    least: (start: PieceBox) => number | readonly [number, number];
    /** What its sizes land on; 0 for any. */
    step: number;
    /** ⇧ keeps its proportions from a corner. */
    ratio: boolean;
    /** Whether a size has room where the piece stands: a handle goes no further. */
    fits: (box: PieceBox) => boolean;
    /** Where it stands turned so: beside a wall that is not where it stood. */
    turned?: (rotation: number) => PieceBox;
    /** Each step of the gesture, a turn or a size, and null as it ends. */
    show?: (box: PieceBox | null, turned: boolean) => void;
    /** Let go with another size, or another turn. */
    done: (box: PieceBox, turned: boolean) => void;
  },
) {
  const [held, setHeld] = useState<PieceBox | null>(null);
  const box = held ?? stored;
  const start = useRef(box);
  const hold = (next: PieceBox | null, turned = false) => {
    setHeld(next);
    options.show?.(next, turned);
  };
  const end = (turned: boolean) => {
    hold(null);
    if (!turned || box.r !== stored.r) options.done(box, turned);
  };
  return {
    box,
    held,
    setHeld,
    sizing: {
      onResizeStart: () => {
        start.current = box;
      },
      onResizeMove: (handle: FrameHandle, dx: number, dy: number, keepRatio: boolean) => {
        const { pxPerMetre: ppm, least, step, ratio, fits } = options;
        hold(resizeFromHandle(start.current, handleSigns(handle), dx / ppm, dy / ppm, { min: least(start.current), step, keepRatio: ratio && keepRatio, fits }));
      },
      onResizeEnd: () => end(false),
      onCancel: () => hold(null),
    },
    turning: {
      onRotateStart: () => {},
      onRotateMove: (r: number) => hold(options.turned?.(r) ?? { ...stored, r }, true),
      onRotateEnd: () => end(true),
    },
  };
}
