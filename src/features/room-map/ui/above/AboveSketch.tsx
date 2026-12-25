import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import type { RoomCorner } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";

import type { WallLength } from "../../model/aboveWalls";
import { type AboveSketch as Sketch, type SketchBook, useSketch } from "../../state/useAboveGround";
import overlay from "./AboveOverlay.module.css";
import styles from "./AboveSketch.module.css";

/** What the pointer is drawing over the room, on a component of its own: a step of it draws nothing else again. */
export function AboveSketch({ book, scale, zoneColour }: { book: SketchBook; scale: number; zoneColour: string }) {
  const { t } = useTranslation();
  const sketch = useSketch(book);
  if (!sketch || sketch.kind === "plan") return null;
  if (sketch.kind === "walls") return <Walls {...sketch} scale={scale} />;
  const { x0, y0, x1, y1 } = sketch.rect;
  const box = { left: x0 * scale, top: y0 * scale, width: (x1 - x0) * scale, height: (y1 - y0) * scale };
  if (sketch.kind === "box") return <div className={styles.box} style={box} data-testid="above-box" />;
  return (
    <div className={styles.zone} style={{ ...box, "--draw": zoneColour } as CSSProperties} data-testid="above-zone">
      <span className={overlay.chip}>{t("roomMap:hueZones.drawSize", { w: formatNumber(x1 - x0, 2), d: formatNumber(y1 - y0, 2) })}</span>
    </div>
  );
}

/** Past the wall as it is drawn, and clear of it. */
const lengthOff = (scale: number) => 0.1 * scale + 5;

function Walls({ wall, outline, lengths, scale }: Omit<Extract<Sketch, { kind: "walls" }>, "kind"> & { scale: number }) {
  const path = (points: readonly RoomCorner[]) => points.map((p, i) => `${i ? "L" : "M"}${p.x * scale} ${p.y * scale}`).join("");
  return (
    <>
      <svg className={overlay.drawing} width={1} height={1} aria-hidden="true">
        {wall && <path className={styles.wall} d={path([wall.a, wall.b])} data-testid="above-wall" />}
        {outline && (
          <g data-testid="above-outline">
            <path className={styles.outlineUnder} d={`${path(outline)}Z`} />
            <path className={styles.outline} d={`${path(outline)}Z`} />
          </g>
        )}
      </svg>
      {lengths.map((length, i) => (
        <span key={i} className={styles.length} style={placed(length, scale)} data-testid="above-length">
          {length.was === null || Math.abs(length.was - length.is) < 1e-6
            ? `${formatNumber(length.is, 2)} m`
            : `${formatNumber(length.was, 2)} → ${formatNumber(length.is, 2)} m`}
        </span>
      ))}
    </>
  );
}

function placed({ at, out }: WallLength, scale: number): CSSProperties {
  const off = lengthOff(scale);
  const shift = (way: number) => (way > 0 ? "0" : way < 0 ? "-100%" : "-50%");
  return { left: at.x * scale + out.x * off, top: at.y * scale + out.y * off, transform: `translate(${shift(out.x)}, ${shift(out.y)})` };
}
