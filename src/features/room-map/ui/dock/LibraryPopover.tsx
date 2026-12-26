import { type MouseEvent, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { type FurnitureModel, furnitureColours } from "@/features/room-view/model/furnitureModel";
import { type FurnitureType, type FurnitureVariant, type RoomMapConfig, SCREEN_ASPECTS, SCREEN_KINDS, type ScreenKind } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { formatNumber } from "@/shared/lib/formatNumber";
import { IconCheck, IconImage } from "@/shared/ui/icons";
import { Popover } from "@/shared/ui/Popover/Popover";
import { Segmented } from "@/shared/ui/Segmented/Segmented";

import { EXTRAS, isExtra, type NewPiece } from "../../model/furnitureKinds";
import type { LibraryCard, LibraryDrop } from "../../model/libraryDrop";
import { furnitureName } from "../../model/furnitureName";
import { furnitureTile } from "../../model/paletteTiles";
import { monitorToFollow } from "../../model/followedScreen";
import { type PlacedMonitor, type PlacedScreen, placeAtWall, placeDesk, placeMonitor, placeScreen, screenAs } from "../../model/placeAtWall";
import { placeComputer, placeLaptop, placeDoor, placePicture, placeSpeakers, placeWindow } from "../../model/placeExtras";
import { screenKindName } from "../../model/screenName";
import { type NewWallItem, WALL_ITEM_LABEL, type WallItem } from "../../model/wallItems";
import { TYPE_DOT_COLOR } from "../../model/zoneColor";
import { useCardDrag } from "../../state/useCardDrag";
import type { UnplacedLight } from "../../state/useLightPlacing";
import { usePaletteKeys } from "../../state/usePaletteKeys";
import { DecorGlyph } from "../objects/DecorGlyph";
import { FurnitureGlyph } from "../objects/FurnitureGlyph";
import { LampGlyph } from "../objects/LampGlyph";
import { PictureGlyph } from "../objects/PictureGlyph";
import { DoorGlyph, WindowGlyph } from "../objects/WallGlyphs";
import { ScreenGlyph } from "../objects/ScreenGlyph";
import { HueAreaNote, type PaletteHueArea } from "./HueAreaNote";
import styles from "./LibraryPopover.module.css";

type Press = (event: MouseEvent<HTMLButtonElement>) => void;

export const LIBRARY_TABS = { FURNITURE: "furniture", LIGHT: "light" } as const;
export type LibraryTab = (typeof LIBRARY_TABS)[keyof typeof LIBRARY_TABS];

const COLUMNS = 5;

// For the session: the drawer opens on the shelf it was last left on.
let lastTab: LibraryTab = LIBRARY_TABS.FURNITURE;

export interface LibraryPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  id: string;
  config: RoomMapConfig;
  /** One more monitor in a room with a screen; null where its desk has no place for one. */
  onAddMonitor: (placed: PlacedMonitor | null, event: MouseEvent<HTMLButtonElement>) => void;
  /** The monitor there is in a room whose lights follow none. */
  onFollowMonitor: (furnitureId: string, event: MouseEvent<HTMLButtonElement>) => void;
  onAddWallItem: (item: NewWallItem | null, event: MouseEvent<HTMLButtonElement>) => void;
  /** A floor lamp of the house's own, which LumaSync does not drive. */
  onAddHouseLamp?: Press;
  onAddPieces: (pieces: readonly NewPiece[], event: MouseEvent<HTMLButtonElement>) => void;
  /** The screen the room has, as it is drawn; null without one. */
  screen: ScreenKind | null;
  onAddFurniture: (type: FurnitureType, event: MouseEvent<HTMLButtonElement>, variant?: FurnitureVariant) => void;
  onAddTv: Press;
  onAddScreen: (placed: PlacedScreen, event: MouseEvent<HTMLButtonElement>) => void;
  onSelectTv: Press;
  onAddStrip: Press;
  /** The user's lights that are nowhere in the room yet. */
  unplaced?: readonly UnplacedLight[];
  onAddLight?: (id: string, event: MouseEvent<HTMLButtonElement>) => void;
  onAddZone: Press;
  /** A picture of the floor plan to lay under the room; absent where nothing would show it. */
  onAddImage?: Press;
  hue: PaletteHueArea | null;
  /** Where a card dragged out of the drawer lands; without it the cards only click. */
  drop?: LibraryDrop;
}

interface Card {
  id: string;
  name: string;
  label: string;
  title?: string;
  glyph: ReactNode;
  disabled?: boolean;
  /** What a drag of this card carries, for the cards that can be placed by hand. */
  drag?: LibraryCard;
  onClick: Press;
}

export function LibraryPopover({ open, onClose, anchorRef, id, config, screen, onAddWallItem, onAddHouseLamp, onAddPieces, onAddMonitor, onFollowMonitor, onAddFurniture, onAddTv, onAddScreen, onSelectTv, onAddStrip, unplaced = [], onAddLight, onAddZone, onAddImage, hue, drop }: LibraryPopoverProps) {
  const { t } = useTranslation();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const noteRef = useRef<HTMLSpanElement | null>(null);
  const [shown, setTabState] = useState<LibraryTab>(lastTab);
  // The shelf the drawer opens on is there at once; only a change of shelf fades one in.
  const [switched, setSwitched] = useState(false);
  const setTab = (next: LibraryTab) => {
    if (next !== shown) setSwitched(true);
    lastTab = next;
    setTabState(next);
  };
  const zoneReady = hue?.state.kind === "ready";
  const drag = useCardDrag(drop, { onStart: onClose, onAbandon: () => anchorRef.current?.focus({ preventScroll: true }) });

  // A room has one TV, and a screen the lights follow is made it, where it stands; a locked one stays. A monitor is
  // always one more: the first is the screen they follow, the next stand beside it.
  const screenCard = (kind: ScreenKind): Card => {
    const name = screenKindName(kind, t);
    const card = { id: kind, name, glyph: <ScreenTile kind={kind} placed={kind === SCREEN_KINDS.TV && screen === kind} /> };
    const there = screen === null && kind === SCREEN_KINDS.MONITOR ? monitorToFollow(config) : undefined;
    // Another one would go through it, and the lights go by a screen that is not there.
    if (there !== undefined) return { ...card, label: t("roomMap:inspector.followScreen"), onClick: (event) => onFollowMonitor(there, event) };
    if (screen === null) {
      return {
        ...card,
        label: t("roomMap:palette.add", { name }),
        drag: { kind },
        onClick: (event) => {
          const placed = placeScreen(config, kind);
          if (placed) onAddScreen(placed, event);
          else onAddTv(event);
        },
      };
    }
    if (kind === SCREEN_KINDS.MONITOR) return { ...card, label: t("roomMap:palette.add", { name }), drag: { kind }, onClick: (event) => onAddMonitor(placeMonitor(config), event) };
    if (screen === kind || config.tvAnchor?.locked) {
      return { ...card, label: t(screen === SCREEN_KINDS.MONITOR ? "roomMap:palette.selectMonitor" : "roomMap:palette.selectTv"), onClick: onSelectTv };
    }
    return {
      ...card,
      label: t("roomMap:palette.makeTv"),
      onClick: (event) => {
        const changed = screenAs(config, kind);
        if (changed) onAddScreen({ screen: changed }, event);
      },
    };
  };
  const furnitureCard = (type: FurnitureType, variant?: FurnitureVariant, place?: () => readonly NewPiece[] | null): Card => {
    const { piece, model: read } = furnitureTile(type, variant);
    // With a keyboard on it, or a desk's bare top was a cupboard's.
    const model: FurnitureModel = variant === "desk" ? { kind: "desk", screenX: 0 } : read;
    const name = furnitureName(piece, t);
    // To the centimetre where a tenth would say little of the piece.
    const places = variant ? 2 : 1;
    return {
      id: variant && !isExtra(variant) ? `${type}-${variant}` : (variant ?? type),
      name,
      label: t("roomMap:palette.add", { name }),
      title: t("roomMap:palette.size", { name, width: formatNumber(piece.width, places), depth: formatNumber(piece.height, places) }),
      glyph: <FurnitureGlyph model={model} colours={furnitureColours(piece, model)} width={piece.width} depth={piece.height} fit />,
      // Speakers are placed as a pair, which a drag of one is not.
      drag: variant === "speaker" ? undefined : { kind: "furniture", type, ...(variant ? { variant } : {}) },
      onClick: (event) => {
        const placed = place?.();
        if (placed) onAddPieces(placed, event);
        else if (variant) onAddFurniture(type, event, variant);
        else onAddFurniture(type, event);
      },
    };
  };
  // Its back to a wall; with no free stretch of one, on the free floor as any other piece.
  const wallCard = (type: FurnitureType, variant?: FurnitureVariant) =>
    furnitureCard(type, variant, () => {
      const placed = variant === "desk" ? placeDesk(config) : placeAtWall(config, type, variant);
      return placed && [placed];
    });
  const onWall = (id: WallItem["kind"], glyph: ReactNode, place: (room: RoomMapConfig) => NewWallItem | null): Card => {
    const name = t(WALL_ITEM_LABEL[id]);
    return { id, name, label: t("roomMap:palette.add", { name }), glyph, onClick: (event) => onAddWallItem(place(config), event) };
  };
  const houseLamp = (onClick: Press): Card => {
    const name = t("roomMap:view.family.floorLamp");
    return { id: "houseLamp", name, label: t("roomMap:palette.add", { name }), title: `${name} · ${t("roomMap:inspector.decorNotDriven")}`, glyph: <DecorGlyph size={30} />, onClick };
  };
  const cards: Card[] =
    shown === LIBRARY_TABS.FURNITURE
      ? [
          screenCard(SCREEN_KINDS.TV),
          screenCard(SCREEN_KINDS.MONITOR),
          furnitureCard("sofa"),
          furnitureCard("table"),
          wallCard("table", "desk"),
          furnitureCard("chair"),
          wallCard("bed"),
          wallCard("storage"),
          wallCard("storage", "bookshelf"),
          furnitureCard("plant"),
          furnitureCard("rug"),
          wallCard("kitchen"),
          ...EXTRAS.map((variant) =>
            variant === "speaker" || variant === "computer" || variant === "laptop"
              ? furnitureCard("other", variant, () => (variant === "speaker" ? placeSpeakers(config) : [variant === "laptop" ? placeLaptop(config) : placeComputer(config)]))
              : wallCard("other", variant),
          ),
          ...(onAddHouseLamp ? [houseLamp(onAddHouseLamp)] : []),
          onWall("picture", <PictureGlyph />, placePicture),
          onWall("window", <WindowGlyph />, placeWindow),
          onWall("door", <DoorGlyph />, placeDoor),
          furnitureCard("other"),
          ...(onAddImage
            ? [{ id: "plan", name: t("roomMap:palette.plan"), label: t("roomMap:palette.add", { name: t("roomMap:palette.plan") }), glyph: <span className={styles.plan}><IconImage /></span>, onClick: onAddImage }]
            : []),
        ]
      : [
          ...(onAddLight
            ? unplaced.map(({ id: light, name, look }) => ({ id: `light-${light}`, name, label: t("roomMap:palette.add", { name }), glyph: <LampGlyph look={look} />, onClick: (event: MouseEvent<HTMLButtonElement>) => onAddLight(light, event) }))
            : []),
          {
            id: "strip",
            name: t("roomMap:palette.strip"),
            label: t("roomMap:palette.add", { name: t("roomMap:palette.strip") }),
            glyph: <StripGlyph />,
            onClick: onAddStrip,
          },
          ...(hue
            ? [
                {
                  id: "zone",
                  name: t("roomMap:palette.zone"),
                  label: t("roomMap:palette.addZone"),
                  glyph: <ZoneGlyph />,
                  disabled: !zoneReady,
                  // With no area to put it in, the press goes to the way to get one.
                  onClick: zoneReady ? onAddZone : () => noteRef.current?.querySelector("button")?.focus(),
                },
              ]
            : []),
        ];
  const rows = Array.from({ length: Math.ceil(cards.length / COLUMNS) }, (_, r) => cards.slice(r * COLUMNS, (r + 1) * COLUMNS).map((card) => card.id));
  const { tileProps } = usePaletteKeys(rows);

  // Opening lands on the shelf's tab, so the arrows pick a shelf and Tab reaches its cards.
  useEffect(() => {
    if (open) bodyRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    else setSwitched(false);
  }, [open]);

  const tabs = [
    { value: LIBRARY_TABS.FURNITURE, label: t("roomMap:library.furniture"), testId: "library-tab-furniture" },
    { value: LIBRARY_TABS.LIGHT, label: t("roomMap:library.light"), testId: "library-tab-light" },
  ];

  return (
    <Popover open={open} onClose={onClose} anchorRef={anchorRef} side="above" width={520} id={id} label={t("roomMap:library.label")} role="dialog">
      <div
        ref={bodyRef}
        className={styles.body}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          if (!open || (next && (bodyRef.current?.contains(next) || anchorRef.current?.contains(next)))) return;
          // Tabbing past either end leaves the page for the popover's portal: close, and go home.
          onClose();
          if (!next) anchorRef.current?.focus();
        }}
      >
        <Segmented className={styles.tabs} itemClassName={styles.tab} ariaLabel={t("roomMap:library.shelves")} value={shown} onChange={setTab} options={tabs} />
        <div key={shown} className={styles.grid} data-switched={switched || undefined} data-testid="library-cards">
          {cards.map((card) => (
            <button
              key={card.id}
              type="button"
              {...tileProps(card.id)}
              className={cx(styles.card, card.disabled && styles.unavailable, drop && card.drag && styles.draggable)}
              aria-label={card.label}
              aria-disabled={card.disabled || undefined}
              title={card.title ?? card.label}
              data-testid={`palette-${card.id}`}
              onPointerDown={card.drag && drag.onPointerDown(card.drag)}
              onClick={card.onClick}
            >
              <span className={styles.glyph} aria-hidden="true">
                {card.glyph}
              </span>
              <span className={styles.name}>{card.name}</span>
            </button>
          ))}
          {shown === LIBRARY_TABS.LIGHT && hue && !zoneReady && <HueAreaNote hue={hue} noteRef={noteRef} />}
        </div>
      </div>
    </Popover>
  );
}

/** What each kind of screen stands on in the room, and its own width, in metres. */
const SCREEN_TILE = {
  tv: { type: "storage", model: { kind: "tvUnit" }, width: 1.6, depth: 0.45, screen: 1.15, turn: 180 },
  monitor: { type: "table", model: { kind: "desk", screenX: 0 }, width: 1.2, depth: 0.7, screen: 0.7, turn: 0 },
} as const satisfies Record<ScreenKind, { type: FurnitureType; model: FurnitureModel; width: number; depth: number; screen: number; turn: number }>;

/** The screen from above on what it stands on, as the flat picture draws the two: alone, a panel three
 *  centimetres deep was a line on the card. */
function ScreenTile({ kind, placed }: { kind: ScreenKind; placed: boolean }) {
  const { type, model, width, depth, screen, turn } = SCREEN_TILE[kind];
  const frame = { w: width * 1.08, h: (width * 1.08 * 36) / 56 };
  const [x, y] = [(frame.w - width) / 2, (frame.h - depth) / 2];
  const colours = furnitureColours({ id: kind, type, x: 0, y: 0, width, height: depth }, model);
  return (
    <span className={styles.drawn}>
      <svg viewBox={`0 0 ${frame.w} ${frame.h}`} width="56" height="36">
        <g transform={`rotate(${turn} ${frame.w / 2} ${frame.h / 2})`}>
          <svg x={x} y={y} width={width} height={depth}>
            <FurnitureGlyph model={model} colours={colours} width={width} depth={depth} />
          </svg>
        </g>
        <svg x={(frame.w - screen) / 2} y={y + 0.08} width={screen} height={0.08} overflow="visible">
          <ScreenGlyph width={screen} depth={0.08} kind={kind} aspect={SCREEN_ASPECTS.R16_9} />
        </svg>
      </svg>
      {placed && (
        <span className={styles.badge}>
          <IconCheck />
        </span>
      )}
    </span>
  );
}

function StripGlyph() {
  return (
    <svg viewBox="0 0 56 36" width="56" height="36" fill="none" style={{ color: TYPE_DOT_COLOR.usb }}>
      <path d="M5 18h46" stroke="currentColor" strokeOpacity="0.35" strokeWidth="4" strokeLinecap="round" />
      {[8, 15, 22, 29, 36, 43, 50].map((cx) => (
        <circle key={cx} cx={cx - 1} cy="18" r="1.8" fill="currentColor" />
      ))}
    </svg>
  );
}

function ZoneGlyph() {
  return (
    <svg viewBox="0 0 56 36" width="56" height="36" fill="none" style={{ color: "var(--lm-zone-1)" }}>
      <circle cx="28" cy="18" r="14" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" />
      <circle cx="28" cy="18" r="3" fill="currentColor" />
    </svg>
  );
}
