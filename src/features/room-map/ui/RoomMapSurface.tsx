import { type CSSProperties, lazy, type Ref, startTransition, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { HueProbeVerdict } from "@/features/hue/state/useHueBridgeReachability";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { resolveLaidOut, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { isEditableTarget } from "@/shared/lib/editableTarget";
import { preloadableComponent, type UnloadedProps } from "@/shared/lib/preloadableComponent";
import { pressedLetter } from "@/shared/lib/pressedLetter";
import { Callout } from "@/shared/ui/Callout/Callout";
import { Segmented } from "@/shared/ui/Segmented/Segmented";

import { roomAwareStatus } from "../model/roomAware";
import { applyRoomTemplate, isBare, isRoomMapEmpty } from "../model/roomTemplate";
import { useHueLampFamilies } from "../state/useHueLampFamilies";
import { useRoomMapDocument } from "../state/useRoomMapDocument";
import styles from "./RoomMapSurface.module.css";
import { RoomPicker } from "./RoomPicker";
import { ViewStage } from "./view/ViewStage";

export const ROOM_FACES = { VIEW: "view", EDIT: "edit" } as const;
export type RoomFace = (typeof ROOM_FACES)[keyof typeof ROOM_FACES];

// The map opens on the room, so the plan and its tools are read as Edit is reached, and the templates
// by a map with nothing in it.
const { Component: RoomMapEditor, preload: preloadEditor } = preloadableComponent(
  "RoomMapEditor",
  () => import("./RoomMapEditor").then((m) => m.RoomMapEditor),
  PartUnloaded,
);
const { Component: TemplateSelector, preload: preloadTemplates } = preloadableComponent(
  "TemplateSelector",
  () => import("./TemplateSelector").then((m) => m.TemplateSelector),
  PartUnloaded,
);

const TemplatesPopover = lazy(() => import("./dock/TemplatesPopover").then((m) => ({ default: m.TemplatesPopover })));

/** Said in the part's place, so the switch above it still leads back to the room. */
function PartUnloaded({ onRetry }: UnloadedProps) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Callout tone="error" action={{ label: t("roomMap:persistRetry"), onClick: onRetry }}>
        {t("roomMap:partUnloaded")}
      </Callout>
    </div>
  );
}

// Kept for the session: a machine with no WebGL has none a moment later either, so the map opens on
// the plan until the user asks for the room again. `from` is the face to bring back.
let failure: { from: RoomFace; dismissed: boolean } | null = null;

/** Test seams — the failure is remembered for the session. */
export function __resetRoomViewFailure(): void {
  failure = null;
}
/** The surface as a machine with no WebGL opens it: on the plan, its notice already closed. */
export function __openOnPlanForTests(): void {
  failure = { from: ROOM_FACES.VIEW, dismissed: true };
}

/** Both, for a suite that is about what they do and not how they arrive. */
export function __preloadFacesForTests(): void {
  preloadEditor();
  preloadTemplates();
}

export interface RoomMapSurfaceProps {
  onNavigateToDevices?: () => void;
  /** Opens Devices on the Hue Bridge, where it is paired and an area made or chosen. */
  onNavigateToHue?: () => void;
  /** Opens LED Setup on a saved strip. */
  onOpenLedSetup?: (stripId: string) => void;
  /** App-level Hue reachability; `undefined` renders no connection chips. */
  hueReachable?: boolean;
  /** Selected outputs; with a TV anchor, a Hue target turns the room-aware chip on. */
  outputTargets?: HueRuntimeTarget[];
  /** A bridge is paired. Without one the room-aware chip stays hidden. */
  hueConfigured?: boolean;
  /** Picks the paused room-aware chip's reason, as it does the Lights Hue row's. */
  hueProbeVerdict?: HueProbeVerdict | null;
}

/**
 * The room map: the room in 3D (View) and its plan (Edit) over one slot, switched from the same
 * spot in both. The map, its history and its Hue area live here, so a switch keeps undo, the
 * selection and a pending save, while the face left behind unmounts — the plan does not keep
 * rendering under the room, and the room hands its WebGL context back.
 */
export function RoomMapSurface({
  onNavigateToDevices,
  onNavigateToHue,
  onOpenLedSetup,
  hueReachable,
  outputTargets = [],
  hueConfigured = false,
  hueProbeVerdict = null,
}: RoomMapSurfaceProps) {
  const { t } = useTranslation();
  const doc = useRoomMapDocument();
  const { config, notice, rooms } = doc;
  const [failed, setFailed] = useState(failure);
  // Not stored: the map always opens on the room, and Edit is a step into it.
  const [face, setFace] = useState<RoomFace>(failed ? ROOM_FACES.EDIT : ROOM_FACES.VIEW);
  // The first face appears as the map opens; a switch brings its chrome in, a return from the
  // templates the whole face.
  const [arrival, setArrival] = useState<"chrome" | "whole" | null>(null);
  // Edit opened from the light card takes the keys, or they would fall to the page with the card.
  const [editTakesFocus, setEditTakesFocus] = useState(false);
  // As with a template pick: a blank room has nothing to look at, so it opens where it is drawn. Going
  // back from it goes back to the room's face too.
  const [seenRoom, setSeenRoom] = useState(doc.roomSeq);
  const [movedToEdit, setMovedToEdit] = useState<number | null>(null);
  if (seenRoom !== doc.roomSeq) {
    setSeenRoom(doc.roomSeq);
    if (face !== ROOM_FACES.EDIT && isBare(config)) {
      setArrival("chrome");
      setFace(ROOM_FACES.EDIT);
      setMovedToEdit(doc.roomSeq);
    }
  }
  const { backSeq } = rooms;
  const [seenBack, setSeenBack] = useState(backSeq);
  if (seenBack !== backSeq) {
    setSeenBack(backSeq);
    if (movedToEdit === doc.roomSeq - 1 && !failed) {
      setArrival("chrome");
      setFace(ROOM_FACES.VIEW);
    }
  }
  // An empty map with no edit history opens on the templates, in either face. Undo back past a template
  // keeps the editor, since its Redo is the way back and the picker has none; View has neither, so there
  // the cards come back, and so they do for a first pick undone while its line still offers it. Nor is
  // a blank room picked by hand empty, which its mark says for good, or one among others: the page would
  // take the way to the other rooms with it.
  const empty = isRoomMapEmpty(config) && !resolveLaidOut(config) && !rooms.kept;
  const [wasEmpty, setWasEmpty] = useState(empty);
  const [firstPick, setFirstPick] = useState(false);
  const [cardsBack, setCardsBack] = useState(false);
  if (wasEmpty !== empty) {
    setWasEmpty(empty);
    setCardsBack(empty && (face === ROOM_FACES.VIEW || firstPick));
  }
  // Edit reads them too: a Hue light's inspector names the model the bridge reports.
  const lampFamilies = useHueLampFamilies(doc.hue.areaChannels);

  const noteFailure = useCallback((next: typeof failure) => {
    failure = next;
    setFailed(next);
  }, []);

  const handleFace = useCallback(
    (next: RoomFace) => {
      const swap = () => {
        notice.clear();
        setArrival("chrome");
        setEditTakesFocus(false);
        // Asking for the room again is the way to try it again.
        if (next === ROOM_FACES.VIEW) noteFailure(null);
        setFace(next);
      };
      // The room stays up while the plan's chunk is read, instead of giving way to a loading line.
      if (next === ROOM_FACES.EDIT) startTransition(swap);
      else swap();
    },
    [noteFailure, notice.clear],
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

  // The first screen lays its pick out in place: nothing is in the room, and there is no other.
  const { onPick } = rooms;
  const handleTemplateSelect = useCallback(
    (template: RoomMapConfig) => {
      const shown = applyRoomTemplate(config, template);
      void onPick(template, { to: "here", shown });
      setFirstPick(true);
      setArrival("whole");
      // What comes next is its size, which is typed in Edit. The keys go to the room and not to the field:
      // a stray one would change it.
      setEditTakesFocus(true);
      setFace(ROOM_FACES.EDIT);
    },
    [config, onPick],
  );

  const pickerRef = useRef<HTMLButtonElement | null>(null);
  const templatesId = useId();
  const [listOpen, setListOpen] = useState(false);
  const [templates, setTemplates] = useState<"closed" | "open" | "unread">("unread");
  // Deleting down to one room keeps the name while its list is up, or the list went from under the press.
  const named = rooms.kept || listOpen;
  const wasNamed = useRef(named);
  useLayoutEffect(() => {
    const gone = wasNamed.current && !named;
    wasNamed.current = named;
    if (gone && (!document.activeElement || document.activeElement === document.body)) switchRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [named]);

  // The press on the line, and the room it was over, take the keys with them.
  const seenBackRef = useRef(backSeq);
  useLayoutEffect(() => {
    if (seenBackRef.current === backSeq) return;
    seenBackRef.current = backSeq;
    if (!document.activeElement || document.activeElement === document.body) switchRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [backSeq]);

  // Undo while a line offers it, wherever the keys are: a pick from the list leaves them on its button,
  // and View has no Undo of its own. The editor takes the key first, and says so.
  const undoLine = notice.line?.undo !== undefined;
  // After the render its undo empties the map in, which reads it.
  useEffect(() => {
    if (!undoLine) setFirstPick(false);
  }, [undoLine]);
  const { undo } = doc;
  useEffect(() => {
    if (!undoLine) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || pressedLetter(event) !== "z" || event.shiftKey) return;
      // A template can be on show in the room's place under an open drawer.
      if (isEditableTarget(event.target) || document.querySelector('[role="dialog"]:not([aria-hidden="true"])')) return;
      event.preventDefault();
      undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undoLine, undo]);

  const waiting = (
    <div className="flex h-full items-center justify-center">
      <span className="text-sm text-ink-faint">{t("roomMap:loading")}</span>
    </div>
  );
  // In every answer below, so the region stands before the first line it reads: one that mounts with its
  // text says nothing.
  // The room that opened has its own, or a line gone from beside it would have it read out again.
  const said = (
    <>
      <span className="sr-only" role="status" aria-live="polite" data-testid="room-said">
        {notice.line?.text}
      </span>
      <span className="sr-only" role="status" aria-live="polite" data-testid="room-opened">
        {rooms.announce}
      </span>
    </>
  );
  if (doc.loading) {
    return (
      <>
        {said}
        {waiting}
      </>
    );
  }

  // A map that could not be read is not an empty one: a template or an edit would write over it.
  if (doc.loadFailed) {
    return (
      <>
        {said}
        <div className="flex h-full items-center justify-center p-6">
          <Callout tone="error" action={{ label: t("roomMap:persistRetry"), onClick: doc.reload }}>
            {t("roomMap:loadError")}
          </Callout>
        </div>
      </>
    );
  }

  if (empty && (cardsBack || (!doc.canUndo && !doc.canRedo))) {
    return (
      <>
        {said}
        {/* The line the map was read under stays until the templates are in. */}
        <Suspense fallback={waiting}>
          <TemplateSelector onSelect={handleTemplateSelect} focusOnMount={cardsBack} />
          <PlanAhead />
        </Suspense>
      </>
    );
  }

  const roomAware = roomAwareStatus(config.tvAnchor, outputTargets, {
    configured: hueConfigured,
    reachable: hueReachable ?? false,
    verdict: hueProbeVerdict,
  });

  return (
    <>
      {said}
      <div className={styles.surface} data-named={named || undefined}>
        <FaceSwitch ref={switchRef} onReach={preloadEditor} face={face} viewFailed={failed !== null} onChange={handleFace} />
        {named && (
          <div className={styles.rooms}>
            <RoomPicker
              rooms={rooms.rooms}
              activeId={rooms.activeId}
              busy={rooms.busy}
              failed={rooms.failed}
              onSwitch={rooms.onSwitch}
              onRename={rooms.onRename}
              onDelete={rooms.onDelete}
              onCopy={rooms.onCopy}
              onFromTemplate={() => setTemplates("open")}
              onOpenChange={(up) => {
                // A blank room opens in Edit, whichever face it is picked in.
                preloadEditor();
                setListOpen(up);
              }}
              triggerRef={pickerRef}
            />
            {templates !== "unread" && (
              <Suspense fallback={null}>
                <TemplatesPopover
                  open={templates === "open"}
                  onClose={() => setTemplates("closed")}
                  anchorRef={pickerRef}
                  id={templatesId}
                  side="below"
                  onPreview={noPreview}
                  full={rooms.full}
                  onApply={(template) => {
                    setTemplates("closed");
                    void onPick(template, { to: "beside" });
                    pickerRef.current?.focus();
                  }}
                />
              </Suspense>
            )}
          </div>
        )}
        <Suspense fallback={waiting}>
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
                onNavigateToHue={onNavigateToHue}
                onFail={handleViewFail}
              />
            ) : (
              <RoomMapEditor
                doc={doc}
                onNavigateToDevices={onNavigateToDevices}
                onNavigateToHue={onNavigateToHue}
                onOpenLedSetup={onOpenLedSetup}
                hueReachable={hueReachable}
                roomAware={roomAware}
                focusOnMount={editTakesFocus}
                lampFamilies={lampFamilies}
                room3d={!failed}
                onRoomFail={handleViewFail}
                roomFailure={roomFailure}
              />
            )}
          </div>
        </Suspense>
      </div>
    </>
  );
}

// The list stands over the room it was opened from: only the dock's drawer leaves space to show one in.
const noPreview = () => {};

/** A first pick opens in Edit, so the editor is read while the templates are being looked at. */
function PlanAhead() {
  useEffect(preloadEditor, []);
  return null;
}

function FaceSwitch({
  ref,
  face,
  viewFailed,
  onReach,
  onChange,
}: {
  ref: Ref<HTMLDivElement>;
  face: RoomFace;
  viewFailed: boolean;
  /** Pointed at or focused, before any press. */
  onReach: () => void;
  onChange: (face: RoomFace) => void;
}) {
  const { t } = useTranslation();
  return (
    <div ref={ref} className={styles.switch} onPointerEnter={onReach} onFocus={onReach} style={{ "--i": face === ROOM_FACES.VIEW ? 0 : 1 } as CSSProperties}>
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
