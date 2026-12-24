import { memo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveScreenAspect, resolveScreenKind, SCREEN_KINDS, type ScreenKind, type TvAnchorPlacement } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { type FrameHandle, handleSigns, SelectionFrame } from "./SelectionFrame";
import { dragTargetOf, type PieceBox, resizeFromHandle, type RoomBox } from "../../model/pieceGeometry";
import { useLanding } from "./useLanding";
import { ScreenGlyph } from "./ScreenGlyph";
import screenStyles from "./ScreenGlyph.module.css";
import { type DragTravel, usePointerDrag } from "./usePointerDrag";
import { SNAP_ENGAGE_PX } from "../../model/snapGeometry";
import type { SnapDragExtra, SnapResult } from "../../state/useSnapGuides";

const MIN_SIZE_PX = 24;

interface TvAnchorObjectProps {
  placement: TvAnchorPlacement;
  /** What it reads as with no pick of its own: a monitor over a desk. */
  autoKind?: ScreenKind;
  pxPerMeter: number;
  selected: boolean;
  /** Just added by a press: its drawing comes in with a small scale. */
  added?: boolean;
  gridStepPx: number;
  snapEnabled: boolean;
  zoom?: number;
  panMode?: boolean;
  /** The room's box: a drag stops at its walls. */
  room?: RoomBox;
  onSelect: () => void;
  onChange: (updated: TvAnchorPlacement) => void;
  onSnapDragMove?: (id: string, x: number, y: number, w: number, h: number, extra?: SnapDragExtra) => SnapResult;
  onSnapDragEnd?: () => void;
  /** In a selection with others: dragging the TV moves them all, and they follow it meanwhile. */
  grouped?: boolean;
  onGroupDragMove?: (dx: number, dy: number) => void;
  onGroupDragEnd?: (dx: number, dy: number) => void;
}

export const TvAnchorObject = memo(function TvAnchorObject({
  placement,
  autoKind = SCREEN_KINDS.TV,
  pxPerMeter,
  selected,
  added = false,
  gridStepPx,
  snapEnabled,
  onSelect,
  onChange,
  onSnapDragMove,
  onSnapDragEnd,
  zoom = 1,
  panMode = false,
  room,
  grouped = false,
  onGroupDragMove,
  onGroupDragEnd,
}: TvAnchorObjectProps) {
  const { t } = useTranslation();
  const landing = useLanding(added);
  const [localX, setLocalX] = useState(placement.x);
  const [localY, setLocalY] = useState(placement.y);
  const [localW, setLocalW] = useState(placement.width);
  const [localH, setLocalH] = useState(placement.height);

  // Sync local state when placement prop changes from outside
  const prevPlacement = useRef(placement);
  if (prevPlacement.current !== placement) {
    prevPlacement.current = placement;
    setLocalX(placement.x);
    setLocalY(placement.y);
    setLocalW(placement.width);
    setLocalH(placement.height);
  }

  const resizeStart = useRef<PieceBox>({ x: 0, y: 0, w: 0, h: 0, r: 0 });

  const minSizeM = MIN_SIZE_PX / pxPerMeter;

  /** Where the carried TV is, from where it stood at the press. */
  const dragTarget = (from: { x: number; y: number }, { dx, dy, altKey }: DragTravel) => {
    const ppm = pxPerMeter * zoom;
    return dragTargetOf({ x: from.x + dx / ppm, y: from.y + dy / ppm, w: localW, h: localH, r: 0 }, room, {
      meet: (at) => onSnapDragMove?.("tv", at.x, at.y, at.w, at.h, { free: altKey }) ?? null,
      gridStep: snapEnabled ? gridStepPx / pxPerMeter : 0,
      reach: SNAP_ENGAGE_PX / ppm,
      free: altKey,
    });
  };

  const drag = usePointerDrag<{ x: number; y: number }>({
    move: (travel, from) => {
      const next = dragTarget(from, travel);
      setLocalX(next.x);
      setLocalY(next.y);
      onGroupDragMove?.(next.x - from.x, next.y - from.y);
    },
    drop: (travel, from) => {
      const next = dragTarget(from, travel);
      onSnapDragEnd?.();
      if (onGroupDragEnd) {
        onGroupDragEnd(next.x - from.x, next.y - from.y);
        return;
      }
      const x = Math.round(next.x * 100) / 100;
      const y = Math.round(next.y * 100) / 100;
      if (x !== placement.x || y !== placement.y) onChange({ ...placement, x, y });
    },
    cancel: () => {
      onSnapDragEnd?.();
      setLocalX(placement.x);
      setLocalY(placement.y);
      onGroupDragEnd?.(0, 0);
    },
  });

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panMode) return;
    onSelect();
    if (placement.locked) return;
    drag.start(e, { x: localX, y: localY });
  };

  const handleResizeStart = () => {
    resizeStart.current = { x: localX, y: localY, w: localW, h: localH, r: 0 };
  };

  const handleResizeMove = (handle: FrameHandle, dx: number, dy: number) => {
    const ppm = pxPerMeter * zoom;
    const next = resizeFromHandle(resizeStart.current, handleSigns(handle), dx / ppm, dy / ppm, {
      min: minSizeM,
      step: 0,
      keepRatio: false,
    });
    setLocalX(next.x);
    setLocalY(next.y);
    setLocalW(next.w);
    setLocalH(next.h);
  };

  const handleResizeCancel = () => {
    setLocalX(placement.x);
    setLocalY(placement.y);
    setLocalW(placement.width);
    setLocalH(placement.height);
  };

  const handleResizeEnd = () => {
    onChange({
      ...placement,
      x: localX,
      y: localY,
      width: localW,
      height: localH,
    });
  };

  const px = { left: localX * pxPerMeter, top: localY * pxPerMeter, width: localW * pxPerMeter, height: localH * pxPerMeter };

  return (
    <>
      <div
        data-object-id="tv"
        className={`absolute ${grouped && !selected ? "outline-dashed outline-[1.5px] outline-offset-2 outline-amber" : ""} ${placement.locked ? "cursor-default" : "cursor-grab active:cursor-grabbing"} flex items-center justify-center`}
        style={{
          ...px,
          userSelect: "none",
          touchAction: "none",
          zIndex: 10,
        }}
        onPointerDown={handlePointerDown}
        {...drag.bind}
      >
        <div
          {...landing}
          className={cx(
            "pointer-events-none absolute inset-0 border-2",
            selected ? (placement.locked ? "border-white/40" : "border-white") : "border-transparent",
            landing.className,
          )}
        >
          {/* Past the border's own box: the drawing is the whole footprint, to the scale of the room. */}
          <div className="absolute -inset-0.5">
            <ScreenGlyph width={localW} depth={localH} kind={resolveScreenKind(placement.screenKind) ?? autoKind} aspect={resolveScreenAspect(placement.screenAspect)} />
          </div>
        </div>
        {selected ? null : (
          <span className={screenStyles.name}>
            {t("roomMap:objectPanel.tvLabel")}
          </span>
        )}
      </div>
      {selected ? (
        <SelectionFrame
          {...px}
          rotation={0}
          label={t("roomMap:objectPanel.tvLabel")}
          editable={!placement.locked}
          zoom={zoom}
          onResizeStart={handleResizeStart}
          onResizeMove={handleResizeMove}
          onResizeEnd={handleResizeEnd}
          onCancel={handleResizeCancel}
        />
      ) : null}
    </>
  );
});
