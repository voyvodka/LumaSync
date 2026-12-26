import type { ReactNode } from "react";

import { classifyFurniture, furnitureColours, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { middleOf } from "@/features/room-view/model/screenFrame";
import { heldFacingFoot, screenHold } from "@/features/room-view/model/screenHold";
import { resolveRoomFootprint, resolveScreenAspect, type RoomCorner, type RoomMapConfig, screenTurn, STRUCTURE_KINDS, stripPoints } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";
import { cx } from "@/shared/lib/cx";

import { polePoints, stripPoles } from "../model/stripWrap";
import { anchorWallItem, doorSwing, wallEnds } from "../model/roomStructures";
import { FurnitureGlyph } from "./objects/FurnitureGlyph";
import { ScreenGlyph } from "./objects/ScreenGlyph";
import styles from "./RoomPreview.module.css";

/** A whole room from above at a glance: its outline with the windows and doors in it, the screen, the
 *  strips and every piece. For choosing a room, not editing one. */
export function RoomPreview({ config, className }: { config: RoomMapConfig; className?: string }) {
  const { widthMeters: w, depthMeters: d } = config.dimensions;
  const models = classifyFurniture(config);
  const pad = Math.max(w, d) * 0.04;
  const tv = config.tvAnchor;
  const hold = screenHold(config, models);
  const outline = resolveRoomFootprint(config);
  const poles = stripPoles(config);
  return (
    <svg
      className={cx(styles.preview, className)}
      viewBox={`${-pad} ${-pad} ${w + pad * 2} ${d + pad * 2}`}
      aria-hidden="true"
      focusable="false"
    >
      {outline.length === 4 ? (
        <rect className={styles.floor} x={0} y={0} width={w} height={d} rx={0.04} />
      ) : (
        <polygon className={styles.floor} points={outline.map((corner) => `${corner.x},${corner.y}`).join(" ")} data-outline="" />
      )}
      {config.furniture.map((item) => {
        const model = models.get(item.id) ?? { kind: "box" as const };
        const cxM = item.x + item.width / 2;
        const cyM = item.y + item.height / 2;
        return (
          <g key={item.id} transform={item.rotation ? `rotate(${item.rotation} ${cxM} ${cyM})` : undefined}>
            <svg x={item.x} y={item.y} width={item.width} height={item.height} overflow="visible">
              <FurnitureGlyph model={model} colours={furnitureColours(item, model)} width={item.width} depth={item.height} />
            </svg>
          </g>
        );
      })}
      {config.usbStrips.map((strip) => {
        const pole = poles.get(strip.stripId);
        return pole ? (
          <polygon key={strip.stripId} className={styles.strip} fill="none" points={polePoints(pole)} data-pole="" />
        ) : (
          <polyline
            key={strip.stripId}
            className={styles.strip}
            fill="none"
            points={stripPoints(strip)
              .map((p) => `${p.x},${p.y}`)
              .join(" ")}
          />
        );
      })}
      {tv && (
        <Turned about={middleOf(tv)} degrees={screenTurn(tv)}>
          <svg x={tv.x} y={tv.y} width={tv.width} height={tv.height} overflow="visible">
            <ScreenGlyph width={tv.width} depth={tv.height} kind={screenKindOf(config)} aspect={resolveScreenAspect(tv.screenAspect)} bent={tv.screenCurve} hold={hold && heldFacingFoot(hold, middleOf(tv))} middle={tv.y + tv.height / 2} />
          </svg>
        </Turned>
      )}
      <Openings config={config} />
    </svg>
  );
}

const Turned = ({ about, degrees, children }: { about: RoomCorner; degrees: number; children: ReactNode }) =>
  degrees === 0 ? children : <g transform={`rotate(${degrees} ${about.x} ${about.y})`}>{children}</g>;

/** What a room is known by from above: a window as one light line, its panes under a pixel apart at a card's
 *  size, and a door as its gap and swing. */
function Openings({ config }: { config: RoomMapConfig }) {
  return resolveRoomStructures(config).map((item) => {
    if (item.kind !== STRUCTURE_KINDS.WINDOW && item.kind !== STRUCTURE_KINDS.DOOR) return null;
    const anchor = anchorWallItem(item, config);
    if (!anchor) return null;
    const [from, to] = wallEnds(anchor);
    const along = `M${from.x} ${from.y}L${to.x} ${to.y}`;
    if (item.kind === STRUCTURE_KINDS.WINDOW) {
      return (
        <g key={item.id} data-opening="window">
          <path className={styles.window} d={along} />
        </g>
      );
    }
    const { hinge, jamb, leafEnd, sweep } = doorSwing(item, anchor);
    return (
      <g key={item.id} data-opening="door">
        <path className={styles.gap} d={along} />
        <path className={styles.door} d={`M${hinge.x} ${hinge.y}L${leafEnd.x} ${leafEnd.y}A${anchor.width} ${anchor.width} 0 0 ${1 - sweep} ${jamb.x} ${jamb.y}`} />
      </g>
    );
  });
}
