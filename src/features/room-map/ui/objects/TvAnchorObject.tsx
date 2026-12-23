import { memo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TvAnchorPlacement } from "@/shared/contracts/roomMap";
import { ResizeHandle } from "./ResizeHandle";
import { handleSigns } from "./SelectionFrame";
import { dragTargetOf, type PieceBox, resizeFromHandle, type RoomBox } from "../../model/pieceGeometry";
import { markDragging, stillAClick, useEscapeCancels } from "./dragIntent";
import { SNAP_ENGAGE_PX } from "../../model/snapGeometry";
import type { SnapDragExtra, SnapResult } from "../../state/useSnapGuides";

const MIN_SIZE_PX = 24;

interface TvAnchorObjectProps {
  placement: TvAnchorPlacement;
  pxPerMeter: number;
  selected: boolean;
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
  pxPerMeter,
  selected,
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

  const dragRef = useRef<{
    active: boolean;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
  }>({ active: false, startClientX: 0, startClientY: 0, startX: 0, startY: 0 });

  const resizeRef = useRef<{ active: boolean; start: PieceBox }>({ active: false, start: { x: 0, y: 0, w: 0, h: 0, r: 0 } });

  const minSizeM = MIN_SIZE_PX / pxPerMeter;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (resizeRef.current.active) return;
    if (panMode) return;
    onSelect();
    if (placement.locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startX: localX,
      startY: localY,
    };
    tvRef.current = e.currentTarget;
  };
  const tvRef = useRef<HTMLDivElement | null>(null);

  const dragTarget = (clientX: number, clientY: number, free: boolean) => {
    const ppm = pxPerMeter * zoom;
    const d = dragRef.current;
    return dragTargetOf(
      { x: d.startX + (clientX - d.startClientX) / ppm, y: d.startY + (clientY - d.startClientY) / ppm, w: localW, h: localH, r: 0 },
      room,
      {
        meet: (at) => onSnapDragMove?.("tv", at.x, at.y, at.w, at.h, { free }) ?? null,
        gridStep: snapEnabled ? gridStepPx / pxPerMeter : 0,
        reach: SNAP_ENGAGE_PX / ppm,
        free,
      },
    );
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    if (stillAClick(tvRef.current, dragRef.current.startClientX, dragRef.current.startClientY, e.clientX, e.clientY)) return;
    markDragging(tvRef.current, true);
    const next = dragTarget(e.clientX, e.clientY, e.altKey);
    setLocalX(next.x);
    setLocalY(next.y);
    onGroupDragMove?.(next.x - dragRef.current.startX, next.y - dragRef.current.startY);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    const carried = !!tvRef.current?.hasAttribute("data-dragging");
    markDragging(tvRef.current, false);
    if (!carried) {
      onSnapDragEnd?.();
      setLocalX(placement.x);
      setLocalY(placement.y);
      onGroupDragEnd?.(0, 0);
      return;
    }
    const next = dragTarget(e.clientX, e.clientY, e.altKey);
    onSnapDragEnd?.();
    if (onGroupDragEnd) {
      onGroupDragEnd(next.x - dragRef.current.startX, next.y - dragRef.current.startY);
      return;
    }
    const newX = Math.round(next.x * 100) / 100;
    const newY = Math.round(next.y * 100) / 100;
    if (newX !== placement.x || newY !== placement.y) {
      onChange({ ...placement, x: newX, y: newY });
    }
  };

  // A drag the system took away (a gesture, a dialog) puts the TV back where it was.
  const cancelDrag = () => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    markDragging(tvRef.current, false);
    onSnapDragEnd?.();
    setLocalX(placement.x);
    setLocalY(placement.y);
    onGroupDragEnd?.(0, 0);
  };
  useEscapeCancels(() => dragRef.current.active, cancelDrag);

  // Resize handlers
  const handleResizeDragStart = (_e: React.PointerEvent) => {
    resizeRef.current = { active: true, start: { x: localX, y: localY, w: localW, h: localH, r: 0 } };
  };

  const handleResizeDragMove = (dx: number, dy: number, corner: "nw" | "ne" | "sw" | "se") => {
    const ppm = pxPerMeter * zoom;
    const next = resizeFromHandle(resizeRef.current.start, handleSigns(corner), dx / ppm, dy / ppm, {
      min: minSizeM,
      step: 0,
      keepRatio: false,
    });
    setLocalX(next.x);
    setLocalY(next.y);
    setLocalW(next.w);
    setLocalH(next.h);
  };

  const handleResizeDragCancel = () => {
    resizeRef.current.active = false;
    setLocalX(placement.x);
    setLocalY(placement.y);
    setLocalW(placement.width);
    setLocalH(placement.height);
  };

  const handleResizeDragEnd = () => {
    resizeRef.current.active = false;
    onChange({
      ...placement,
      x: localX,
      y: localY,
      width: localW,
      height: localH,
    });
  };

  return (
    <div
      data-object-id="tv"
      className={`absolute border-2 bg-violet-500/40 ${grouped && !selected ? "outline-dashed outline-[1.5px] outline-offset-2 outline-amber" : ""} ${
        selected
          ? placement.locked ? "border-white/40" : "border-white"
          : "border-violet-500"
      } ${placement.locked ? "cursor-default" : "cursor-grab active:cursor-grabbing"} flex items-center justify-center`}
      style={{
        left: localX * pxPerMeter,
        top: localY * pxPerMeter,
        width: localW * pxPerMeter,
        height: localH * pxPerMeter,
        userSelect: "none",
        touchAction: "none",
        zIndex: 10,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={cancelDrag}
      onLostPointerCapture={cancelDrag}
    >
      <span className="pointer-events-none select-none text-[11px] font-semibold text-violet-300">
        {t("roomMap:objectPanel.tvLabel")}
      </span>

      {selected && !placement.locked && (
        <>
          <ResizeHandle
            corner="nw"
            onDragStart={(e) => handleResizeDragStart(e)}
            onDragMove={(dx, dy) => handleResizeDragMove(dx, dy, "nw")}
            onDragEnd={handleResizeDragEnd}
            onDragCancel={handleResizeDragCancel}
          />
          <ResizeHandle
            corner="ne"
            onDragStart={(e) => handleResizeDragStart(e)}
            onDragMove={(dx, dy) => handleResizeDragMove(dx, dy, "ne")}
            onDragEnd={handleResizeDragEnd}
            onDragCancel={handleResizeDragCancel}
          />
          <ResizeHandle
            corner="sw"
            onDragStart={(e) => handleResizeDragStart(e)}
            onDragMove={(dx, dy) => handleResizeDragMove(dx, dy, "sw")}
            onDragEnd={handleResizeDragEnd}
            onDragCancel={handleResizeDragCancel}
          />
          <ResizeHandle
            corner="se"
            onDragStart={(e) => handleResizeDragStart(e)}
            onDragMove={(dx, dy) => handleResizeDragMove(dx, dy, "se")}
            onDragEnd={handleResizeDragEnd}
            onDragCancel={handleResizeDragCancel}
          />
        </>
      )}
    </div>
  );
});
