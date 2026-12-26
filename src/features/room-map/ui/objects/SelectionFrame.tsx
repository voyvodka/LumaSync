import { type PointerEvent as ReactPointerEvent, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";

import styles from "./SelectionFrame.module.css";
import { pastSlop, useEscapeCancels } from "./dragIntent";
import { placeName } from "../../model/aboveLabels";
import { IS_MAC } from "../keyCaps";
import { useSelectionLayer, WordsFloorContext } from "./selectionLayer";

/** A side or corner of the frame: which way its handle grows the piece, in the piece's own axes. */
export type FrameHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const FRAME_HANDLES: readonly FrameHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const ENDS: readonly FrameHandle[] = ["w", "e"];

/** −1, 0 or +1 along the piece's width (x) and depth (y) for a handle. */
export function handleSigns(handle: FrameHandle): { sx: -1 | 0 | 1; sy: -1 | 0 | 1 } {
  return {
    sx: handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0,
    sy: handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0,
  };
}

/** Where each handle points, in degrees clockwise from up, before the piece is turned. */
const HANDLE_ANGLE: Record<FrameHandle, number> = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 };
const CURSORS = ["ns-resize", "nesw-resize", "ew-resize", "nwse-resize"] as const;

/** The resize cursor along a handle's direction once the piece is turned: a turned sofa's side
 *  handle showed the unturned cursor, at right angles to the drag it makes. */
export function handleCursor(handle: FrameHandle, rotation: number): string {
  const angle = (((HANDLE_ANGLE[handle] + rotation) % 180) + 180) % 180;
  return CURSORS[Math.round(angle / 45) % 4]!;
}

/** The rotation a pointer at (`dx`, `dy`) from the centre asks for: the knob sits at the front, up. */
export function rotationToward(dx: number, dy: number, free: boolean): number {
  const raw = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  const step = free ? 1 : 15;
  return (((Math.round(raw / step) * step) % 360) + 360) % 360;
}

const TARGET_PX = 32;
/** A side this long on screen lets the front handle reach into the piece, clear of the knob. */
const DEEP_PX = 64;
/** A side shorter than this on screen cannot hold two 10 px marks apart with the piece showing between. */
const APART_PX = 24;

/** The handles a frame this size on screen has room for: a thin one keeps one at each end, for its length. */
export function frameHandles(width: number, height: number): readonly FrameHandle[] {
  if (Math.min(width, height) >= APART_PX) return FRAME_HANDLES;
  return width >= height ? ENDS : ["n", "s"];
}

/**
 * What the handles' targets depend on, from the frame's size on screen. Every target reaches out from
 * the frame, so it takes 4 px of the piece; a middle one narrows on a side too short for it beside the
 * corners, and has a thin piece's end to itself. With a knob above, the front handle cannot reach out
 * under it: it goes 24 px into a deep piece and keeps its 24 px height on a shallow one.
 */
export function handleTargets(width: number, height: number, turns: boolean): Record<string, string> {
  const along = (side: number) => `${side < APART_PX ? TARGET_PX : Math.min(TARGET_PX, side - 8)}px`;
  const front = !turns ? null : height >= DEEP_PX ? { top: -8, height: TARGET_PX } : { top: -12, height: 24 };
  return {
    "--mid-x": along(width),
    "--mid-y": along(height),
    ...(front ? { "--front-top": `calc(50% + ${front.top}px)`, "--front-bottom": "auto", "--front-h": `${front.height}px` } : {}),
  };
}

interface SelectionFrameProps {
  /** The piece's box on the plan, in the layer's pixels, before its rotation. */
  left: number;
  top: number;
  width: number;
  height: number;
  rotation: number;
  /** What the frame names, upright whatever the piece's rotation. */
  label?: string;
  editable: boolean;
  /** Said by its colour; without it, one that is not `editable` reads as locked. */
  locked?: boolean;
  /** The layer's own scale: the handles keep their size on screen. */
  zoom: number;
  /** Taken by its two ends alone, however large it is seen: a screen's depth is not the user's to say. */
  ends?: boolean;
  onResizeStart: (handle: FrameHandle) => void;
  /** The pointer's travel since the press, in screen pixels. */
  onResizeMove: (handle: FrameHandle, dx: number, dy: number, keepRatio: boolean) => void;
  onResizeEnd: () => void;
  /** Without all three the piece does not turn, and the frame has no knob. */
  onRotateStart?: () => void;
  onRotateMove?: (rotation: number) => void;
  onRotateEnd?: () => void;
  /** Esc, a cancelled pointer or the frame going away mid-gesture: the piece goes back as it was. */
  onCancel: () => void;
}

/**
 * The selected piece's frame, drawn in a layer over the room so a rug under a sofa keeps its handles:
 * handles that grow it from a side or a corner, and for a piece that turns a knob at its front that
 * does so in 15° steps (⇧ for any angle) and says which way it faces.
 */
export function SelectionFrame({
  left,
  top,
  width,
  height,
  rotation,
  label,
  editable,
  locked = !editable,
  zoom,
  ends = false,
  onResizeStart,
  onResizeMove,
  onResizeEnd,
  onRotateStart,
  onRotateMove,
  onRotateEnd,
  onCancel,
}: SelectionFrameProps) {
  const { t } = useTranslation();
  const layer = useSelectionLayer();
  const floor = useContext(WordsFloorContext);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const press = useRef<{ kind: "resize" | "rotate"; handle?: FrameHandle; x: number; y: number; middle: { x: number; y: number }; moved: boolean } | null>(null);
  // The handles a resize began with stay until it ends: one that made the piece thin took its own away.
  const [held, setHeld] = useState<readonly FrameHandle[] | null>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const cancel = () => {
    if (!press.current) return;
    press.current = null;
    setHeld(null);
    cancelRef.current();
  };
  useEscapeCancels(() => press.current !== null, cancel);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, on unmount, through the refs.
  useEffect(() => () => cancel(), []);
  if (!layer) return null;

  const handles = held ?? (ends ? ENDS : frameHandles(width * zoom, height * zoom));
  const begin = (event: ReactPointerEvent<HTMLElement>, kind: "resize" | "rotate", handle?: FrameHandle) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // Its middle as it was taken: turned beside a wall it slides off it, and the angle would change with that.
    const rect = frameRef.current?.getBoundingClientRect();
    const middle = rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : { x: event.clientX, y: event.clientY };
    press.current = { kind, handle, x: event.clientX, y: event.clientY, middle, moved: false };
    setHeld(handles);
    if (kind === "resize" && handle) onResizeStart(handle);
    else onRotateStart?.();
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const p = press.current;
    if (!p) return;
    // A press on a handle that never left it changes nothing: the knob snapped a 7° piece to 0°.
    if (!p.moved && !pastSlop(p.x, p.y, event.clientX, event.clientY)) return;
    p.moved = true;
    if (p.kind === "resize" && p.handle) {
      onResizeMove(p.handle, event.clientX - p.x, event.clientY - p.y, event.shiftKey);
      return;
    }
    onRotateMove?.(rotationToward(event.clientX - p.middle.x, event.clientY - p.middle.y, event.shiftKey));
  };
  const end = () => {
    const p = press.current;
    if (!p) return;
    press.current = null;
    setHeld(null);
    if (!p.moved) return;
    if (p.kind === "resize") onResizeEnd();
    else onRotateEnd?.();
  };

  const scale = 1 / zoom;
  // The name sits under what the turned piece covers, outside the turned frame: inside it, a piece
  // turned 180° carried its name up over its top handle.
  const turn = (rotation * Math.PI) / 180;
  const coveredHalfY = (Math.abs(width * Math.sin(turn)) + Math.abs(height * Math.cos(turn))) / 2;
  return createPortal(
    <>
      <div
        ref={frameRef}
        className={cx(styles.frame, locked && styles.locked)}
        style={{
          left,
          top,
          width,
          height,
          transform: `rotate(${rotation}deg)`,
          ["--frame-scale" as string]: scale,
          ...handleTargets(width * zoom, height * zoom, onRotateMove !== undefined),
        }}
        data-testid="selection-frame"
      >
        {editable ? (
          <>
            {onRotateMove ? (
              <>
                <span className={styles.stem} aria-hidden="true" />
                {/* No button, which keeps the focus after a press: the keys are the room's. */}
                <span
                  aria-hidden="true"
                  className={styles.knob}
                  title={t("roomMap:frame.rotate", { shift: IS_MAC ? "⇧" : t("common:keys.shift") })}
                  data-reach="handle"
                  data-testid="frame-rotate"
                  onPointerDown={(event) => begin(event, "rotate")}
                  onPointerMove={move}
                  onPointerUp={end}
                  onPointerCancel={cancel}
                  onLostPointerCapture={end}
                >
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M6 2.5 9 6.5H3Z" fill="currentColor" />
                  </svg>
                </span>
              </>
            ) : null}
            {handles.map((handle) => (
              <span
                key={handle}
                className={cx(styles.handle, styles[handle])}
                style={{ cursor: handleCursor(handle, rotation) }}
                data-reach="handle"
                data-testid={`frame-handle-${handle}`}
                onPointerDown={(event) => begin(event, "resize", handle)}
                onPointerMove={move}
                onPointerUp={end}
                onPointerCancel={cancel}
                onLostPointerCapture={end}
              />
            ))}
          </>
        ) : null}
      </div>
      {label ? (
        <span
          className={styles.label}
          style={{
            left: left + width / 2,
            top: placeName({ cy: top + height / 2, halfY: coveredHalfY, knob: onRotateMove ? { half: height / 2, turn: rotation } : null }, floor).top,
            transform: `translate(-50%, 0) scale(${scale})`,
          }}
        >
          {label}
        </span>
      ) : null}
    </>,
    layer,
  );
}
