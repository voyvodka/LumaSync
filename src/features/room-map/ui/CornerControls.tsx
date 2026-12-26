import { type CSSProperties, useRef } from "react";
import { useTranslation } from "react-i18next";

import { setPreference, usePreference } from "@/features/persistence/preferences";
import { cx } from "@/shared/lib/cx";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { Segmented } from "@/shared/ui/Segmented/Segmented";
import { IconRedo, IconUndo } from "@/shared/ui/icons";

import { EDIT_STAGES, type EditStage } from "../model/editStage";
import type { RoomAwareStatus } from "../model/roomAware";
import styles from "./CornerControls.module.css";
import { IS_MAC } from "./keyCaps";
import { RoomAwareIndicator } from "./RoomAwareIndicator";
import { NoDaylight, RoomDaylight } from "./RoomDaylight";
import { LOOKING, ShortcutsHelp } from "./ShortcutsHelp";
import { RoomLights } from "./view/RoomLights";

export interface CornerHistoryControls {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}

/** What the editor draws the room as: the 3D room, the same from straight above, or a flat picture. */
export interface CornerStageControls {
  value: EditStage;
  /** Whether the flat picture is one of the ways. */
  flat: boolean;
  /** `pressed` by a pointer rather than chosen by a key. */
  onChange: (stage: EditStage, pressed: boolean) => void;
}
const STAGE_ORDER: readonly EditStage[] = [EDIT_STAGES.ROOM, EDIT_STAGES.ABOVE, EDIT_STAGES.FLAT];

/** The 3D view's camera: closer, further, and back to the whole room. */
export interface CornerViewControls {
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  /** Pieces are moved here, and its keys work. */
  carries?: boolean;
  /** How Edit has it drawn: looked down on, it moves and zooms, and never turns. */
  from?: EditStage;
}

/** The top-right corner over either face. What both have stands at its right end in one order, the camera, the
 *  daylight and the room-aware pill, so a switch moves none of it; what is a face's own stands before them. */
export function CornerControls({
  roomAware,
  history,
  view,
  stage,
  lights = false,
  daylight = false,
}: {
  roomAware: RoomAwareStatus | null;
  history?: CornerHistoryControls;
  view?: CornerViewControls;
  stage?: CornerStageControls;
  lights?: boolean;
  /** `full` where the room is drawn in all of it: nothing to set, and it keeps its place, or the rest would move. */
  daylight?: boolean | "full";
}) {
  const { t } = useTranslation();
  const pressed = useRef(false);
  const mod = IS_MAC ? "⌘" : `${t("common:keys.ctrl")}+`;
  const shift = IS_MAC ? "⇧" : `${t("common:keys.shift")}+`;
  if (!history && !view && !stage && !lights && !daylight && !roomAware) return null;
  return (
    <div className={styles.corner} data-room-corner="">
      {stage && (
        <div className={cx(styles.capsule, styles.stages)} data-own="" style={{ "--i": STAGE_ORDER.indexOf(stage.value) } as CSSProperties}
          data-stages={stage.flat ? 3 : 2}
          onPointerDownCapture={() => {
            pressed.current = true;
          }}
          onKeyDownCapture={() => {
            pressed.current = false;
          }}
        >
          <span className={styles.stageMark} aria-hidden="true" />
          <Segmented
            className={styles.stageGroup}
            itemClassName={cx(styles.button, styles.stage)}
            ariaLabel={t("roomMap:stage.label")}
            value={stage.value}
            onChange={(next) => stage.onChange(next, pressed.current)}
            options={[
              { value: EDIT_STAGES.ROOM, label: t("roomMap:stage.room"), testId: "room-edit-stage-room" },
              { value: EDIT_STAGES.ABOVE, label: t("roomMap:stage.above"), title: t("roomMap:stage.aboveHint"), testId: "room-edit-stage-above" },
              ...(stage.flat ? [{ value: EDIT_STAGES.FLAT, label: t("roomMap:stage.flat"), title: t("roomMap:stage.flatHint"), testId: "room-edit-stage-flat" }] : []),
            ]}
          />
        </div>
      )}
      {lights && (
        <span className={styles.group} data-own="">
          <RoomLights buttonClassName={cx(styles.capsule, styles.button, styles.solo)} />
        </span>
      )}
      {(history || view) && (
        <div className={styles.capsule}>
          {history && (
            <>
              <IconButton
                className={styles.button}
                aria-disabled={!history.canUndo}
                onClick={history.canUndo ? history.onUndo : undefined}
                label={t("roomMap:toolbar.undo")}
                title={`${t("roomMap:toolbar.undo")} (${mod}Z)`}
                icon={<IconUndo />}
                data-own=""
              />
              <IconButton
                className={styles.button}
                aria-disabled={!history.canRedo}
                onClick={history.canRedo ? history.onRedo : undefined}
                label={t("roomMap:toolbar.redo")}
                title={`${t("roomMap:toolbar.redo")} (${mod}${shift}Z)`}
                icon={<IconRedo />}
                data-own=""
              />
              <span className={styles.rule} data-own="" aria-hidden="true" />
              <span className={styles.group} data-own="">
                <SnapSwitch />
              </span>
            </>
          )}
          <span className={styles.group}>
            <ShortcutsHelp buttonClassName={styles.button} from={history ? view?.from : LOOKING} />
          </span>
          {view && <span className={styles.rule} aria-hidden="true" />}
          {view && <CameraButtons view={view} resetKey={view.carries ? `${mod}0` : undefined} />}
        </div>
      )}
      {daylight === "full" && <NoDaylight className={cx(styles.capsule, styles.solo, styles.still)} />}
      {daylight === true && <RoomDaylight buttonClassName={cx(styles.capsule, styles.button, styles.solo)} />}
      {roomAware && <RoomAwareIndicator variant="popover" status={roomAware} />}
    </div>
  );
}

/** Whether a carried piece is caught by what it comes near; Alt lets go of it for a while. */
function SnapSwitch() {
  const { t } = useTranslation();
  const on = usePreference("roomMapSnapToObjects");
  return (
    <IconButton
      className={styles.button}
      label={t("roomMap:settings.snapToObjects")}
      aria-pressed={on}
      icon={<IconMagnet />}
      onClick={() => void setPreference("roomMapSnapToObjects", !on)}
      data-testid="room-snap"
    />
  );
}

function CameraButtons({ view, resetKey }: { view: CornerViewControls; resetKey?: string }) {
  const { t } = useTranslation();
  return (
    <>
      <IconButton className={styles.button} label={t("roomMap:zoomControl.out")} icon="−" onClick={view.onZoomOut} />
      <IconButton className={styles.button} label={t("roomMap:zoomControl.in")} icon="+" onClick={view.onZoomIn} />
      <span className={styles.rule} aria-hidden="true" />
      <IconButton
        className={styles.button}
        label={t("roomMap:view.resetCamera")}
        title={resetKey ? `${t("roomMap:view.resetCamera")} (${resetKey})` : undefined}
        icon={<IconResetView />}
        onClick={view.onReset}
        data-testid="view-reset-camera"
      />
    </>
  );
}

function IconMagnet() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 2.5h3.2v5.3a1.8 1.8 0 0 0 3.6 0V2.5H13v5.3a5 5 0 0 1-10 0zM3 5.4h3.2M9.8 5.4H13" />
    </svg>
  );
}

function IconResetView() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
