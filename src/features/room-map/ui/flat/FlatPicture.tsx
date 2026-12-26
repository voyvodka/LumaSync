import { memo } from "react";

import { type FurnitureModel, furnitureColours, screenKindOf } from "@/features/room-view/model/furnitureModel";
import { middleOf } from "@/features/room-view/model/screenFrame";
import { heldFacingFoot, type ScreenHold } from "@/features/room-view/model/screenHold";
import { type FurniturePlacement, type RoomCorner, type RoomMapConfig, resolveScreenAspect, screenTurn, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "../../model/objectId";
import { getZoneColor } from "../../model/zoneColor";
import type { ZoneMarks } from "../../model/zoneMarks";
import { zoneRect } from "../../model/zoneRect";
import { FurnitureGlyph } from "../objects/FurnitureGlyph";
import { ScreenGlyph } from "../objects/ScreenGlyph";
import styles from "./FlatRoom.module.css";

const BOX: FurnitureModel = { kind: "box" };

export interface FlatPictureProps {
  config: RoomMapConfig;
  corners: readonly RoomCorner[];
  /** Lowest first. */
  pieces: readonly FurniturePlacement[];
  models: ReadonlyMap<string, FurnitureModel>;
  hold: ScreenHold | null;
  zones: ZoneMarks | null;
  /** Pixels a metre. */
  scale: number;
  /** What is in the hand, and how far from its place. */
  held: { ids: ReadonlySet<string>; dx: number; dy: number; turn?: number } | null;
  /** The rest of the group, marked round. */
  group: { has(id: string): boolean } | null;
}

/** The room drawn flat, as the library and the templates draw it: its floor, its pieces and the zones over them. */
export const FlatPicture = memo(function FlatPicture({ config, corners, pieces, models, hold, zones, scale, held, group }: FlatPictureProps) {
  const { widthMeters, depthMeters } = config.dimensions;
  const px = (m: number) => m * scale;
  const moved = (id: string) => (held?.ids.has(id) ? { transform: `translate(${px(held.dx)}px, ${px(held.dy)}px)` } : undefined);
  const outline = `${corners.map((c, i) => `${i ? "L" : "M"}${px(c.x)} ${px(c.y)}`).join("")}Z`;
  const tv = config.tvAnchor;
  // Gone to another wall in the hand, it faces out of that one.
  const turn = tv ? screenTurn(tv) + (held?.ids.has(TV_ANCHOR_OBJECT_ID) ? (held.turn ?? 0) : 0) : 0;
  const drawnZones = zones ? [...zones.others, ...(zones.active ? [zones.active] : [])] : [];
  return (
    <svg className={styles.picture} width={1} height={1} aria-hidden="true">
      <path className={styles.floor} d={outline} />
      {resolveRoomStructures(config).map((s) =>
        s.kind === STRUCTURE_KINDS.COLUMN ? (
          <rect
            key={s.id}
            className={styles.column}
            x={px(s.x - s.width / 2)}
            y={px(s.y - s.depth / 2)}
            width={px(s.width)}
            height={px(s.depth)}
            rx={s.shape === "round" ? px(Math.max(s.width, s.depth)) : 0}
            transform={`rotate(${s.rotation ?? 0} ${px(s.x)} ${px(s.y)})`}
          />
        ) : null,
      )}
      {pieces.map((item) => {
        const id = furnitureObjectId(item.id);
        const model = models.get(item.id) ?? BOX;
        const [x, y, width, height] = [px(item.x), px(item.y), px(item.width), px(item.height)];
        return (
          <g key={item.id} data-flat={id} style={moved(id)}>
            <g transform={`rotate(${item.rotation ?? 0} ${x + width / 2} ${y + height / 2})`}>
              <svg x={x} y={y} width={width} height={height} overflow="visible">
                <FurnitureGlyph model={model} colours={furnitureColours(item, model)} width={item.width} depth={item.height} />
              </svg>
              {group?.has(id) && <rect className={styles.grouped} x={x - 3} y={y - 3} width={width + 6} height={height + 6} />}
            </g>
          </g>
        );
      })}
      {tv && (
        <g data-flat={TV_ANCHOR_OBJECT_ID} style={moved(TV_ANCHOR_OBJECT_ID)}>
          <g transform={turn === 0 ? undefined : `rotate(${turn} ${px(tv.x + tv.width / 2)} ${px(tv.y + tv.height / 2)})`}>
            <svg x={px(tv.x)} y={px(tv.y)} width={px(tv.width)} height={px(tv.height)} overflow="visible">
              <ScreenGlyph width={tv.width} depth={tv.height} kind={screenKindOf(config)} aspect={resolveScreenAspect(tv.screenAspect)} bent={tv.screenCurve} hold={hold && heldFacingFoot(hold, middleOf(tv))} middle={tv.y + tv.height / 2} />
            </svg>
            {group?.has(TV_ANCHOR_OBJECT_ID) && <rect className={styles.grouped} x={px(tv.x) - 3} y={px(tv.y) - 3} width={px(tv.width) + 6} height={px(tv.height) + 6} />}
          </g>
        </g>
      )}
      <path className={styles.walls} d={outline} />
      {drawnZones.map((id) => {
        const index = config.zones.findIndex((zone) => zone.id === id);
        const zone = config.zones[index];
        if (!zone) return null;
        const rect = zoneRect(zone, widthMeters, depthMeters);
        return (
          <rect
            key={id}
            className={styles.zone}
            data-flat-zone={id}
            data-active={id === zones?.active || undefined}
            x={px(rect.x0)}
            y={px(rect.y0)}
            width={px(rect.x1 - rect.x0)}
            height={px(rect.y1 - rect.y0)}
            rx={6}
            style={{ color: getZoneColor(zone, index) }}
          />
        );
      })}
    </svg>
  );
});
