import { lazy, type MouseEvent, Suspense, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { FurnitureType, FurnitureVariant, RoomMapConfig, ScreenKind } from "@/shared/contracts/roomMap";
import { cx } from "@/shared/lib/cx";
import { IconPlus } from "@/shared/ui/icons";

import type { NewPiece } from "../../model/furnitureKinds";
import type { LibraryDrop } from "../../model/libraryDrop";
import type { PlacedMonitor, PlacedScreen } from "../../model/placeAtWall";
import type { NewWallItem } from "../../model/wallItems";
import type { UnplacedLight } from "../../state/useLightPlacing";
import { usePaletteKeys } from "../../state/usePaletteKeys";
import { IconTemplates } from "./dockIcons";
import styles from "./DockPalette.module.css";
import { HueAreaNote, type PaletteHueArea } from "./HueAreaNote";
import { type RoomSize, RoomSizeFields } from "./RoomSizeFields";

type Press = (event: MouseEvent<HTMLButtonElement>) => void;

// Its own chunk, fetched when Add is reached: the room map's chunk has no room for the drawer and its drag.
const loadLibrary = () => import("./LibraryPopover");
const LibraryPopover = lazy(() => loadLibrary().then((m) => ({ default: m.LibraryPopover })));

export interface DockPaletteProps {
  /** What the library places a computer and speakers by. */
  config: RoomMapConfig;
  screen: ScreenKind | null;
  onAddMonitor: (placed: PlacedMonitor | null, event: MouseEvent<HTMLButtonElement>) => void;
  onFollowMonitor: (furnitureId: string, event: MouseEvent<HTMLButtonElement>) => void;
  onAddWallItem: (item: NewWallItem | null, event: MouseEvent<HTMLButtonElement>) => void;
  onAddHouseLamp?: Press;
  onAddPieces: (pieces: readonly NewPiece[], event: MouseEvent<HTMLButtonElement>) => void;
  onAddFurniture: (type: FurnitureType, event: MouseEvent<HTMLButtonElement>, variant?: FurnitureVariant) => void;
  onAddTv: Press;
  onAddScreen: (placed: PlacedScreen, event: MouseEvent<HTMLButtonElement>) => void;
  /** The TV card once there is a TV: it takes you to the one there is. */
  onSelectTv: Press;
  onAddStrip: Press;
  unplaced?: readonly UnplacedLight[];
  onAddLight?: (id: string, event: MouseEvent<HTMLButtonElement>) => void;
  onAddZone: Press;
  onAddImage?: Press;
  /** Opens the room templates, where the editor offers them. */
  onTemplates?: Press;
  templatesOpen?: boolean;
  templatesId?: string;
  hue: PaletteHueArea | null;
  drop?: LibraryDrop;
  room: RoomSize;
}

export function DockPalette({ config, screen, onAddWallItem, onAddHouseLamp, onAddPieces, onAddMonitor, onFollowMonitor, onAddFurniture, onAddTv, onAddScreen, onSelectTv, onAddStrip, unplaced, onAddLight, onAddZone, onAddImage, onTemplates, templatesOpen = false, templatesId, hue, drop, room }: DockPaletteProps) {
  const { t } = useTranslation();
  const addRef = useRef<HTMLButtonElement | null>(null);
  const noteRef = useRef<HTMLSpanElement | null>(null);
  const libraryId = useId();
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(false);
  const { tileProps } = usePaletteKeys([["add", ...(onTemplates ? ["templates"] : [])]]);
  const closing =
    <A extends unknown[]>(run: (...args: A) => void) =>
    (...args: A) => {
      setOpen(false);
      run(...args);
    };

  return (
    <div className={styles.palette}>
      <div className={styles.actions} role="toolbar" aria-label={t("roomMap:palette.label")}>
        <button
          type="button"
          ref={(element) => {
            addRef.current = element;
            tileProps("add").ref(element);
          }}
          tabIndex={tileProps("add").tabIndex}
          onKeyDown={tileProps("add").onKeyDown}
          onFocus={tileProps("add").onFocus}
          className={cx(styles.action, styles.add, open && styles.open)}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-controls={open ? libraryId : undefined}
          data-testid="palette-add"
          onPointerEnter={() => void loadLibrary()}
          onFocusCapture={() => void loadLibrary()}
          onClick={() => {
            setWanted(true);
            setOpen((was) => !was);
          }}
        >
          <span className={styles.glyph} aria-hidden="true">
            <IconPlus />
          </span>
          {t("roomMap:dock.add")}
        </button>
        {onTemplates && (
          <button
            type="button"
            {...tileProps("templates")}
            className={cx(styles.action, templatesOpen && styles.open)}
            aria-expanded={templatesOpen}
            aria-haspopup="dialog"
            aria-controls={templatesOpen ? templatesId : undefined}
            title={t("roomMap:palette.templatesHint")}
            data-testid="palette-templates"
            onClick={onTemplates}
          >
            <span className={styles.glyph} aria-hidden="true">
              <IconTemplates />
            </span>
            {t("roomMap:palette.templates")}
          </button>
        )}
      </div>
      <RoomSizeFields room={room} />
      {hue && (
        <span className={styles.note}>
          <HueAreaNote hue={hue} noteRef={noteRef} />
        </span>
      )}
      {wanted && (
        <Suspense fallback={null}>
          <LibraryPopover
            open={open}
            onClose={() => setOpen(false)}
            anchorRef={addRef}
            id={libraryId}
            config={config}
            screen={screen}
            onAddMonitor={closing(onAddMonitor)}
            onFollowMonitor={closing(onFollowMonitor)}
            onAddWallItem={closing(onAddWallItem)}
            onAddHouseLamp={onAddHouseLamp && closing(onAddHouseLamp)}
            onAddPieces={closing(onAddPieces)}
            hue={hue}
            drop={drop}
            onAddFurniture={closing(onAddFurniture)}
            onAddTv={closing(onAddTv)}
            onAddScreen={closing(onAddScreen)}
            onSelectTv={closing(onSelectTv)}
            onAddStrip={closing(onAddStrip)}
            unplaced={unplaced}
            onAddLight={onAddLight && closing(onAddLight)}
            onAddZone={closing(onAddZone)}
            onAddImage={
              onAddImage &&
              ((event) => {
                setOpen(false);
                // A cancelled picker selects nothing to land on.
                addRef.current?.focus();
                onAddImage(event);
              })
            }
          />
        </Suspense>
      )}
    </div>
  );
}
