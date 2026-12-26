import { type RefObject, useMemo, useRef } from "react";

import type { CardTarget } from "@/features/room-view/ui/RoomView3D";
import type { FurnitureVariant, RoomCorner, RoomMapConfig, ScreenKind } from "@/shared/contracts/roomMap";

import { extraAt, type NewPiece, standsOnTop } from "../model/furnitureKinds";
import { type DropRect, dropRect, type LibraryCard, type LibraryDrop } from "../model/libraryDrop";
import { furnitureTile } from "../model/paletteTiles";
import { outsideOutline } from "../model/roomFootprint";
import { screenDropped } from "../model/screenTurned";

/** The room as it is drawn, in 3D or flat, and the marks over it: not the stage, over which the dock and the corner float. */
export const DROP_SURFACE = '[data-testid="room-view-3d"], [data-testid="room-above"], [data-testid="room-flat"]';

export interface LibraryDropArgs {
  rootRef: RefObject<HTMLElement | null>;
  config: RoomMapConfig;
  outline: readonly RoomCorner[];
  targetRef: RefObject<CardTarget | null>;
  onAddFurniture: (type: Extract<LibraryCard, { kind: "furniture" }>["type"], at: { x: number; y: number }, variant?: FurnitureVariant) => void;
  onAddPieces: (pieces: readonly NewPiece[]) => void;
  onAddTv: (at: { x: number; y: number }, kind?: ScreenKind) => void;
  onLanded: () => void;
}

/** Nothing reaches the map, the history or the selection until the drop. */
export function useLibraryDrop(args: LibraryDropArgs): LibraryDrop {
  const latest = useRef(args);
  latest.current = args;

  return useMemo(() => {
    const rectAt = (card: LibraryCard, clientX: number, clientY: number): (DropRect & { rotation?: number }) | null => {
      const { rootRef, config, targetRef } = latest.current;
      const surface = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>(DROP_SURFACE);
      if (!surface || !rootRef.current?.contains(surface)) return null;
      const room = { width: config.dimensions.widthMeters, depth: config.dimensions.depthMeters };
      const floor = targetRef.current?.floorAt(clientX, clientY);
      // The scene sits on the room's middle; the plan counts from its top-left corner.
      if (!floor) return null;
      const at = { x: floor.x + room.width / 2, y: floor.z + room.depth / 2 };
      if (card.kind === "furniture") return dropRect(card, at, room);
      const { x, y, width, height, rotation } = screenDropped(config, card.kind, at);
      return { x, y, width, depth: height, ...(rotation !== undefined && { rotation }) };
    };

    const fits = (rect: DropRect) => !outsideOutline(rect.x + rect.width / 2, rect.y + rect.depth / 2, latest.current.outline);

    /** The card as the piece it puts down: a monitor is one, and not the followed screen, once the room has that. */
    const asPiece = (card: LibraryCard): LibraryCard => (card.kind === "monitor" && latest.current.config.tvAnchor ? { kind: "furniture", type: "other", variant: "monitor" } : card);

    const clear = () => latest.current.targetRef.current?.preview(null);

    return {
      hover(dragged, clientX, clientY) {
        const card = asPiece(dragged);
        const rect = rectAt(card, clientX, clientY);
        if (!rect) {
          clear();
          return false;
        }
        const valid = fits(rect);
        const tile = card.kind === "furniture" ? furnitureTile(card.type, card.variant) : null;
        latest.current.targetRef.current?.preview({
          piece: { ...(card.kind === "furniture" && standsOnTop(card.variant) ? extraAt(card.variant, rect) : { type: tile?.type ?? "other", ...(tile?.piece.variant && { variant: tile.piece.variant }), x: rect.x, y: rect.y, width: rect.width, height: rect.depth, ...(rect.rotation !== undefined && { rotation: rect.rotation }) }), id: "library-drop" },
          model: tile?.model ?? null,
          valid,
        });
        return valid;
      },
      land(dragged, clientX, clientY) {
        const card = asPiece(dragged);
        const rect = rectAt(card, clientX, clientY);
        if (!rect || !fits(rect)) {
          clear();
          return false;
        }
        latest.current.targetRef.current?.settle();
        const spot = { x: rect.x, y: rect.y };
        if (card.kind === "tv") latest.current.onAddTv(spot);
        else if (card.kind !== "furniture") latest.current.onAddTv(spot, card.kind);
        else if (standsOnTop(card.variant)) latest.current.onAddPieces([extraAt(card.variant, rect)]);
        else if (card.variant) latest.current.onAddFurniture(card.type, spot, card.variant);
        else latest.current.onAddFurniture(card.type, spot);
        latest.current.onLanded();
        return true;
      },
      cancel: clear,
    };
  }, []);
}
