import { memo, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { MAX_STRIP_CORNERS, type RoomCorner, resolveStripCorners, stripCentre, stripPath, translateStrip, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";
import { clamp } from "@/shared/lib/math";
import { usbStripObjectId } from "../../model/objectId";
import type { PlanBacklight } from "../../model/planBacklight";
import { keepStripInside, type RoomBox } from "../../model/pieceGeometry";
import { addStripCorner, removeStripCorner } from "../../model/stripCorners";
import { pointsAt, withPointAt } from "../../model/stripPath";
import type { WallOpening } from "../../model/roomStructures";
import { type PoleOutline, polePoints } from "../../model/stripWrap";
import { BacklightBand } from "./BacklightBand";
import { useLanding } from "./useLanding";
import { usePointerDrag } from "./usePointerDrag";
import type { UsbStripConnectionStatus } from "../../state/useUsbStripStatus";
import styles from "./UsbStripObject.module.css";

interface UsbStripObjectProps {
  placement: UsbStripPlacement;
  pxPerMeter: number;
  selected: boolean;
  /** Just added by a press: its drawing comes in with a small scale. */
  added?: boolean;
  zoom?: number;
  panMode?: boolean;
  /**
   * Live connection status the canvas badge consumes.
   * `connected` ⇒ green ONLINE chip beside the start handle,
   * `disconnected` ⇒ red OFFLINE chip,
   * `unknown` (default) ⇒ no chip rendered, so legacy maps stay clean
   *  before the parent has read the local-output registry.
   */
  connectionStatus?: UsbStripConnectionStatus;
  /** How it is, where it is not there to be lit; "Offline" without one. */
  awayWord?: TranslationKey | null;
  /** The room's box: a drag keeps both ends inside it. */
  room?: RoomBox;
  /** The room's doors and windows, whose gaps are drawn over the walls and so over a strip along one. */
  openings?: readonly WallOpening[];
  /** Whether a double-click may bend it: the TV's backlight is drawn at the screen and stays straight. */
  bendable?: boolean;
  /** The screen it is behind, once its layout is known: drawn there as its tape, and along its own run
   *  only while it is dragged off. */
  behind?: PlanBacklight | null;
  /** What it is wound round, drawn in place of a run. */
  pole?: PoleOutline;
  /** The running mode's colours along that tape. */
  stops?: readonly number[];
  /** Its start's height over the floor, by which points on one spot of the plan are told apart. */
  startHeight?: number;
  /** The point whose height the card sets: 0 its start, the last its end. */
  point?: number | null;
  onSelect: (id: string) => void;
  onChange: (updated: UsbStripPlacement) => void;
  /** `of` is the strip's last point once the pick is made: one just added counts. */
  onPickPoint?: (id: string, point: number, of: number) => void;
}

/** The whole strip, or one of its points: 0 its start, the last its end, the corners between. */
type HandleType = "line" | number;

/** Once picked, its line is over the grips of the wall it lies along: a double-click for a corner cut a
 *  notch into the room. Unpicked, the wall's edge is the wall's. */
const LINE_LAYER = { idle: 1, picked: 4 } as const;

/** Snap threshold in metres — if difference is within this, snap to axis */
const AXIS_SNAP_M = 0.15;
/** A point brought this near the one beside it lands on its spot: the run between them goes straight up. */
const SPOT_SNAP_M = 0.06;

/** Over the gaps `StructurePlan` cuts out of the walls. */
const OVER_OPENINGS = 14;

/** The tape stands clear of the pole it is drawn round. */
const TAPE_OFF_M = 0.02;

const NO_STOPS: readonly number[] = [];
const NO_OPENINGS: readonly WallOpening[] = [];

const sameCorners = (a: readonly RoomCorner[], b: readonly RoomCorner[]) =>
  a.length === b.length && a.every((c, i) => c.x === b[i]!.x && c.y === b[i]!.y);

export const UsbStripObject = memo(function UsbStripObject({
  placement,
  pxPerMeter,
  selected,
  added = false,
  zoom = 1,
  panMode = false,
  connectionStatus = "unknown",
  awayWord = null,
  room,
  openings = NO_OPENINGS,
  bendable = true,
  behind = null,
  pole,
  stops = NO_STOPS,
  startHeight = 0,
  point = null,
  onSelect,
  onChange,
  onPickPoint,
}: UsbStripObjectProps) {
  const { t } = useTranslation();
  const landing = useLanding(added);
  const clipId = useId();

  // Held only during a drag, as `FurnitureObject` does: the screen's own strip is put back behind it.
  const [held, setHeld] = useState<UsbStripPlacement | null>(null);
  const local = held ?? placement;
  const [axisSnap, setAxisSnap] = useState<{ axis: "h" | "v"; point: number } | null>(null);

  const corners = resolveStripCorners(local);
  const points: RoomCorner[] = [{ x: local.startX, y: local.startY }, ...corners, { x: local.endX, y: local.endY }];
  const last = points.length - 1;

  /** A dragged point snaps onto, level with, or plumb under, the point either side of it. */
  const snapPoint = (p: RoomCorner, neighbours: readonly RoomCorner[]): { p: RoomCorner; snap: "h" | "v" | null } => {
    const over = neighbours.find((n) => Math.hypot(p.x - n.x, p.y - n.y) < SPOT_SNAP_M);
    if (over) return { p: { x: over.x, y: over.y }, snap: null };
    for (const n of neighbours) if (Math.abs(p.y - n.y) < AXIS_SNAP_M) return { p: { x: p.x, y: n.y }, snap: "h" };
    for (const n of neighbours) if (Math.abs(p.x - n.x) < AXIS_SNAP_M) return { p: { x: n.x, y: p.y }, snap: "v" };
    return { p, snap: null };
  };

  const clampPoint = (x: number, y: number) =>
    room ? { x: clamp(x, 0, room.width), y: clamp(y, 0, room.depth) } : { x, y };

  const drag = usePointerDrag<{ handle: HandleType; from: UsbStripPlacement; next?: number }>({
    move: (travel, { handle, from }) => {
      const effectivePpm = pxPerMeter * zoom;
      const dx = travel.dx / effectivePpm;
      const dy = travel.dy / effectivePpm;

      if (handle === "line") {
        const moved = translateStrip(from, dx, dy);
        setHeld(room ? keepStripInside(moved, room) : moved);
        setAxisSnap(null);
        return;
      }
      const was = [{ x: from.startX, y: from.startY }, ...resolveStripCorners(from), { x: from.endX, y: from.endY }];
      const origin = was[handle]!;
      const neighbours = [was[handle - 1], was[handle + 1]].filter((n): n is RoomCorner => n !== undefined);
      const snapped = snapPoint(clampPoint(origin.x + dx, origin.y + dy), neighbours);
      setHeld(withPointAt(from, handle, snapped.p));
      setAxisSnap(snapped.snap ? { axis: snapped.snap, point: handle } : null);
    },
    drop: () => {
      setAxisSnap(null);
      setHeld(null);
      const movedCorners = !sameCorners(corners, resolveStripCorners(placement));
      if (
        movedCorners ||
        local.startX !== placement.startX ||
        local.startY !== placement.startY ||
        local.endX !== placement.endX ||
        local.endY !== placement.endY
      ) {
        onChange({
          ...placement,
          startX: local.startX,
          startY: local.startY,
          endX: local.endX,
          endY: local.endY,
          ...(movedCorners ? { corners } : {}),
        });
      }
    },
    cancel: ({ next }, carried) => {
      setAxisSnap(null);
      setHeld(null);
      if (next !== undefined && !carried) onPickPoint?.(placement.stripId, next, last);
    },
  });

  const handlePointerDown = (
    e: React.PointerEvent<HTMLDivElement | SVGLineElement | SVGPathElement | SVGPolygonElement>,
    handle: HandleType,
    from: UsbStripPlacement = local,
  ) => {
    if (panMode) return;
    if (e.button === 0) e.stopPropagation();
    onSelect(placement.stripId);
    if (placement.locked) return;
    drag.start(e, { handle, from });
  };

  /** Of several points on one spot a press takes the one picked, else the highest; let go where it was
   *  pressed, the picked one gives way to the next. The first press on a strip picks the strip alone. */
  const handlePointPointerDown = (e: React.PointerEvent<HTMLDivElement>, handle: number) => {
    const here = pointsAt(placement, handle);
    const held = point !== null && here.includes(point);
    const taken = held ? point : (here[0] ?? handle);
    if (panMode) return;
    if (e.button === 0) e.stopPropagation();
    onSelect(placement.stripId);
    // ⇧ picks a group, and a locked strip has no height to give.
    if (placement.locked) return;
    if (selected && e.button === 0 && !e.shiftKey) onPickPoint?.(placement.stripId, taken, last);
    const next = held && here.length > 1 ? here[(here.indexOf(taken) + 1) % here.length] : undefined;
    drag.start(e, { handle: taken, from: local, ...(next !== undefined && { next }) });
  };

  /** A double-click on the line bends it there; one on a corner straightens it out again. */
  const handleLineDoubleClick = (e: React.MouseEvent<SVGLineElement>, leg: number) => {
    e.stopPropagation();
    if (placement.locked || panMode) return;
    const box = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
    const effectivePpm = pxPerMeter * zoom;
    const at = box ? { x: (e.clientX - box.left) / effectivePpm, y: (e.clientY - box.top) / effectivePpm } : undefined;
    const bent = addStripCorner(placement, leg, at);
    if (!bent) return;
    onChange(bent);
    onPickPoint?.(placement.stripId, leg + 1, last + 1);
  };
  const handleCornerDoubleClick = (e: React.MouseEvent, corner: number) => {
    e.stopPropagation();
    // Over another point the second press is a pick of that one, however quick.
    if (placement.locked || panMode || pointsAt(placement, corner + 1).length > 1) return;
    onChange(removeStripCorner(placement, corner));
  };

  const px = points.map((p) => ({ x: p.x * pxPerMeter, y: p.y * pxPerMeter }));
  const sx = px[0]!.x;
  const sy = px[0]!.y;
  const ex = px[last]!.x;
  const ey = px[last]!.y;
  const run = {
    points: px.map((p) => `${p.x},${p.y}`).join(" "),
    fill: "none",
    strokeLinejoin: "round",
    stroke: selected ? (placement.locked ? "rgba(255,255,255,0.4)" : "#ffffff") : "#06b6d4",
    strokeWidth: selected ? 2.5 : 2,
    strokeDasharray: "4 4",
    style: { pointerEvents: "none" },
  } as const;

  // The arrow points the way the last leg runs, one straight up aside.
  const from = [...px].reverse().find((p) => p.x !== ex || p.y !== ey) ?? px[last - 1]!;
  const angle = Math.atan2(ey - from.y, ex - from.x) * (180 / Math.PI);

  // Where the run goes up on the spot the plan shows one point: its height is written beside it.
  const heights = stripPath(local).map((p) => startHeight + p.z);
  const stacks = points.flatMap((_, i) => {
    const here = pointsAt(local, i);
    if (Math.min(...here) !== i || heights[here[0]!]! - heights[here[here.length - 1]!]! < 0.005) return [];
    return [{ at: px[i]!, height: heights[point !== null && here.includes(point) ? point : here[0]!]! }];
  });

  const canBend = bendable && !placement.locked && corners.length < MAX_STRIP_CORNERS;

  // Carried from where it is drawn, which is not where it is stored while nobody has moved it there. It
  // stays while it is carried off, faint: the press holds on to it.
  const seated = () => {
    const centre = stripCentre(placement);
    return behind ? translateStrip(placement, behind.x - centre.x, behind.y - centre.y) : placement;
  };
  const band = behind && (
    <BacklightBand
      key="band"
      objectId={usbStripObjectId(placement.stripId)}
      band={behind}
      stops={stops}
      pxPerMeter={pxPerMeter}
      zoom={zoom}
      selected={selected}
      locked={placement.locked === true}
      left={held !== null}
      onPointerDown={(e) => handlePointerDown(e, "line", seated())}
      {...drag.bind}
      onClick={(e) => {
        e.stopPropagation();
        if (e.detail === 0) onSelect(placement.stripId);
      }}
    />
  );
  if (band && !held) return <>{band}</>;

  if (pole) {
    const at = { ...pole, x: pole.x + local.startX - placement.startX, y: pole.y + local.startY - placement.startY };
    return (
      <svg
        data-object-id={usbStripObjectId(placement.stripId)}
        className="absolute inset-0 w-full h-full"
        style={{ zIndex: selected ? LINE_LAYER.picked : LINE_LAYER.idle, pointerEvents: "none", overflow: "visible" }}
      >
        <polygon points={polePoints(at, pxPerMeter)} fill="var(--lm-ink-faint)" />
        <polygon {...run} points={polePoints(at, pxPerMeter, TAPE_OFF_M)} data-strip-pole="" />
        <polygon
          points={polePoints(at, pxPerMeter, TAPE_OFF_M)}
          fill="transparent"
          stroke="transparent"
          strokeWidth="14"
          style={{ cursor: selected ? "grab" : "pointer", pointerEvents: "all" }}
          onPointerDown={(e) => handlePointerDown(e, "line")}
          {...drag.bind}
          onClick={(e) => {
            e.stopPropagation();
            if (e.detail === 0) onSelect(placement.stripId);
          }}
        />
      </svg>
    );
  }

  return (
    <>
      {band}
      {/* SVG line + arrow + invisible wide hit area for line drag */}
      <svg
        data-object-id={usbStripObjectId(placement.stripId)}
        className="absolute inset-0 w-full h-full"
        style={{ zIndex: selected ? LINE_LAYER.picked : LINE_LAYER.idle, pointerEvents: "none", overflow: "visible" }}
      >
        {/* Invisible wide stroke per leg for easier line grab (pointer-events: stroke) */}
        {px.slice(1).map((b, leg) => (
          <line
            key={leg}
            x1={px[leg]!.x}
            y1={px[leg]!.y}
            x2={b.x}
            y2={b.y}
            stroke="transparent"
            strokeWidth="14"
            style={{ cursor: selected ? "grab" : "pointer", pointerEvents: "visibleStroke" }}
            onPointerDown={(e) => handlePointerDown(e, "line")}
            {...drag.bind}
            onClick={(e) => {
              e.stopPropagation();
              // A pointer's press already picked it; picking again would undo a ⇧-pick.
              if (e.detail === 0) onSelect(placement.stripId);
            }}
            onDoubleClick={canBend ? (e) => handleLineDoubleClick(e, leg) : undefined}
          />
        ))}
        {/* Visible dashed line */}
        <g {...landing}>
          <polyline {...run} />
          <polygon
            points="0,-6 5,0 -5,0"
            fill="#06b6d4"
            transform={`translate(${ex}, ${ey}) rotate(${angle + 90})`}
            style={{ pointerEvents: "none" }}
          />
        </g>
        {/* Axis snap guide line — shown while dragging endpoint near horizontal/vertical */}
        {axisSnap?.axis === "h" && (
          <>
            <line
              x1={0} y1={px[axisSnap.point]!.y} x2="100%" y2={px[axisSnap.point]!.y}
              stroke="#22d3ee" strokeWidth="1" strokeDasharray="3 3" opacity={0.6}
              style={{ pointerEvents: "none" }}
            />
            <text
              x={px[axisSnap.point]!.x + 8} y={px[axisSnap.point]!.y - 6}
              fill="#22d3ee" fontSize="9" fontWeight="bold" opacity={0.9}
              style={{ pointerEvents: "none" }}
            >
              H
            </text>
          </>
        )}
        {axisSnap?.axis === "v" && (
          <>
            <line
              x1={px[axisSnap.point]!.x} y1={0} x2={px[axisSnap.point]!.x} y2="100%"
              stroke="#22d3ee" strokeWidth="1" strokeDasharray="3 3" opacity={0.6}
              style={{ pointerEvents: "none" }}
            />
            <text
              x={px[axisSnap.point]!.x + 6} y={px[axisSnap.point]!.y - 12}
              fill="#22d3ee" fontSize="9" fontWeight="bold" opacity={0.9}
              style={{ pointerEvents: "none" }}
            >
              V
            </text>
          </>
        )}
      </svg>

      {openings.length > 0 && (
        <svg data-over-openings="" className="absolute inset-0 w-full h-full" style={{ zIndex: OVER_OPENINGS, pointerEvents: "none", overflow: "visible" }} aria-hidden="true">
          <clipPath id={clipId}>
            {openings.map((o) => (
              <rect key={`${o.x},${o.y}`} x={o.x * pxPerMeter} y={o.y * pxPerMeter} width={o.width * pxPerMeter} height={o.height * pxPerMeter} />
            ))}
          </clipPath>
          <polyline {...run} clipPath={`url(#${clipId})`} />
        </svg>
      )}

      {/* One pill over the start handle, its size kept on screen: two stacked labels grew with the
          zoom until they covered the TV. */}
      {connectionStatus !== "unknown" || placement.portName ? (
        <div
          className={`lm-room-usb-status-badge lm-room-usb-status-badge--${connectionStatus}`}
          style={{ left: sx, top: sy, "--lm-usb-badge-scale": 1 / zoom } as React.CSSProperties}
          aria-hidden
          title={placement.portName}
        >
          {connectionStatus !== "unknown" ? (
            <>
              <span className="lm-room-usb-status-badge-dot" aria-hidden />
              <span>
                {connectionStatus === "connected"
                  ? t("roomMap:usbStrip.online")
                  : connectionStatus === "unlinked"
                    ? t("roomMap:usbStrip.noPort")
                    : t(awayWord ?? "roomMap:usbStrip.offline")}
              </span>
            </>
          ) : null}
          {placement.portName ? <span className="lm-room-usb-port-label">{placement.portName.replace(/^\/dev\//, "")}</span> : null}
        </div>
      ) : null}

      {stacks.map(({ at, height }) => (
        <span key={`${at.x},${at.y}`} className={styles.height} style={{ left: at.x, top: at.y, "--scale": 1 / zoom } as React.CSSProperties} data-strip-height="" aria-hidden="true">
          {`↕ ${formatNumber(height, 2)} m`}
        </span>
      ))}

      {/* Start handle */}
      <div
        className={`absolute rounded-full cursor-grab active:cursor-grabbing ${
          selected
            ? `${point === 0 ? styles.picked : "bg-white"} ring-2 ring-white/50`
            : "bg-cyan-500 ring-2 ring-zinc-950"
        }`}
        data-strip-point={0}
        style={{
          width: 12,
          height: 12,
          left: sx - 6,
          top: sy - 6,
          zIndex: point === 0 ? 21 : 20,
          touchAction: "none",
        }}
        onPointerDown={(e) => handlePointPointerDown(e, 0)}
        {...drag.bind}
      />

      {/* End handle */}
      <div
        className={`absolute rounded-full cursor-grab active:cursor-grabbing ${
          selected
            ? `${point === last ? styles.picked : "bg-white"} ring-2 ring-white/50`
            : "bg-cyan-500 ring-2 ring-zinc-950"
        }`}
        data-strip-point={last}
        style={{
          width: 12,
          height: 12,
          left: ex - 6,
          top: ey - 6,
          zIndex: point === last ? 21 : 20,
          touchAction: "none",
        }}
        onPointerDown={(e) => handlePointPointerDown(e, last)}
        {...drag.bind}
      />

      {/* Corner handles, where the strip turns; shown once it is picked */}
      {selected &&
        px.slice(1, last).map((p, i) => (
          <div
            key={i}
            data-strip-corner={i}
            data-strip-point={i + 1}
            className={`absolute rounded-sm cursor-grab active:cursor-grabbing ring-2 ring-zinc-950 ${point === i + 1 ? styles.picked : "bg-white"}`}
            style={{ width: 10, height: 10, left: p.x - 5, top: p.y - 5, zIndex: point === i + 1 ? 21 : 20, touchAction: "none" }}
            onPointerDown={(e) => handlePointPointerDown(e, i + 1)}
            {...drag.bind}
            onDoubleClick={(e) => handleCornerDoubleClick(e, i)}
          />
        ))}

    </>
  );
});
