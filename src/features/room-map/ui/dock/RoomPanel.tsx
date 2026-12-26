import { type MouseEvent, type ReactNode, type RefObject, useId } from "react";
import { useTranslation } from "react-i18next";

import { setPreference, usePreference } from "@/features/persistence/preferences";
import { floorSwatchCss, wallSwatchCss } from "@/features/room-view/model/surfaceColours";
import {
  DEFAULT_ROOM_DIMENSIONS,
  FLOOR_FINISHES,
  type FloorFinish,
  type RoomDimensions,
  type RoomSurfaces,
  resolveRoomSurfaces,
  WALL_COLORS,
  type WallColor,
} from "@/shared/contracts/roomMap";
import { ROOM_LAYOUTS_MAX } from "@/shared/contracts/roomLayouts";
import { cx } from "@/shared/lib/cx";
import { formatNumber } from "@/shared/lib/formatNumber";
import { IconImage } from "@/shared/ui/icons";
import { Segmented } from "@/shared/ui/Segmented/Segmented";
import { Popover } from "@/shared/ui/Popover/Popover";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

import { DecimalField } from "../DecimalField";
import type { FootprintShape } from "../../model/roomFootprint";
import { IconDuplicate, IconTemplates } from "./dockIcons";
import { Tip } from "./DockParts";
import { DockSlider } from "./DockSlider";
import { RoomShapeField } from "./RoomShapeField";
import styles from "./RoomPanel.module.css";

/** A low basement to a double-height room. */
export const ROOM_HEIGHT_MIN_M = 1.5;
export const ROOM_HEIGHT_MAX_M = 8;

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
  showHueZones: boolean;
  onShowHueZonesChange: (show: boolean) => void;
  /** Looked down on, where the grid is drawn; from its corner the room has none, and no switch for it. */
  gridDrawn: boolean;
  /** There is a view from above to pull the walls in; without 3D there is none. */
  wallsPulled: boolean;
  /** What the room is finished in; the 3D room draws it. */
  surfaces: { value: RoomSurfaces | undefined; onChange: (patch: RoomSurfaces) => void };
  /** Opens a copy of the room beside it. */
  onCopy: () => void;
  /** There is no space for one more room. */
  copyFull: boolean;
}

/** The room itself: its height and shape, what is drawn over it, and ways to another one. */
export function RoomPanel({
  open,
  onClose,
  anchorRef,
  id,
  settings,
  onTemplates,
  onAddImage,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  id: string;
  settings: RoomSettings;
  /** Opens the template picker over the room. */
  onTemplates?: () => void;
  onAddImage?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useTranslation();
  const snapToObjects = usePreference("roomMapSnapToObjects");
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

        {/* However the room is seen, pieces are carried and zones drawn. */}
        <Row label={t("roomMap:settings.snapToObjects")} htmlFor={`${hintId}-snap-switch`}>
          <Toggle
            id={`${hintId}-snap-switch`}
            checked={snapToObjects}
            onChange={(on) => void setPreference("roomMapSnapToObjects", on)}
            label={t("roomMap:settings.snapToObjects")}
          />
        </Row>

        <Row label={t("roomMap:settings.showHueZones")} hint={t("roomMap:settings.showHueZonesHint")} hintId={`${hintId}-zones`} htmlFor={`${hintId}-zones-switch`}>
          <Toggle
            id={`${hintId}-zones-switch`}
            checked={settings.showHueZones}
            onChange={settings.onShowHueZonesChange}
            label={t("roomMap:settings.showHueZones")}
            aria-describedby={`${hintId}-zones`}
          />
        </Row>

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

        <div className={styles.actions}>
          {onAddImage && (
            <button type="button" className={styles.action} data-testid="room-add-image" onClick={onAddImage}>
              <IconImage />
              {t("roomMap:settings.addImage")}
            </button>
          )}
          {onTemplates && (
            <button type="button" className={styles.action} onClick={onTemplates}>
              <IconTemplates />
              {t("roomMap:settings.templates")}
            </button>
          )}
          <div className={styles.withTip}>
            <button
              type="button"
              className={styles.action}
              disabled={settings.copyFull}
              aria-describedby={settings.copyFull ? `${hintId}-copy` : undefined}
              data-testid="room-panel-copy"
              onClick={() => {
                onClose();
                settings.onCopy();
              }}
            >
              <IconDuplicate />
              {t("roomMap:rooms.copy")}
            </button>
            {settings.copyFull && <Tip about={t("roomMap:rooms.copy")} id={`${hintId}-copy`}>{t("roomMap:rooms.full", { max: ROOM_LAYOUTS_MAX })}</Tip>}
          </div>
        </div>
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

/** The floor and the walls as two rows of discs, each the colour the 3D room turns. */
function SurfaceFields({ value, onChange }: { value: RoomSurfaces | undefined; onChange: (patch: RoomSurfaces) => void }) {
  const { t } = useTranslation();
  const shown = resolveRoomSurfaces({ surfaces: value });
  return (
    <div className={styles.surfaces}>
      <div className={cx(styles.row, styles.surface)}>
        <span className={styles.label}>{t("roomMap:settings.floor")}</span>
        <Segmented
          className={styles.swatches}
          ariaLabel={t("roomMap:settings.floor")}
          value={shown.floor}
          options={FLOOR_ORDER.map((finish) => ({
            value: finish,
            label: <span className={styles.swatchDisc} style={{ background: floorSwatchCss(finish) }} aria-hidden="true" />,
            ariaLabel: t(`roomMap:surfaces.floor.${finish}`),
            title: t(`roomMap:surfaces.floor.${finish}`),
            className: styles.swatch,
          }))}
          onChange={(floor) => onChange({ floor: floor as FloorFinish })}
        />
      </div>
      <div className={cx(styles.row, styles.surface)}>
        <span className={styles.label}>{t("roomMap:settings.walls")}</span>
        <Segmented
          className={styles.swatches}
          ariaLabel={t("roomMap:settings.walls")}
          value={shown.walls}
          options={WALL_ORDER.map((paint) => ({
            value: paint,
            label: <span className={styles.swatchDisc} style={{ background: wallSwatchCss(paint) }} aria-hidden="true" />,
            ariaLabel: t(`roomMap:surfaces.walls.${paint}`),
            title: t(`roomMap:surfaces.walls.${paint}`),
            className: styles.swatch,
          }))}
          onChange={(walls) => onChange({ walls: walls as WallColor })}
        />
      </div>
    </div>
  );
}
