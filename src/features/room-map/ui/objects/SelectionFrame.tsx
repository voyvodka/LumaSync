import { type PointerEvent as ReactPointerEvent, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";

import styles from "./SelectionFrame.module.css";
import { pastSlop, useEscapeCancels } from "./dragIntent";
import { useSelectionLayer } from "./selectionLayer";

/** A side or corner of the frame: which way its handle grows the piece, in the piece's own axes. */
export type FrameHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const FRAME_HANDLES: readonly FrameHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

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

/**
 * What the handles' targets depend on, from the frame's size on screen. Every target reaches out from
 * the frame, so it takes 4 px of the piece; a middle one narrows on a side too short for it beside the
 * corners. With a knob above, the front handle cannot reach out under it: it goes 24 px into a deep
 * piece and keeps its 24 px height on a shallow one.
 */
export function handleTargets(width: number, height: number, turns: boolean): Record<string, string> {
  const along = (side: number) => `${Math.min(TARGET_PX, Math.max(0, side - 8))}px`;
  const front = !turns ? null : height >= DEEP_PX ? { top: -8, height: TARGET_PX } : { top: -12, height: 24 };
  return {
    "--mid-x": along(width),
    "--mid-y": along(height),
    ...(front ? { "--front-top": `calc(50% + ${front.top}px)`, "--front-bottom": "auto", "--front-h": `${front.height}px` } : {}),
  };
}

interface SelectionFrameProps {
  /** The piece's box on the plan, in object-layer pixels, before its rotation. */
  left: number;
  top: number;
  width: number;
  height: number;
  rotation: number;
  /** What the frame names, upright whatever the piece's rotation. */
  label?: string;
  editable: boolean;
  /** Which resize handles are drawn. */
  handles?: readonly FrameHandle[];
  /** The plan's zoom: the handles keep their size on screen. */
  zoom: number;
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
 * The selected piece's frame, drawn in the plan's top layer so a rug under a sofa keeps its handles:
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
  handles = FRAME_HANDLES,
  zoom,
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
  const frameRef = useRef<HTMLDivElement | null>(null);
  const press = useRef<{ kind: "resize" | "rotate"; handle?: FrameHandle; x: number; y: number; moved: boolean } | null>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const cancel = () => {
    if (!press.current) return;
    press.current = null;
    cancelRef.current();
  };
  useEscapeCancels(() => press.current !== null, cancel);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, on unmount, through the refs.
  useEffect(() => () => cancel(), []);
  if (!layer) return null;

  const begin = (event: ReactPointerEvent<HTMLElement>, kind: "resize" | "rotate", handle?: FrameHandle) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    press.current = { kind, handle, x: event.clientX, y: event.clientY, moved: false };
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
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return;
    onRotateMove?.(rotationToward(event.clientX - (rect.left + rect.width / 2), event.clientY - (rect.top + rect.height / 2), event.shiftKey));
  };
  const end = () => {
    const p = press.current;
    if (!p) return;
    press.current = null;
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
        className={cx(styles.frame, !editable && styles.locked)}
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
                <button
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  className={styles.knob}
                  title={t("roomMap:frame.rotate")}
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
                </button>
              </>
            ) : null}
            {handles.map((handle) => (
              <span
                key={handle}
                className={cx(styles.handle, styles[handle])}
                style={{ cursor: handleCursor(handle, rotation) }}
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
            top: top + height / 2 + coveredHalfY + 8 * scale,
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
