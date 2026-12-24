import { memo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ScreenHold } from "@/features/room-view/model/screenHold";
import { resolveScreenAspect, resolveScreenKind, SCREEN_KINDS, type ScreenKind, type TvAnchorPlacement } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { type FrameHandle, handleSigns, SelectionFrame } from "./SelectionFrame";
import { dragTargetOf, type PieceBox, resizeFromHandle, type RoomBox } from "../../model/pieceGeometry";
import { useLanding } from "./useLanding";
import { ScreenGlyph } from "./ScreenGlyph";
import screenStyles from "./ScreenGlyph.module.css";
import { type DragTravel, usePointerDrag } from "./usePointerDrag";
import { screenKindName } from "../../model/screenName";
import { SNAP_ENGAGE_PX } from "../../model/snapGeometry";
import type { SnapDragExtra, SnapResult } from "../../state/useSnapGuides";

const MIN_SIZE_PX = 24;

interface TvAnchorObjectProps {
  placement: TvAnchorPlacement;
  /** What it reads as with no pick of its own: a monitor over a desk. */
  autoKind?: ScreenKind;
  /** What holds it, as the 3D room builds it. */
  hold?: ScreenHold | null;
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
  hold,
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
  const kind = resolveScreenKind(placement.screenKind) ?? autoKind;
  const landing = useLanding(added);
  // Held only during a gesture, as `FurnitureObject` does: let go, the TV is drawn as stored.
  const [held, setHeld] = useState<PieceBox | null>(null);
  const local = held ?? { x: placement.x, y: placement.y, w: placement.width, h: placement.height, r: 0 };
  const resizeStart = useRef(local);

  const minSizeM = MIN_SIZE_PX / pxPerMeter;

  /** Where the carried TV is, from where it stood at the press. */
  const dragTarget = (from: { x: number; y: number }, { dx, dy, altKey }: DragTravel) => {
    const ppm = pxPerMeter * zoom;
    return dragTargetOf({ x: from.x + dx / ppm, y: from.y + dy / ppm, w: local.w, h: local.h, r: 0 }, room, {
      meet: (at) => onSnapDragMove?.("tv", at.x, at.y, at.w, at.h, { free: altKey }) ?? null,
      gridStep: snapEnabled ? gridStepPx / pxPerMeter : 0,
      reach: SNAP_ENGAGE_PX / ppm,
      free: altKey,
    });
  };

  const drag = usePointerDrag<{ x: number; y: number }>({
    move: (travel, from) => {
      const next = dragTarget(from, travel);
      setHeld({ ...local, x: next.x, y: next.y });
      onGroupDragMove?.(next.x - from.x, next.y - from.y);
    },
    drop: (travel, from) => {
      const next = dragTarget(from, travel);
      setHeld(null);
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
      setHeld(null);
      onGroupDragEnd?.(0, 0);
    },
  });

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panMode) return;
    onSelect();
    if (placement.locked) return;
    drag.start(e, { x: local.x, y: local.y });
  };

  const handleResizeStart = () => {
    resizeStart.current = local;
  };

  const handleResizeMove = (handle: FrameHandle, dx: number, dy: number) => {
    const ppm = pxPerMeter * zoom;
    setHeld(
      resizeFromHandle(resizeStart.current, handleSigns(handle), dx / ppm, dy / ppm, {
        min: minSizeM,
        step: 0,
        keepRatio: false,
      }),
    );
  };

  const handleResizeEnd = () => {
    setHeld(null);
    onChange({ ...placement, x: local.x, y: local.y, width: local.w, height: local.h });
  };

  const px = { left: local.x * pxPerMeter, top: local.y * pxPerMeter, width: local.w * pxPerMeter, height: local.h * pxPerMeter };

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
            <ScreenGlyph width={local.w} depth={local.h} kind={kind} aspect={resolveScreenAspect(placement.screenAspect)} hold={hold} middle={local.y + local.h / 2} />
          </div>
        </div>
        {selected ? null : (
          <span className={screenStyles.name}>
            {screenKindName(kind, t)}
          </span>
        )}
      </div>
      {selected ? (
        <SelectionFrame
          {...px}
          rotation={0}
          label={screenKindName(kind, t)}
          editable={!placement.locked}
          zoom={zoom}
          onResizeStart={handleResizeStart}
          onResizeMove={handleResizeMove}
          onResizeEnd={handleResizeEnd}
          onCancel={() => setHeld(null)}
        />
      ) : null}
    </>
  );
});
