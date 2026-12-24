import { createContext, type KeyboardEvent, lazy, type MouseEvent, type ReactNode, type Ref, Suspense, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import type { FurnitureType, RoomMapConfig, ScreenKind } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { ConfirmPopover } from "@/shared/ui/ConfirmPopover/ConfirmPopover";

import { decorLightNames } from "../../model/decorLight";
import { furnitureName } from "../../model/furnitureName";
import { hueChannelName } from "../../model/hueChannelLabel";
import type { LibraryDrop } from "../../model/libraryDrop";
import { type InspectorTarget, resolveInspectorTarget } from "../../model/resolveInspectorTarget";
import { screenName } from "../../model/screenName";
import type { FollowSpot } from "../../state/useStandingSpot";
import type { Card, HeightField } from "./card";
import { CardBar } from "./CardBar";
import { cardKey, type CardSource, type CardTarget, DockCard } from "./DockCard";
import { DockFrame } from "./DockFrame";
import { IconObjects, IconRoom } from "./dockIcons";
import { DockPalette } from "./DockPalette";
import type { GroupSelection } from "./GroupCard";
import { HeightStick } from "./HeightStick";
import type { PaletteHueArea } from "./HueAreaNote";
import { ObjectsPopover } from "./ObjectsPopover";
import styles from "./RoomDock.module.css";
import type { RoomSettings } from "./RoomPanel";

// Its own chunk, fetched when its button is reached: the room map's chunk has no room for its fields.
const loadRoomPanel = () => import("./RoomPanel");
const RoomPanel = lazy(() => loadRoomPanel().then((m) => ({ default: m.RoomPanel })));
const TemplatesPopover = lazy(() => import("./TemplatesPopover").then((m) => ({ default: m.TemplatesPopover })));

export interface DockTemplates {
  /** The template to show in the room behind the drawer, or `null` for the room as it is. */
  onPreview: (template: RoomMapConfig | null) => void;
  onApply: (template: RoomMapConfig) => void;
}

export interface DockAdd {
  /** The screen the room has, as it is drawn; null without one. */
  screen: ScreenKind | null;
  onAddFurniture: (type: FurnitureType) => void;
  onAddTv: () => void;
  onSelectTv: () => void;
  onAddStrip: () => void;
  onAddImage: () => void;
  /** `keyboard`: a draw needs a pointer, so a key press places the default zone. */
  onAddZone: (keyboard: boolean) => void;
  drop?: LibraryDrop;
}

export interface RoomDockProps extends CardSource {
  selectedId: string | null;
  activeHueZoneId: string | null;
  /** Everything selected, when more than one object is. */
  group?: GroupSelection | null;
  /** In the 3D room: where the selected light stands, for the height stick beside it. */
  followSpot?: FollowSpot | null;
  add: DockAdd;
  /** The Hue side of the room, or `null` for a room with no bridge, area, light or zone. */
  hue: PaletteHueArea | null;
  room: RoomSettings;
  onReset: () => void;
  templates?: DockTemplates;
  onSelect: (objectId: string) => void;
  onSelectZone: (zoneId: string) => void;
  /** ✕: back one step — an object to its zone, a zone to the palette. */
  onPopSelection: () => void;
  /** Hands the keys back to the editor, whose root routes every shortcut. */
  onFocusEditor: () => void;
}

type Pending = "first" | "root";

/** The selection in a sentence, for the polite announcement a canvas selection makes. */
function describe(target: CardTarget, config: RoomMapConfig, t: TFunction): string {
  const say = (type: string, name: string) => t("roomMap:dock.selected", { type, name });
  switch (target.kind) {
    case "tv":
      return screenName(config, t);
    case "furniture":
      return say(t("roomMap:inspector.typeFurniture"), furnitureName(target.item, t));
    case "usb":
      return say(t("roomMap:inspector.typeUsb"), t("roomMap:objectPanel.ledLabel", { count: String(target.strip.ledCount) }));
    case "hueChannel":
      return say(t("roomMap:inspector.typeHue"), hueChannelName(target.channel, t));
    case "image":
      return say(t("roomMap:inspector.typeImage"), target.layer.label);
    case "decor":
      return say(t("roomMap:inspector.typeDecor"), decorLightNames(config, t).get(target.light.id) ?? target.light.id);
    case "hueZone":
      return say(t("roomMap:inspector.typeHueZone"), target.zone.name);
  }
}

/** What hangs or is hung at a height of its own, raised and lowered where it is. */
const RAISED = new Set<CardTarget["kind"]>(["hueChannel", "decor", "tv"]);

/**
 * The editor's one panel, floating over the room's foot at a height that never changes: a rail
 * (the objects list, the room's settings) and one slot that shows what can be added or, with
 * something selected, its card. A selection made from the dock by keyboard lands on the
 * card's first field; one made by pointer hands the keys back to the editor; one made on the
 * canvas leaves focus alone and is announced instead.
 */
export function RoomDock(props: RoomDockProps) {
  const { config, zones, selectedId, activeHueZoneId, group = null, followSpot = null, add, onFocusEditor } = props;
  const { t } = useTranslation();
  const dockRef = useRef<HTMLElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const objectsRef = useRef<HTMLButtonElement | null>(null);
  const roomRef = useRef<HTMLButtonElement | null>(null);
  const [objectsOpen, setObjectsOpen] = useState(false);
  const [roomOpen, setRoomOpen] = useState(false);
  const [roomWanted, setRoomWanted] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // An applied template is said once, even when the selection it clears says "" in the same commit.
  const announcing = useRef<string | null>(null);
  const pending = useRef<Pending | null>(null);
  // Whether the last focus anywhere was inside the dock, so a swap that takes the focused control
  // away can give the keys back without touching focus that was elsewhere.
  const focusInDock = useRef(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templatesWanted, setTemplatesWanted] = useState(false);
  const templatesAnchor = useRef<HTMLElement | null>(null);
  const closeTemplates = () => {
    setTemplatesOpen(false);
    props.templates?.onPreview(null);
  };
  const openTemplates = (anchor: HTMLElement | null) => {
    if (templatesOpen) {
      closeTemplates();
      return;
    }
    templatesAnchor.current = anchor;
    setTemplatesWanted(true);
    setTemplatesOpen(true);
  };
  const templatesId = useId();
  const objectsId = useId();
  const roomId = useId();

  const resolved = resolveInspectorTarget(config, selectedId, activeHueZoneId);
  // A zone of another area can stay selected across an area change; its chips would offer this
  // area's lights to it, an assignment the backend refuses.
  const target: InspectorTarget =
    resolved.kind === "hueZone" && !zones.some((zone) => zone.id === resolved.zone.id) ? { kind: "empty" } : resolved;
  const key = target.kind === "empty" ? "palette" : group ? `group:${group.names.length}` : cardKey(target);

  /** Where focus goes once a dock-made selection is up: the card's first field, or the editor. */
  const land = (asked: Pending) => {
    if (asked === "root") {
      onFocusEditor();
      return;
    }
    // The page leaving is inert while it fades; its fields must not take the focus.
    const live = Array.from(contentRef.current?.querySelectorAll<HTMLElement>("[data-dock-first], button, input") ?? []).filter(
      (element) => !element.closest("[inert]"),
    );
    (live.find((element) => element.hasAttribute("data-dock-first")) ?? live[0])?.focus();
  };

  /** Runs a selection the dock asked for and says where focus goes once its card is up. A pick
   *  of what is already selected changes nothing to wait for, so focus lands at once. */
  const fromDock = (event: MouseEvent<HTMLButtonElement>, run: () => void, unchanged = false) => {
    const asked: Pending = event.detail === 0 ? "first" : "root";
    run();
    if (unchanged) land(asked);
    else pending.current = asked;
  };

  // A dock request the selection never answered — an image picker cancelled — must not move focus
  // when the next selection comes from somewhere else.
  useEffect(() => {
    const forget = (event: Event) => {
      const inside = dockRef.current?.contains(event.target as Node) ?? false;
      if (event.type === "focusin") focusInDock.current = inside;
      if (!inside) pending.current = null;
    };
    document.addEventListener("pointerdown", forget, true);
    document.addEventListener("focusin", forget, true);
    return () => {
      document.removeEventListener("pointerdown", forget, true);
      document.removeEventListener("focusin", forget, true);
    };
  }, []);

  const firstRender = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the trigger — a new object of the same kind is a new card, and only that moves focus or speaks
  useLayoutEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const asked = pending.current;
    pending.current = null;
    if (asked !== null) {
      land(asked);
    } else {
      // Duplicate or delete from the card takes the focused button away with it; the keys go
      // back to the editor rather than to nowhere.
      const focused = document.activeElement;
      const lost = !focused || focused === document.body || !focused.isConnected || focused.closest("[inert]") !== null;
      if (lost && focusInDock.current) onFocusEditor();
    }
    setAnnouncement(announcing.current ?? (asked !== null || target.kind === "empty" ? "" : group ? t("roomMap:dock.groupSelected", { count: group.names.length }) : describe(target, config, t)));
  }, [key]);

  const [besideSlot, setBesideSlot] = useState<HTMLElement | null>(null);
  const raised = group === null && target.kind !== "empty" && RAISED.has(target.kind) ? selectedId : null;
  const close = () => {
    props.onPopSelection();
    // ✕ leaves with its card; the keys go back to the editor.
    onFocusEditor();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // A popover's keys arrive through the React tree from its portal; they are the popover's.
    if (event.key !== "Escape" || !event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    onFocusEditor();
  };

  return (
    <BesideContext value={{ id: raised, slot: besideSlot, follow: followSpot, onLeave: onFocusEditor }}>
      {followSpot && <div ref={setBesideSlot} className={styles.beside} data-room-beside="" />}
      <DockFrame
        dockRef={dockRef}
        contentRef={contentRef}
        label={t("roomMap:dock.label")}
        page={group ? "group" : target.kind}
        onKeyDown={onKeyDown}
        rail={
          <div className={styles.rail}>
            <RailButton
              ref={objectsRef}
              label={t("roomMap:dock.objects")}
              icon={<IconObjects />}
              open={objectsOpen}
              controls={objectsOpen ? objectsId : undefined}
              testId="dock-objects"
              onClick={() => setObjectsOpen((open) => !open)}
            />
            <RailButton
              ref={roomRef}
              label={t("roomMap:dock.room")}
              icon={<IconRoom />}
              open={roomOpen}
              lit={confirmReset}
              controls={roomOpen ? roomId : undefined}
              testId="dock-room"
              onReach={() => void loadRoomPanel()}
              onClick={() => {
                setRoomWanted(true);
                setRoomOpen((open) => !open);
              }}
            />
          </div>
        }
        extra={
          <>
            <span className="sr-only" role="status" aria-live="polite">
              {announcement}
            </span>

            <ObjectsPopover
              open={objectsOpen}
              onClose={() => setObjectsOpen(false)}
              anchorRef={objectsRef}
              id={objectsId}
              config={config}
              zones={zones}
              selectedId={selectedId}
              activeHueZoneId={activeHueZoneId}
              onSelect={(objectId, event) =>
                fromDock(
                  event,
                  () => {
                    setObjectsOpen(false);
                    props.onSelect(objectId);
                  },
                  // The object shows over any zone, so dropping the zone changes nothing on screen either.
                  objectId === selectedId,
                )
              }
              onSelectZone={(zoneId, event) =>
                fromDock(
                  event,
                  () => {
                    setObjectsOpen(false);
                    props.onSelectZone(zoneId);
                  },
                  zoneId === activeHueZoneId && selectedId === null,
                )
              }
            />
            {roomWanted && (
              <Suspense fallback={null}>
                <RoomPanel
                  open={roomOpen}
                  onClose={() => setRoomOpen(false)}
                  anchorRef={roomRef}
                  id={roomId}
                  settings={props.room}
                  onReset={() => {
                    setRoomOpen(false);
                    setConfirmReset(true);
                  }}
                  onTemplates={
                    props.templates &&
                    (() => {
                      setRoomOpen(false);
                      openTemplates(roomRef.current);
                    })
                  }
                  onAddImage={(event) =>
                    fromDock(event, () => {
                      setRoomOpen(false);
                      // A cancelled picker selects nothing to land on; the rail keeps focus instead.
                      roomRef.current?.focus();
                      add.onAddImage();
                    })
                  }
                />
              </Suspense>
            )}
            <ConfirmPopover
              open={confirmReset}
              anchorRef={roomRef}
              label={t("roomMap:settings.resetMap")}
              text={t("roomMap:settings.resetMapHint")}
              confirmLabel={t("roomMap:settings.resetConfirm")}
              cancelLabel={t("roomMap:settings.resetCancel")}
              danger
              testId="room-reset-confirm"
              confirmTestId="room-reset-confirm-yes"
              onConfirm={() => {
                setConfirmReset(false);
                props.onReset();
              }}
              onCancel={() => setConfirmReset(false)}
            />
            {props.templates && templatesWanted && (
              <Suspense fallback={null}>
                <TemplatesPopover
                  open={templatesOpen}
                  onClose={closeTemplates}
                  anchorRef={templatesAnchor}
                  id={templatesId}
                  onPreview={props.templates.onPreview}
                  onApply={(template, name) => {
                    setTemplatesOpen(false);
                    props.templates?.onApply(template);
                    const said = t("roomMap:templates.applied", { name });
                    announcing.current = said;
                    setAnnouncement(said);
                    setTimeout(() => {
                      if (announcing.current === said) announcing.current = null;
                    }, 0);
                    onFocusEditor();
                  }}
                />
              </Suspense>
            )}
          </>
        }
      >
        {target.kind === "empty" ? (
          <DockPalette
            screen={add.screen}
            onAddFurniture={(type, event) => fromDock(event, () => add.onAddFurniture(type))}
            onAddTv={(event) => fromDock(event, add.onAddTv)}
            onSelectTv={(event) => fromDock(event, add.onSelectTv)}
            onAddStrip={(event) => fromDock(event, add.onAddStrip)}
            onAddZone={(event) => fromDock(event, () => add.onAddZone(event.detail === 0))}
            onTemplates={props.templates && ((event) => openTemplates(event.currentTarget))}
            templatesOpen={templatesOpen}
            templatesId={templatesId}
            hue={props.hue}
            drop={add.drop}
          />
        ) : (
          <DockCard target={target} group={group} source={props}>
            {(card) => (
              <>
                <CardBar card={card} onClose={close} />
                <Beside card={card} />
              </>
            )}
          </DockCard>
        )}
      </DockFrame>
    </BesideContext>
  );
}

function RailButton({
  ref,
  label,
  icon,
  open,
  lit = open,
  controls,
  testId,
  onReach,
  onClick,
}: {
  ref: Ref<HTMLButtonElement>;
  label: string;
  icon: ReactNode;
  open: boolean;
  /** Marked while something it opened still asks. */
  lit?: boolean;
  controls?: string;
  testId: string;
  /** Pointed at or focused, before any press. */
  onReach?: () => void;
  onClick: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={cx(styles.railButton, (open || lit) && styles.railOpen)}
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-controls={controls}
      data-testid={testId}
      onPointerEnter={onReach}
      onFocus={onReach}
      onClick={onClick}
    >
      {icon}
      <span className={styles.railWord}>{label}</span>
    </button>
  );
}

const BesideContext = createContext<{ id: string | null; slot: HTMLElement | null; follow: FollowSpot | null; onLeave: () => void }>({
  id: null,
  slot: null,
  follow: null,
  onLeave: () => {},
});

/** The height stick, out of the dock and into the room. Through a context, because a card fading out
 *  keeps the props it had: its stick would stand in the room beside the next light's. */
function Beside({ card }: { card: Card }) {
  const { id, slot, follow, onLeave } = useContext(BesideContext);
  const field = card.quick.find((f): f is HeightField => f.kind === "height");
  if (!slot || !follow || !field || field.disabled || card.id !== id) return null;
  return createPortal(<HeightStick id={card.id} field={field} follow={follow} onLeave={onLeave} />, slot);
}
