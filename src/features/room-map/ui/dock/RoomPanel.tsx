import { type MouseEvent, type RefObject, useId } from "react";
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
import { Segmented } from "@/shared/ui/Segmented/Segmented";
import { Popover } from "@/shared/ui/Popover/Popover";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

import { DecimalField, FieldHint } from "../DecimalField";
import { GlyphDepth, GlyphHeight, GlyphWidth } from "../objects/fieldGlyphs";
import type { FootprintShape } from "../../model/roomFootprint";
import { ROOM_SIDE_MAX_M, ROOM_SIDE_MIN_M } from "../../model/roomResize";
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
  showGrid: boolean;
  onShowGridChange: (show: boolean) => void;
  gridStrokeWidth: number;
  onGridStrokeWidthChange: (width: number) => void;
  showHueZones: boolean;
  onShowHueZonesChange: (show: boolean) => void;
  /** The grid is the plan's; the 3D stage hides its switch. */
  onPlan?: boolean;
  /** What the room is finished in; the 3D room draws it. */
  surfaces: { value: RoomSurfaces | undefined; onChange: (patch: RoomSurfaces) => void };
  /** Opens a copy of the room beside it. */
  onCopy: () => void;
  /** There is no space for one more room. */
  copyFull: boolean;
}

/** The room itself: its size, what the plan draws over it, and ways to another one. */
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
  const { dimensions, onDimensionsChange, minimumSize } = settings;

  return (
    <Popover open={open} onClose={onClose} anchorRef={anchorRef} side="above" width={288} id={id} label={t("roomMap:dock.room")} role="dialog">
      <div className={styles.panel}>
        <div className={styles.size}>
          <DecimalField
            label={t("roomMap:settings.roomWidth")}
            prefix={<GlyphWidth />}
            value={dimensions.widthMeters}
            min={Math.max(ROOM_SIDE_MIN_M, minimumSize.widthMeters)}
            max={ROOM_SIDE_MAX_M}
            step={0.5}
            unit="m"
            testId="room-width"
            onCommit={(widthMeters, held) => onDimensionsChange({ ...dimensions, widthMeters }, held)}
          />
          <DecimalField
            label={t("roomMap:settings.roomDepth")}
            prefix={<GlyphDepth />}
            value={dimensions.depthMeters}
            min={Math.max(ROOM_SIDE_MIN_M, minimumSize.depthMeters)}
            max={ROOM_SIDE_MAX_M}
            step={0.5}
            unit="m"
            testId="room-depth"
            onCommit={(depthMeters, held) => onDimensionsChange({ ...dimensions, depthMeters }, held)}
          />
          <DecimalField
            label={t("roomMap:settings.roomHeight")}
            prefix={<GlyphHeight />}
            value={dimensions.heightMeters ?? DEFAULT_ROOM_DIMENSIONS.heightMeters}
            min={ROOM_HEIGHT_MIN_M}
            max={ROOM_HEIGHT_MAX_M}
            step={0.1}
            unit="m"
            describedBy={`${hintId}-height`}
            testId="room-height"
            onCommit={(heightMeters, held) => onDimensionsChange({ ...dimensions, heightMeters }, held)}
          />
        </div>
        <FieldHint id={`${hintId}-height`}>{t("roomMap:settings.roomHeightHint")}</FieldHint>

        <RoomShapeField shape={settings.shape} dimensions={dimensions} onChange={settings.onShapeChange} />
        {/* The plan's walls are handles with no mark of their own until hovered; this is where that is said. */}
        <FieldHint>{settings.shape.kind === "rect" ? t("roomMap:shape.planHintRect") : t("roomMap:shape.planHintShaped")}</FieldHint>

        <SurfaceFields {...settings.surfaces} />

        {/* Both stages carry pieces and draw the zones, so these stay out of the plan's switches below. */}
        <label className={styles.toggle}>
          <span>{t("roomMap:settings.snapToObjects")}</span>
          <Toggle
            checked={snapToObjects}
            onChange={(on) => void setPreference("roomMapSnapToObjects", on)}
            label={t("roomMap:settings.snapToObjects")}
          />
        </label>

        <label className={styles.toggle}>
          <span>{t("roomMap:settings.showHueZones")}</span>
          <Toggle
            checked={settings.showHueZones}
            onChange={settings.onShowHueZonesChange}
            label={t("roomMap:settings.showHueZones")}
            aria-describedby={`${hintId}-zones`}
          />
        </label>
        <FieldHint id={`${hintId}-zones`}>{t("roomMap:settings.showHueZonesHint")}</FieldHint>

        {settings.onPlan !== false && (
          <>
            <label className={styles.toggle}>
              <span>{t("roomMap:settings.showGrid")}</span>
              <Toggle checked={settings.showGrid} onChange={settings.onShowGridChange} label={t("roomMap:settings.showGrid")} />
            </label>
            <div className={styles.slider}>
              <span className={styles.sliderLabel} aria-hidden="true">
                {t("roomMap:settings.gridStrokeWidth")}
              </span>
              <DockSlider
                label={t("roomMap:settings.gridStrokeWidth")}
                min={0.5}
                max={3}
                step={0.1}
                value={settings.gridStrokeWidth}
                disabled={!settings.showGrid}
                onChange={settings.onGridStrokeWidthChange}
                readout={`${settings.gridStrokeWidth.toFixed(1)} px`}
              />
            </div>
          </>
        )}

        <hr className={styles.rule} />

        {onAddImage && (
          <button type="button" className={styles.templates} data-testid="room-add-image" onClick={onAddImage}>
            {t("roomMap:settings.addImage")}
          </button>
        )}
        {onTemplates && (
          <>
            <button type="button" className={styles.templates} aria-describedby={`${hintId}-templates`} onClick={onTemplates}>
              {t("roomMap:settings.templates")}
            </button>
            <FieldHint id={`${hintId}-templates`}>{t("roomMap:settings.templatesHint")}</FieldHint>
          </>
        )}
        <button
          type="button"
          className={styles.templates}
          disabled={settings.copyFull}
          aria-describedby={settings.copyFull ? `${hintId}-copy` : undefined}
          data-testid="room-panel-copy"
          onClick={() => {
            onClose();
            settings.onCopy();
          }}
        >
          {t("roomMap:rooms.copy")}
        </button>
        {settings.copyFull && <FieldHint id={`${hintId}-copy`}>{t("roomMap:rooms.full", { max: ROOM_LAYOUTS_MAX })}</FieldHint>}
      </div>
    </Popover>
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
      <div className={styles.surfaceRow}>
        <span className={styles.surfaceLabel}>{t("roomMap:settings.floor")}</span>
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
      <div className={styles.surfaceRow}>
        <span className={styles.surfaceLabel}>{t("roomMap:settings.walls")}</span>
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
