import { type CSSProperties, memo, useState } from "react";

import { toneCss } from "@/features/room-view/model/furnitureModel";
import { FURNITURE_TONES, type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";

import { anchorWallItem, type WallAnchor } from "../../model/roomStructures";
import { type WallItem, wallItemObjectId } from "../../model/wallItems";
import { type DragTravel, usePointerDrag } from "./usePointerDrag";
import styles from "./WallItemObject.module.css";

/** What a press takes of the room beside it, in screen pixels: from the wall's own handle inward. A picture
 *  takes less, since it lies over the piece that stands under it. */
const HIT_PX = 24;
const PICTURE_HIT_PX = 14;
const WALL_HANDLE_PX = 6;
const GLASS_M = 0.07;
const FRAME_M = 0.05;

function labelAt({ alongX, inward }: Pick<WallAnchor, "alongX" | "inward">): CSSProperties {
  if (alongX) return { left: "50%", [inward > 0 ? "top" : "bottom"]: "100%", transform: "translateX(-50%)" };
  return { top: "50%", [inward > 0 ? "left" : "right"]: "100%", transform: "translateY(-50%)" };
}

/** A window or a picture on the plan. A window is drawn by `StructurePlan`, and only takes its press here, on
 *  the room's side of the wall alone, since the wall under the glass is dragged by the line it stands on
 *  (`FootprintWalls`). A picture is drawn here, against the wall's inner face, and slides along the walls. */
export const WallItemObject = memo(function WallItemObject({
  item,
  config,
  name,
  pxPerMeter,
  zoom,
  selected,
  panMode,
  onSelect,
  onMove,
}: {
  item: WallItem;
  config: Pick<RoomMapConfig, "dimensions" | "footprint">;
  name: string;
  pxPerMeter: number;
  zoom: number;
  selected: boolean;
  panMode: boolean;
  onSelect: (objectId: string, additive: boolean) => void;
  onMove: (objectId: string, x: number, y: number) => void;
}) {
  const id = wallItemObjectId(item);
  const picture = item.kind === STRUCTURE_KINDS.PICTURE;
  const [carried, setCarried] = useState<{ x: number; y: number } | null>(null);
  const target = ({ dx, dy }: DragTravel) => ({ x: item.x + dx / (pxPerMeter * zoom), y: item.y + dy / (pxPerMeter * zoom) });
  const drag = usePointerDrag({
    move: (travel) => setCarried(target(travel)),
    drop: (travel) => {
      setCarried(null);
      const to = target(travel);
      onMove(id, to.x, to.y);
    },
    cancel: () => setCarried(null),
  });
  const on = anchorWallItem({ ...(carried ?? item), width: item.width }, config);
  if (!on) return null;
  const length = on.width * pxPerMeter;
  const start = (on.centre - on.width / 2) * pxPerMeter;
  const wall = on.at * pxPerMeter;
  const hit = (picture ? PICTURE_HIT_PX : HIT_PX) / zoom;
  const inset = WALL_HANDLE_PX / zoom;
  const near = on.inward > 0 ? wall + inset : wall - inset - hit;
  // The glass's or the frame's own outline, from this box's corner.
  const deep = (picture ? FRAME_M : GLASS_M) * pxPerMeter;
  const across = wall - near - (picture ? (on.inward > 0 ? 0 : deep) : deep / 2);
  const locked = picture && !!item.locked;
  return (
    <div
      className={cx(styles.item, picture && styles.picture, picture && !locked ? "cursor-grab active:cursor-grabbing" : "cursor-pointer")}
      data-object-id={id}
      data-selected={selected || undefined}
      style={on.alongX ? { left: start, top: near, width: length, height: hit } : { left: near, top: start, width: hit, height: length }}
      onPointerDown={(event) => {
        if (panMode) return;
        onSelect(id, picture && event.shiftKey);
        if (picture && !locked && !event.shiftKey) drag.start(event);
      }}
      onClick={(event) => event.stopPropagation()}
      {...(picture ? drag.bind : {})}
    >
      <span
        className={styles.mark}
        style={{
          ...(on.alongX ? { left: 0, top: across, width: length, height: deep } : { left: across, top: 0, width: deep, height: length }),
          ...(picture ? { background: toneCss(item.tone ?? FURNITURE_TONES.WALNUT) } : {}),
        }}
      />
      <span className={styles.label} style={labelAt(on)}>
        {name}
      </span>
    </div>
  );
});
