import { memo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TvAnchorPlacement } from "@/shared/contracts/roomMap";
import { ResizeHandle } from "./ResizeHandle";
import { handleSigns } from "./SelectionFrame";
import { dragTargetOf, type PieceBox, resizeFromHandle, type RoomBox } from "../../model/pieceGeometry";
import { type DragTravel, usePointerDrag } from "./usePointerDrag";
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

  const resizeRef = useRef<{ active: boolean; start: PieceBox }>({ active: false, start: { x: 0, y: 0, w: 0, h: 0, r: 0 } });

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
    if (resizeRef.current.active) return;
    if (panMode) return;
    onSelect();
    if (placement.locked) return;
    drag.start(e, { x: localX, y: localY });
  };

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
      {...drag.bind}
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
