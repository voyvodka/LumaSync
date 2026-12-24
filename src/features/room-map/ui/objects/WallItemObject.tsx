import { type CSSProperties, memo } from "react";

import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";

import { windowObjectId } from "../../model/objectId";
import { anchorWallItem, type WallAnchor } from "../../model/roomStructures";
import type { WallItem } from "../../model/wallItems";
import styles from "./WallItemObject.module.css";

/** What a press takes of the room beside it, in screen pixels: from the wall's own handle inward. */
const HIT_PX = 24;
const WALL_HANDLE_PX = 6;
const GLASS_M = 0.07;

function labelAt({ alongX, inward }: Pick<WallAnchor, "alongX" | "inward">): CSSProperties {
  if (alongX) return { left: "50%", [inward > 0 ? "top" : "bottom"]: "100%", transform: "translateX(-50%)" };
  return { top: "50%", [inward > 0 ? "left" : "right"]: "100%", transform: "translateY(-50%)" };
}

/** A window on the plan, which `StructurePlan` draws: what takes its press, on the room's side of the wall
 *  alone, since the wall under the glass is dragged by the line it stands on (`FootprintWalls`). */
export const WallItemObject = memo(function WallItemObject({
  item,
  config,
  name,
  pxPerMeter,
  zoom,
  selected,
  panMode,
  onSelect,
}: {
  item: WallItem;
  config: Pick<RoomMapConfig, "dimensions" | "footprint">;
  name: string;
  pxPerMeter: number;
  zoom: number;
  selected: boolean;
  panMode: boolean;
  onSelect: (objectId: string) => void;
}) {
  const id = windowObjectId(item.id);
  const on = anchorWallItem(item, config);
  if (!on) return null;
  const length = on.width * pxPerMeter;
  const start = (on.centre - on.width / 2) * pxPerMeter;
  const wall = on.at * pxPerMeter;
  const hit = HIT_PX / zoom;
  const inset = WALL_HANDLE_PX / zoom;
  const near = on.inward > 0 ? wall + inset : wall - inset - hit;
  // The glass's own outline, from this box's corner.
  const glass = GLASS_M * pxPerMeter;
  const across = wall - near - glass / 2;
  return (
    <div
      className={cx(styles.item, "cursor-pointer")}
      data-object-id={id}
      data-selected={selected || undefined}
      style={on.alongX ? { left: start, top: near, width: length, height: hit } : { left: near, top: start, width: hit, height: length }}
      onPointerDown={() => {
        if (!panMode) onSelect(id);
      }}
      onClick={(event) => event.stopPropagation()}
    >
      <span className={styles.mark} style={on.alongX ? { left: 0, top: across, width: length, height: glass } : { left: across, top: 0, width: glass, height: length }} />
      <span className={styles.label} style={labelAt(on)}>
        {name}
      </span>
    </div>
  );
});
