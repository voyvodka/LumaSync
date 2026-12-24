import { type CSSProperties, type Ref, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { HueProbeVerdict } from "@/features/hue/state/useHueBridgeReachability";
import { preloadRoomView3D, ROOM_VIEW_3D_AVAILABLE } from "@/features/room-view/ui/RoomView3DHost";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { Callout } from "@/shared/ui/Callout/Callout";
import { Segmented } from "@/shared/ui/Segmented/Segmented";

import { roomAwareStatus } from "../model/roomAware";
import { applyRoomTemplate, isRoomMapEmpty } from "../model/roomTemplate";
import { useHueLampFamilies } from "../state/useHueLampFamilies";
import { useRoomMapDocument } from "../state/useRoomMapDocument";
import { RoomMapEditor } from "./RoomMapEditor";
import styles from "./RoomMapSurface.module.css";
import { TemplateSelector } from "./TemplateSelector";
import { ViewStage } from "./view/ViewStage";

export const ROOM_FACES = { VIEW: "view", EDIT: "edit" } as const;
export type RoomFace = (typeof ROOM_FACES)[keyof typeof ROOM_FACES];

// Kept for the session: a machine with no WebGL has none a moment later either, so the map opens on
// the plan until the user asks for the room again. `from` is the face to bring back.
let failure: { from: RoomFace; dismissed: boolean } | null = null;

/** Test seam — the failure is remembered for the session. */
export function __resetRoomViewFailure(): void {
  failure = null;
}

export interface RoomMapSurfaceProps {
  /** Opens Devices, where a bridge is paired and an area picked. */
  onNavigateToDevices?: () => void;
  /** App-level Hue reachability; `undefined` renders no connection chips. */
  hueReachable?: boolean;
  /** Selected outputs; with a TV anchor, a Hue target turns the room-aware chip on. */
  outputTargets?: HueRuntimeTarget[];
  /** A bridge is paired. Without one the room-aware chip stays hidden. */
  hueConfigured?: boolean;
  /** Picks the paused room-aware chip's reason, as it does the Lights Hue row's. */
  hueProbeVerdict?: HueProbeVerdict | null;
  /** Whether this build carries the 3D room; a prop so a test can take either branch. */
  view3dAvailable?: boolean;
}

/**
 * The room map: the room in 3D (View) and its plan (Edit) over one slot, switched from the same
 * spot in both. The map, its history and its Hue area live here, so a switch keeps undo, the
 * selection and a pending save, while the face left behind unmounts — the plan does not keep
 * rendering under the room, and the room hands its WebGL context back. A build without the 3D
 * room shows the plan alone, with no switch.
 */
export function RoomMapSurface({
  onNavigateToDevices,
  hueReachable,
  outputTargets = [],
  hueConfigured = false,
  hueProbeVerdict = null,
  view3dAvailable = ROOM_VIEW_3D_AVAILABLE,
}: RoomMapSurfaceProps) {
  const { t } = useTranslation();
  const doc = useRoomMapDocument();
  const { config, replace } = doc;
  const [failed, setFailed] = useState(failure);
  // Not stored: the map always opens on the room, and Edit is a step into it.
  const [face, setFace] = useState<RoomFace>(view3dAvailable && !failed ? ROOM_FACES.VIEW : ROOM_FACES.EDIT);
  // The first face appears as the map opens; a switch brings its chrome in, a return from the
  // templates the whole face.
  const [arrival, setArrival] = useState<"chrome" | "whole" | null>(null);
  // Edit opened from the light card takes the keys, or they would fall to the page with the card.
  const [editTakesFocus, setEditTakesFocus] = useState(false);
  // Edit reads them too: a Hue light's inspector names the model the bridge reports.
  const lampFamilies = useHueLampFamilies(doc.hue.areaChannels, view3dAvailable);

  useEffect(() => {
    if (view3dAvailable && !failure) preloadRoomView3D();
  }, [view3dAvailable]);

  const noteFailure = useCallback((next: typeof failure) => {
    failure = next;
    setFailed(next);
  }, []);

  const handleFace = useCallback(
    (next: RoomFace) => {
      setArrival("chrome");
      setEditTakesFocus(false);
      // Asking for the room again is the way to try it again.
      if (next === ROOM_FACES.VIEW) noteFailure(null);
      setFace(next);
    },
    [noteFailure],
  );

  const handleViewFail = useCallback(
    (error: unknown) => {
      console.error("[LumaSync] room 3D view could not be drawn:", error);
      noteFailure({ from: face, dismissed: false });
      setFace(ROOM_FACES.EDIT);
    },
    [face, noteFailure],
  );

  const switchRef = useRef<HTMLDivElement | null>(null);
  const roomFailure = useMemo(
    () =>
      failed && !failed.dismissed
        ? {
            onRetry: () => {
              if (failed.from === ROOM_FACES.EDIT) {
                noteFailure(null);
                return;
              }
              handleFace(ROOM_FACES.VIEW);
              switchRef.current?.querySelector<HTMLElement>('[role="radio"]')?.focus();
            },
            onDismiss: () => noteFailure({ ...failed, dismissed: true }),
          }
        : null,
    [failed, handleFace, noteFailure],
  );

  const handleTemplateSelect = useCallback(
    (template: RoomMapConfig) => {
      const next = applyRoomTemplate(config, template);
      replace(next);
      setArrival("whole");
      setEditTakesFocus(true);
      // A blank room has nothing to look at: it opens where it is drawn.
      if (isRoomMapEmpty(next)) setFace(ROOM_FACES.EDIT);
    },
    [config, replace],
  );

  if (doc.loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <span className="text-sm text-ink-faint">{t("roomMap:loading")}</span>
      </div>
    );
  }

  // A map that could not be read is not an empty one: a template or an edit would write over it.
  if (doc.loadFailed) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Callout tone="error" action={{ label: t("roomMap:persistRetry"), onClick: doc.reload }}>
          {t("roomMap:loadError")}
        </Callout>
      </div>
    );
  }

  // An empty map with no edit history opens on the templates, in either face. Undo back past a
  // template keeps the editor: its Redo is the way back, and the picker had none.
  if (isRoomMapEmpty(config) && !doc.canUndo && !doc.canRedo) {
    return <TemplateSelector onSelect={handleTemplateSelect} />;
  }

  const roomAware = roomAwareStatus(config.tvAnchor, outputTargets, {
    configured: hueConfigured,
    reachable: hueReachable ?? false,
    verdict: hueProbeVerdict,
  });

  return (
    <div className={styles.surface}>
      {view3dAvailable && <FaceSwitch ref={switchRef} face={face} viewFailed={failed !== null} onChange={handleFace} />}
      <div key={face} className={cx(styles.face, arrival === "chrome" && styles.arriving, arrival === "whole" && styles.whole)} data-testid={`room-face-${face}`}>
        {face === ROOM_FACES.VIEW ? (
          <ViewStage
            doc={doc}
            lampFamilies={lampFamilies}
            roomAware={roomAware}
            hueReachable={hueReachable}
            onEdit={() => {
              handleFace(ROOM_FACES.EDIT);
              setEditTakesFocus(true);
            }}
            onNavigateToDevices={onNavigateToDevices}
            onFail={handleViewFail}
          />
        ) : (
          <RoomMapEditor
            doc={doc}
            onNavigateToDevices={onNavigateToDevices}
            hueReachable={hueReachable}
            roomAware={roomAware}
            focusOnMount={editTakesFocus}
            lampFamilies={lampFamilies}
            onApplyTemplate={replace}
            room3d={view3dAvailable && !failed}
            onRoomFail={handleViewFail}
            roomFailure={roomFailure}
          />
        )}
      </div>
    </div>
  );
}

function FaceSwitch({
  ref,
  face,
  viewFailed,
  onChange,
}: {
  ref: Ref<HTMLDivElement>;
  face: RoomFace;
  viewFailed: boolean;
  onChange: (face: RoomFace) => void;
}) {
  const { t } = useTranslation();
  return (
    <div ref={ref} className={styles.switch} style={{ "--i": face === ROOM_FACES.VIEW ? 0 : 1 } as CSSProperties}>
      <span className={styles.mark} aria-hidden="true" />
      <Segmented
        className={styles.group}
        itemClassName={styles.item}
        ariaLabel={t("roomMap:face.label")}
        value={face}
        onChange={onChange}
        options={[
          {
            value: ROOM_FACES.VIEW,
            label: t("roomMap:face.view"),
            title: viewFailed ? t("roomMap:face.viewUnavailable") : undefined,
            ariaLabel: viewFailed ? t("roomMap:face.viewUnavailable") : undefined,
            testId: "room-face-switch-view",
          },
          { value: ROOM_FACES.EDIT, label: t("roomMap:face.edit"), testId: "room-face-switch-edit" },
        ]}
      />
    </div>
  );
}
