import { createContext, type KeyboardEvent, lazy, type MouseEvent, type ReactNode, type Ref, Suspense, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";

import type { FurnitureType, FurnitureVariant, RoomMapConfig, ScreenKind } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";

import { decorLightNames } from "../../model/decorLight";
import type { NewPiece } from "../../model/furnitureKinds";
import { furnitureName } from "../../model/furnitureName";
import { hueChannelName } from "../../model/hueChannelLabel";
import { hueToPlanMetres, resolveHueChannelWorld } from "../../model/hueChannelPosition";
import type { LibraryDrop } from "../../model/libraryDrop";
import { pieceUnder } from "../../model/lightSeat";
import type { PlacedMonitor, PlacedScreen } from "../../model/placeAtWall";
import { type InspectorTarget, resolveInspectorTarget } from "../../model/resolveInspectorTarget";
import { pieceNames } from "../../model/objectList";
import { screenName } from "../../model/screenName";
import { type NewWallItem, wallItemNames } from "../../model/wallItems";
import type { FollowSpot } from "../../state/useStandingSpot";
import type { Card } from "./card";
import { CardBar } from "./CardBar";
import { cardKey, cardLocked, type CardSource, type CardTarget, DockCard, fetchHouseCards, fetchHueCards } from "./DockCard";
import { DockFrame } from "./DockFrame";
import { IconObjects, IconRoom } from "./dockIcons";
import type { DrawerBox } from "./dockGeometry";
import { DockPalette } from "./DockPalette";
import type { GroupSelection } from "./GroupCard";
import type { PaletteHueArea } from "./HueAreaNote";
import styles from "./RoomDock.module.css";
import type { RoomSettings } from "./RoomPanel";

// Each its own chunk, fetched when its button is reached: the room map's has no room for them.
const loadObjects = () => import("./ObjectsPopover");
const ObjectsPopover = lazy(() => loadObjects().then((m) => ({ default: m.ObjectsPopover })));
const loadRoomPanel = () => import("./RoomPanel");
const RoomPanel = lazy(() => loadRoomPanel().then((m) => ({ default: m.RoomPanel })));
// Only what hangs or stands at a height of its own has one.
const HeightStick = lazy(() => import("./HeightStick").then((m) => ({ default: m.HeightStick })));
const TemplatesPopover = lazy(() => import("./TemplatesPopover").then((m) => ({ default: m.TemplatesPopover })));

export interface DockTemplates {
  /** The template to show in the room behind the drawer, or `null` for the room as it is. */
  onPreview: (template: RoomMapConfig | null, drawer?: DrawerBox) => void;
  onMoveOn?: () => void;
  onApply: (template: RoomMapConfig) => void;
  /** A pick would open one more room, and there is no space for it. */
  full: boolean;
}

export interface DockAdd {
  /** The screen the room has, as it is drawn; null without one. */
  screen: ScreenKind | null;
  onAddFurniture: (type: FurnitureType, at?: undefined, variant?: FurnitureVariant) => void;
  onAddPieces: (pieces: readonly NewPiece[]) => void;
  onAddMonitor: (placed: PlacedMonitor | null) => void;
  onAddWallItem: (item: NewWallItem | null) => void;
  onAddTv: () => void;
  onAddScreen: (placed: PlacedScreen) => void;
  onSelectTv: () => void;
  onAddStrip: () => void;
  onAddImage?: () => void;
  /** `keyboard`: a draw needs a pointer, so a key press places the default zone. */
  onAddZone: (keyboard: boolean) => void;
  drop?: LibraryDrop;
}

export interface RoomDockProps extends CardSource {
  selectedId: string | null;
  activeHueZoneId: string | null;
  /** Everything selected, when more than one object is. */
  group?: GroupSelection | null;
  /** Where what is selected stands on screen, for the height stick beside it; null while a template is on show. */
  followSpot?: FollowSpot | null;
  add: DockAdd;
  /** The Hue side of the room, or `null` for a room with no bridge, area, light or zone. */
  hue: PaletteHueArea | null;
  room: RoomSettings;
  templates?: DockTemplates;
  /** `additive`: added to the selection, or taken from it. */
  onSelect: (objectId: string, additive?: boolean) => void;
  onSelectZone: (zoneId: string) => void;
  /** ✕: back one step — an object to its zone, a zone to the palette. */
  onPopSelection: () => void;
  /** Hands the keys back to the editor, whose root routes every shortcut. */
  onFocusEditor: () => void;
}

type Pending = "first" | "root";

/** Focus with nothing live under it: on the page itself, or on what is on its way out. */
function focusLost(): boolean {
  const at = document.activeElement;
  return !at || at === document.body || !at.isConnected || at.closest('[inert], [aria-hidden="true"]') !== null;
}

/** The selection in a sentence, for the polite announcement a canvas selection makes. */
function describe(target: CardTarget, config: RoomMapConfig, t: TFunction): string {
  const say = (type: string, name: string) => t("roomMap:dock.selected", { type, name });
  switch (target.kind) {
    case "tv":
      return screenName(config, t);
    case "furniture":
      // The number tells one monitor from the other.
      return say(t("roomMap:inspector.typeFurniture"), pieceNames(config, t).get(target.item.id) ?? furnitureName(target.item, t));
    case "usb":
      return say(t("roomMap:inspector.typeUsb"), t("roomMap:objectPanel.ledLabel", { count: String(target.strip.ledCount) }));
    case "hueChannel":
      return say(t("roomMap:inspector.typeHue"), hueChannelName(target.channel, t));
    case "image":
      return say(t("roomMap:inspector.typeImage"), target.layer.label);
    case "decor":
      return say(t("roomMap:inspector.typeDecor"), decorLightNames(config, t).get(target.light.id) ?? target.light.id);
    // Named by what it is, unless the user named it.
    case "window":
    case "door":
    case "picture":
      return wallItemNames(config, t).get(target.item.id) ?? target.item.id;
    case "hueZone":
      return say(t("roomMap:inspector.typeHueZone"), target.zone.name);
  }
}

/** What hangs or is hung at a height of its own, raised and lowered where it is. */
const RAISED = new Set<CardTarget["kind"]>(["hueChannel", "decor", "tv", "picture"]);

/** The piece it stands over, for the stick from straight above; none under a picture or a zone. */
function pieceBelow(target: CardTarget, config: RoomMapConfig, t: TFunction): { name: string; at: number } | null {
  const { widthMeters, depthMeters } = config.dimensions;
  const at =
    target.kind === "hueChannel"
      ? hueToPlanMetres(resolveHueChannelWorld(target.channel, config.zones), widthMeters, depthMeters)
      : target.kind === "decor"
        ? target.light
        : target.kind === "tv"
          ? { x: target.tv.x + target.tv.width / 2, y: target.tv.y + target.tv.height / 2 }
          : null;
  const seat = at && pieceUnder(config, at.x, at.y);
  return seat && { name: furnitureName(seat.item, t), at: seat.top };
}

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
  const hasStructures = (config.structures?.length ?? 0) > 0;
  const hasHue = config.hueChannels.length > 0 || zones.length > 0;
  useEffect(() => {
    // A pick asks again, and says so if it fails.
    if (hasHue) fetchHueCards().catch(() => {});
    if (hasStructures) fetchHouseCards().catch(() => {});
  }, [hasHue, hasStructures]);
  const [objectsOpen, setObjectsOpen] = useState(false);
  const [objectsWanted, setObjectsWanted] = useState(false);
  const [roomOpen, setRoomOpen] = useState(false);
  const [roomWanted, setRoomWanted] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const pending = useRef<Pending | null>(null);
  // The button last pressed on the page or in what it opened, until focus is seen to after it.
  const pressed = useRef<{ button: Element; toMore: boolean } | null>(null);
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

  /** What `selector` finds on the page that is staying: the one leaving is inert while it fades, and
   *  its controls must not take the focus. */
  const onPage = (selector: string) =>
    Array.from(contentRef.current?.querySelectorAll<HTMLElement>(selector) ?? []).filter((element) => !element.closest("[inert]"));

  /** Where focus goes once a dock-made selection is up: the card's first field, or the editor. */
  const land = (asked: Pending) => {
    if (asked === "root") {
      onFocusEditor();
      return;
    }
    const live = onPage("[data-dock-first], button, input");
    const first = live.find((element) => element.hasAttribute("data-dock-first")) ?? live[0];
    late.current = first ? null : asked;
    first?.focus();
  };
  // A card still being fetched has no field yet: it takes the focus as it comes.
  const late = useRef<Pending | null>(null);
  const landLate = () => {
    if (late.current) land(late.current);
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
      else pressed.current = null;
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
    pressed.current = null;
    late.current = null;
    if (asked !== null) {
      land(asked);
    } else {
      // Duplicate or delete from the card takes the focused button away with it; the keys go
      // back to the editor rather than to nowhere.
      if (focusInDock.current && focusLost()) onFocusEditor();
    }
    setAnnouncement(asked !== null || target.kind === "empty" ? "" : group ? t("roomMap:dock.groupSelected", { count: group.names.length }) : describe(target, config, t));
  }, [key]);

  // Unlock, Lock, "Straighten" or the stick's stop goes with its own press, on a card that stays. Each
  // render, since what takes a button away is whatever the press changed.
  useLayoutEffect(() => {
    const press = pressed.current;
    if (!press || (press.button.isConnected && press.button.closest("[inert]") === null)) return;
    pressed.current = null;
    if (!focusLost()) return;
    const more = press.toMore && onPage("[data-dock-more]")[0];
    if (more) more.focus();
    else onFocusEditor();
  });
  const onPageClick = (event: MouseEvent<HTMLElement>) => {
    const button = (event.target as Element).closest("button");
    // From the keyboard, or out of the open sheet, the keys stay with the card; a pointer's press on
    // the bar or the stick gives them back to the room.
    pressed.current = button && { button, toMore: event.detail === 0 || button.closest('[role="dialog"]') !== null };
  };

  const locked = target.kind !== "empty" && group === null && cardLocked(target);
  const lockSeen = useRef({ key, locked });
  useLayoutEffect(() => {
    const before = lockSeen.current;
    lockSeen.current = { key, locked };
    if (before.key === key && before.locked !== locked) setAnnouncement(locked ? t("roomMap:dock.locked") : t("roomMap:dock.unlocked"));
  }, [key, locked, t]);

  const [besideSlot, setBesideSlot] = useState<HTMLElement | null>(null);
  const raised = group !== null || target.kind === "empty" ? null : target.kind === "hueZone" ? `zone-${target.zone.id}` : RAISED.has(target.kind) ? selectedId : null;
  const below = useMemo(() => (raised === null || target.kind === "empty" || !followSpot ? null : pieceBelow(target, config, t)), [raised, target, config, t, followSpot]);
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
    <BesideContext value={{ id: raised, slot: besideSlot, ceiling: config.dimensions.heightMeters, follow: followSpot, below, onLeave: onFocusEditor }}>
      {/* In the flat picture too: taken away with the 3D room, it took the stick's focus before the stick could hand it on. */}
      <div ref={setBesideSlot} className={styles.beside} data-room-beside="" />
      <DockFrame
        dockRef={dockRef}
        contentRef={contentRef}
        label={t("roomMap:dock.label")}
        page={group ? "group" : target.kind}
        onKeyDown={onKeyDown}
        onPageFocus={() => {
          focusInDock.current = true;
        }}
        onPageClick={onPageClick}
        rail={
          <div className={styles.rail}>
            <RailButton
              ref={objectsRef}
              label={t("roomMap:dock.objects")}
              icon={<IconObjects />}
              open={objectsOpen}
              controls={objectsOpen ? objectsId : undefined}
              testId="dock-objects"
              onReach={() => void loadObjects()}
              onClick={() => {
                setObjectsWanted(true);
                setObjectsOpen((open) => !open);
              }}
            />
            <RailButton
              ref={roomRef}
              label={t("roomMap:dock.room")}
              icon={<IconRoom />}
              open={roomOpen}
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

            {objectsWanted && (
              <Suspense fallback={null}>
                <ObjectsPopover
                  open={objectsOpen}
                  onClose={() => setObjectsOpen(false)}
                  anchorRef={objectsRef}
                  id={objectsId}
                  config={config}
                  zones={zones}
                  selectedId={selectedId}
                  group={group?.ids}
                  activeHueZoneId={activeHueZoneId}
                  // The list stays, for the next one.
                  onAdd={(objectId) => props.onSelect(objectId, true)}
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
              </Suspense>
            )}
            {roomWanted && (
              <Suspense fallback={null}>
                <RoomPanel
                  open={roomOpen}
                  onClose={() => setRoomOpen(false)}
                  anchorRef={roomRef}
                  id={roomId}
                  settings={{
                    ...props.room,
                    onCopy: () => {
                      props.room.onCopy();
                      // The panel goes with the press; the keys are the new room's.
                      onFocusEditor();
                    },
                  }}
                  onTemplates={
                    props.templates &&
                    (() => {
                      setRoomOpen(false);
                      openTemplates(roomRef.current);
                    })
                  }
                  onAddImage={
                    add.onAddImage &&
                    ((event) =>
                      fromDock(event, () => {
                        setRoomOpen(false);
                        // A cancelled picker selects nothing to land on; the rail keeps focus instead.
                        roomRef.current?.focus();
                        add.onAddImage?.();
                      }))
                  }
                />
              </Suspense>
            )}
            {props.templates && templatesWanted && (
              <Suspense fallback={null}>
                <TemplatesPopover
                  open={templatesOpen}
                  onClose={closeTemplates}
                  anchorRef={templatesAnchor}
                  id={templatesId}
                  onPreview={props.templates.onPreview}
                  onMoveOn={props.templates.onMoveOn}
                  full={props.templates.full}
                  onApply={(template) => {
                    setTemplatesOpen(false);
                    props.templates?.onApply(template);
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
            config={config}
            onAddPieces={(pieces, event) => fromDock(event, () => add.onAddPieces(pieces))}
            onAddMonitor={(placed, event) => fromDock(event, () => add.onAddMonitor(placed), placed === null)}
            onFollowMonitor={(id, event) => fromDock(event, () => props.actions.onFollowMonitor(id))}
            onAddWallItem={(item, event) => fromDock(event, () => add.onAddWallItem(item), item === null)}
            onAddFurniture={(type, event, variant) => fromDock(event, () => add.onAddFurniture(type, undefined, variant))}
            onAddTv={(event) => fromDock(event, add.onAddTv)}
            onAddScreen={(placed, event) => fromDock(event, () => add.onAddScreen(placed))}
            onSelectTv={(event) => fromDock(event, add.onSelectTv)}
            onAddStrip={(event) => fromDock(event, add.onAddStrip)}
            onAddZone={(event) => fromDock(event, () => add.onAddZone(event.detail === 0))}
            onTemplates={props.templates && ((event) => openTemplates(event.currentTarget))}
            templatesOpen={templatesOpen}
            templatesId={templatesId}
            hue={props.hue}
            drop={add.drop}
            room={props.room}
          />
        ) : (
          <DockCard target={target} group={group} source={props}>
            {(card) => (
              <>
                <CardBar card={card} onClose={close} />
                <Beside card={card} />
                <Arrival onArrive={landLate} />
              </>
            )}
          </DockCard>
        )}
      </DockFrame>
    </BesideContext>
  );
}

function Arrival({ onArrive }: { onArrive: () => void }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the card's arrival is the trigger
  useLayoutEffect(onArrive, []);
  return null;
}

function RailButton({
  ref,
  label,
  icon,
  open,
  controls,
  testId,
  onReach,
  onClick,
}: {
  ref: Ref<HTMLButtonElement>;
  label: string;
  icon: ReactNode;
  open: boolean;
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
      className={cx(styles.railButton, open && styles.railOpen)}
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

const BesideContext = createContext<{ id: string | null; slot: HTMLElement | null; ceiling: number; follow: FollowSpot | null; below: { name: string; at: number } | null; onLeave: () => void }>({
  id: null,
  slot: null,
  ceiling: 1,
  follow: null,
  below: null,
  onLeave: () => {},
});

/** The height stick, out of the dock and into the room. Through a context, because a card fading out
 *  keeps the props it had: its stick would stand in the room beside the next light's. */
function Beside({ card }: { card: Card }) {
  const { id, slot, ceiling, follow, below, onLeave } = useContext(BesideContext);
  const field = card.stick;
  if (!slot || !follow || !field || card.id !== id) return null;
  // The stop beside it may be that very piece.
  const under = below && field.stop && Math.abs(field.stop.at - below.at) < 0.02 ? null : below;
  return createPortal(
    <Suspense fallback={null}>
      <HeightStick id={card.id} field={field} ceiling={ceiling} follow={follow} under={under} onLeave={onLeave} />
    </Suspense>,
    slot,
  );
}
