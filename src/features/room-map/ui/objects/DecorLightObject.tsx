import { memo, useState } from "react";

import type { LightStructure } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";

import { decorLightObjectId } from "../../model/objectId";
import styles from "./DecorLightObject.module.css";
import { type DragTravel, usePointerDrag } from "./usePointerDrag";

const MARK_M = 0.14;
// On screen, whatever the zoom: the plan scales this element with it.
const HIT_PAD_PX = 6;
const HIT_MIN_PX = 32;

export const DecorLightObject = memo(function DecorLightObject({
  light,
  name,
  pxPerMeter,
  zoom,
  roomWidth,
  roomDepth,
  selected,
  panMode,
  onSelect,
  onMove,
}: {
  light: LightStructure;
  name: string;
  pxPerMeter: number;
  zoom: number;
  roomWidth: number;
  roomDepth: number;
  selected: boolean;
  panMode: boolean;
  onSelect: (objectId: string, additive: boolean) => void;
  onMove: (objectId: string, x: number, y: number) => void;
}) {
  const id = decorLightObjectId(light.id);
  const [carried, setCarried] = useState<{ x: number; y: number } | null>(null);
  const target = ({ dx, dy }: DragTravel) => {
    const ppm = pxPerMeter * zoom;
    return {
      x: Math.min(Math.max(light.x + dx / ppm, 0), roomWidth),
      y: Math.min(Math.max(light.y + dy / ppm, 0), roomDepth),
    };
  };
  const drag = usePointerDrag({
    move: (travel) => setCarried(target(travel)),
    drop: (travel) => {
      setCarried(null);
      const next = target(travel);
      const x = Math.round(next.x * 100) / 100;
      const y = Math.round(next.y * 100) / 100;
      if (x !== light.x || y !== light.y) onMove(id, x, y);
    },
    cancel: () => setCarried(null),
  });

  const at = carried ?? light;
  const r = MARK_M * pxPerMeter;
  const half = Math.max(r + HIT_PAD_PX / zoom, HIT_MIN_PX / 2 / zoom);
  const arm = r * 0.7;
  return (
    <div
      className={cx(styles.light, light.locked ? "cursor-default" : "cursor-grab active:cursor-grabbing")}
      data-object-id={id}
      data-selected={selected || undefined}
      style={{ left: at.x * pxPerMeter - half, top: at.y * pxPerMeter - half, width: half * 2, height: half * 2 }}
      onPointerDown={(e) => {
        if (panMode) return;
        onSelect(id, e.shiftKey);
        if (light.locked || e.shiftKey) return;
        drag.start(e);
      }}
      {...drag.bind}
    >
      <svg className={styles.mark} width={half * 2} height={half * 2} aria-hidden="true">
        <circle cx={half} cy={half} r={r} />
        <path d={`M${half - arm} ${half - arm} L${half + arm} ${half + arm} M${half + arm} ${half - arm} L${half - arm} ${half + arm}`} />
      </svg>
      <span className={styles.label}>{name}</span>
    </div>
  );
});
