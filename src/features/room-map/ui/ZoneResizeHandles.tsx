import type { HueZone } from "@/shared/contracts/roomMap";

import { type CubeFootprint, rectToZone, resizeZoneRect, ZONE_HANDLES, type ZoneHandle, type ZoneRect, zoneRect } from "../model/zoneRect";
import { usePointerDrag } from "./objects/usePointerDrag";
import styles from "./ZoneResizeHandles.module.css";

interface GripPress {
  handle: ZoneHandle;
  start: ZoneRect;
  /** The rect as last painted, which is what a release writes. */
  next: ZoneRect;
  paint: (rect: ZoneRect) => void;
  restore: () => void;
}

/** Pointer only: the dock's size field is the keyboard's way. */
export function ZoneResizeHandles({
  zone,
  widthM,
  depthM,
  heightM,
  pxPerMeter,
  zoom,
  panMode,
  onResize,
}: {
  zone: HueZone;
  widthM: number;
  depthM: number;
  heightM: number;
  pxPerMeter: number;
  zoom: number;
  panMode: boolean;
  onResize: (zoneId: string, footprint: CubeFootprint) => void;
}) {
  // An undo or a refusal can take the zone away mid-drag: the hook cancels as the grips unmount.
  const drag = usePointerDrag<GripPress>(
    {
      move: ({ dx, dy }, press) => {
        const scale = pxPerMeter * zoom;
        press.next = resizeZoneRect(press.start, press.handle, dx / scale, dy / scale, widthM, depthM, heightM);
        press.paint(press.next);
      },
      drop: (_travel, press) => {
        // First, or a resize the map refuses stays drawn: React rewrites only a style that changed.
        press.restore();
        onResize(zone.id, rectToZone(press.next, widthM, depthM, heightM));
      },
      cancel: (press, carried) => {
        if (carried) press.restore();
      },
    },
    { lift: false },
  );

  const begin = (handle: ZoneHandle, e: React.PointerEvent<HTMLSpanElement>) => {
    if (panMode || e.button !== 0) return;
    e.stopPropagation();
    const box = e.currentTarget.parentElement;
    const root = box?.parentElement;
    if (!box || !root) return;
    const start = zoneRect(zone, widthM, depthM);
    const startW = Math.max(start.x1 - start.x0, 1e-6);
    const startD = Math.max(start.y1 - start.y0, 1e-6);
    const ppm = pxPerMeter;
    const marker = root.querySelector<HTMLElement>(`[data-zone-center-id="${zone.id}"]`);
    const chip = root.querySelector<HTMLElement>(`[data-zone-chip-id="${zone.id}"]`);
    const lights = Array.from(root.querySelectorAll<HTMLElement>(`[data-zone-channel-id="${zone.id}"]`)).map((el) => ({
      el,
      u: (parseFloat(el.style.left || "0") / ppm - start.x0) / startW,
      v: (parseFloat(el.style.top || "0") / ppm - start.y0) / startD,
    }));
    const saved = [box, marker, chip, ...lights.map((l) => l.el)].map((el) => el && { el, left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height });

    const paint = (next: ZoneRect) => {
      box.style.left = `${next.x0 * ppm}px`;
      box.style.top = `${next.y0 * ppm}px`;
      box.style.width = `${(next.x1 - next.x0) * ppm}px`;
      box.style.height = `${(next.y1 - next.y0) * ppm}px`;
      if (marker) {
        marker.style.left = `${((next.x0 + next.x1) / 2) * ppm}px`;
        marker.style.top = `${((next.y0 + next.y1) / 2) * ppm}px`;
      }
      if (chip) {
        chip.style.left = `${Math.max(8 / zoom, next.x0 * ppm + 6 / zoom)}px`;
        chip.style.top = `${Math.max(8 / zoom, next.y0 * ppm - 22 / zoom)}px`;
      }
      for (const { el, u, v } of lights) {
        el.style.left = `${(next.x0 + u * (next.x1 - next.x0)) * ppm}px`;
        el.style.top = `${(next.y0 + v * (next.y1 - next.y0)) * ppm}px`;
      }
    };
    const restore = () => {
      for (const s of saved) {
        if (!s) continue;
        Object.assign(s.el.style, { left: s.left, top: s.top, width: s.width, height: s.height });
      }
    };
    drag.start(e, { handle, start, next: start, paint, restore });
  };

  // Below three targets a side, its middle grip would cover the corners and the centre marker.
  const roomy = (side: number) => side * pxPerMeter * zoom >= 72;
  const wide = roomy(Math.abs(zone.scaleX) * widthM);
  const deep = roomy(Math.abs(zone.scaleY) * depthM);
  const shown = ZONE_HANDLES.filter((h) => h.length === 2 || ((h === "n" || h === "s") ? wide : deep));

  return (
    <>
      {shown.map((handle) => (
        <span
          key={handle}
          data-zone-handle={handle}
          className={`${styles.grip} ${styles[handle]}`}
          aria-hidden="true"
          style={{ "--grip-scale": 1 / zoom } as React.CSSProperties}
          onPointerDown={(e) => begin(handle, e)}
          {...drag.bind}
          onClick={(e) => e.stopPropagation()}
        />
      ))}
    </>
  );
}
