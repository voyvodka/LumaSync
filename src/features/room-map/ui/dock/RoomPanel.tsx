import { type ReactNode, type RefObject, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { floorSwatchCss, wallSwatchCss } from "@/features/room-view/model/surfaceColours";
import {
  DEFAULT_ROOM_DIMENSIONS,
  FLOOR_FINISHES,
  type RoomDimensions,
  type RoomSurfaces,
  resolveRoomSurfaces,
  resolveWallColors,
  type RoomCorner,
  type WallColor,
  WALL_COLORS,
} from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { formatNumber } from "@/shared/lib/formatNumber";
import { SwatchRow } from "@/shared/ui/SwatchRow/SwatchRow";
import { Popover } from "@/shared/ui/Popover/Popover";
import { Toggle } from "@/shared/ui/Toggle/Toggle";
import { ValueList } from "@/shared/ui/ValueList/ValueList";

import { DecimalField } from "../DecimalField";
import type { FootprintShape } from "../../model/roomFootprint";
import { wallNames } from "../../model/wallNames";
import { ROOM_HEIGHT_MAX_M, ROOM_HEIGHT_MIN_M } from "../../model/roomResize";
import { Tip } from "./DockParts";
import { DockSlider } from "./DockSlider";
import { RoomShapeField } from "./RoomShapeField";
import styles from "./RoomPanel.module.css";

export interface RoomSettings {
  dimensions: RoomDimensions;
  /** `held` while a drag across the field is under way: its steps are one change. */
  onDimensionsChange: (dimensions: RoomDimensions, held?: boolean) => void;
  /** The room's outline in the editor's terms. */
  shape: FootprintShape;
  /** `held` as above, for the shape's sizes; a picked kind, corner or side names none. */
  onShapeChange: (shape: FootprintShape, held?: boolean) => void;
  /** The smallest width and depth the outline still fits. */
  minimumSize: { widthMeters: number; depthMeters: number };
  /** A template is on show in the room's place: the dock's width and depth stay the room's, and take nothing. */
  previewing: boolean;
  showGrid: boolean;
  onShowGridChange: (show: boolean) => void;
  gridStrokeWidth: number;
  onGridStrokeWidthChange: (width: number) => void;
  /** Looked down on, where the grid is drawn; from its corner the room has none, and no switch for it. */
  gridDrawn: boolean;
  /** There is a view from above to pull the walls in; without 3D there is none. */
  wallsPulled: boolean;
  /** What the room is finished in; the 3D room draws it. */
  surfaces: { value: RoomSurfaces | undefined; walls: readonly RoomCorner[]; onChange: (patch: RoomSurfaces) => void };
}

/** The room itself: its height and shape, its floor and walls, and the grid where one is drawn. What is done in it
 *  stands where it is used: snapping over the room, the zones' bounds in Objects, a floor plan in Add, and a copy or a
 *  new room under the room's name. */
export function RoomPanel({
  open,
  onClose,
  anchorRef,
  id,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  id: string;
  settings: RoomSettings;
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const { dimensions, onDimensionsChange } = settings;

  return (
    <Popover open={open} onClose={onClose} anchorRef={anchorRef} side="above" width={288} id={id} label={t("roomMap:dock.room")} role="dialog">
      <div className={styles.panel}>
        <Row label={t("roomMap:settings.height")} hint={t("roomMap:settings.roomHeightHint")} hintId={`${hintId}-height`}>
          <span className={styles.value}>
            <DecimalField
              label={t("roomMap:settings.roomHeight")}
              value={dimensions.heightMeters ?? DEFAULT_ROOM_DIMENSIONS.heightMeters}
              min={ROOM_HEIGHT_MIN_M}
              max={ROOM_HEIGHT_MAX_M}
              step={0.1}
              unit="m"
              boxed
              className={styles.number}
              describedBy={`${hintId}-height`}
              testId="room-height"
              onCommit={(heightMeters, held) => onDimensionsChange({ ...dimensions, heightMeters }, held)}
            />
          </span>
        </Row>

        <RoomShapeField
          shape={settings.shape}
          dimensions={dimensions}
          onChange={settings.onShapeChange}
          hint={t(!settings.wallsPulled ? "roomMap:shape.flatHint" : settings.shape.kind === "rect" ? "roomMap:shape.planHintRect" : "roomMap:shape.planHintShaped")}
        />

        <SurfaceFields {...settings.surfaces} />

        {settings.gridDrawn && (
          <>
            <Row label={t("roomMap:settings.showGrid")} htmlFor={`${hintId}-grid-switch`}>
              <Toggle id={`${hintId}-grid-switch`} checked={settings.showGrid} onChange={settings.onShowGridChange} label={t("roomMap:settings.showGrid")} />
            </Row>
            <Row label={t("roomMap:settings.gridStrokeWidth")}>
              <DockSlider
                label={t("roomMap:settings.gridStrokeWidth")}
                min={0.5}
                max={3}
                step={0.1}
                value={settings.gridStrokeWidth}
                disabled={!settings.showGrid}
                onChange={settings.onGridStrokeWidthChange}
                readout={`${formatNumber(settings.gridStrokeWidth, 1)} px`}
              />
            </Row>
          </>
        )}
      </div>
    </Popover>
  );
}

/** What it is and its control at the row's end; what it does is behind the ⓘ beside its name. */
function Row({ label, hint, hintId, htmlFor, children }: { label: string; hint?: string; hintId?: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <span className={styles.name}>
        {htmlFor ? (
          <label className={styles.label} htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className={styles.label} aria-hidden="true">
            {label}
          </span>
        )}
        {hint && <Tip about={label} id={hintId}>{hint}</Tip>}
      </span>
      {children}
    </div>
  );
}

const FLOOR_ORDER = Object.values(FLOOR_FINISHES);
const WALL_ORDER = Object.values(WALL_COLORS);

const ALL = -1;

/** The floor and the walls as two rows of discs, each the colour the 3D room turns: all the walls in one, until one of
 *  them is chosen. */
function SurfaceFields({ value, walls, onChange }: { value: RoomSurfaces | undefined; walls: readonly RoomCorner[]; onChange: (patch: RoomSurfaces) => void }) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState(ALL);
  const shown = resolveRoomSurfaces({ surfaces: value });
  const colourOf = resolveWallColors({ surfaces: value });
  // A room given another shape has other walls.
  const wall = picked < walls.length ? picked : ALL;
  const names = wallNames(walls, t);
  const nameOf = (edge: number) => (edge === ALL ? t("roomMap:settings.allWalls") : names[edge]!);
  const paint = (colour: WallColor) => {
    if (wall === ALL) return onChange({ walls: colour, wallsOwn: undefined });
    const { [wall]: _was, ...others } = value?.wallsOwn ?? {};
    const own = colour === shown.walls ? others : { ...others, [wall]: colour };
    return onChange({ wallsOwn: Object.keys(own).length > 0 ? own : undefined });
  };
  return (
    <div className={styles.surfaces}>
      <div className={cx(styles.row, styles.surface)}>
        <span className={styles.label}>{t("roomMap:settings.floor")}</span>
        <SwatchRow
          className={styles.swatches}
          label={t("roomMap:settings.floor")}
          value={shown.floor}
          swatches={FLOOR_ORDER.map((one) => ({ value: one, name: t(`roomMap:surfaces.floor.${one}`), fill: floorSwatchCss(one) }))}
          onChange={(floor) => onChange({ floor })}
        />
      </div>
      <div className={cx(styles.row, styles.surface)}>
        <span className={styles.wall}>
          <span className={styles.label}>{t("roomMap:settings.walls")}</span>
          <ValueList
            label={t("roomMap:settings.walls")}
            valueLabel={`${t("roomMap:settings.walls")}: ${nameOf(wall)}`}
            value={wall}
            items={[ALL, ...walls.keys()]}
            render={(edge) => (
              <span className={styles.wallName}>
                {edge !== ALL && <span className={styles.wallDisc} style={{ background: wallSwatchCss(colourOf(edge)) }} />}
                {nameOf(edge)}
              </span>
            )}
            onPick={setPicked}
            testId="room-wall"
          />
        </span>
        <SwatchRow
          className={styles.swatches}
          label={t("roomMap:settings.walls")}
          value={wall === ALL ? shown.walls : colourOf(wall)}
          swatches={WALL_ORDER.map((one) => ({ value: one, name: t(`roomMap:surfaces.walls.${one}`), fill: wallSwatchCss(one) }))}
          onChange={paint}
        />
      </div>
    </div>
  );
}
