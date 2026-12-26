import { useCallback, useEffect, useState } from "react";
import {
  ROOM_MAP_BACKGROUND_ERROR,
  type RoomMapBackgroundErrorCode,
} from "@/shared/contracts/roomMap";
import { imageLabel } from "../model/imageLabel";
import { imageLayerObjectId } from "../model/objectId";
import { copyBackgroundImage } from "../roomMapApi";
import { pickRoomMapImage } from "../roomMapFilesApi";
import { parseCommandError } from "@/shared/contracts/status";
import type { RoomMapPatch } from "./roomMapReducer";
import type { ApplyOptions } from "./useRoomMapState";

export interface UseRoomMapImageLayersArgs {
  apply: (patch: RoomMapPatch, options?: ApplyOptions) => void;
  select: (objectId: string | null) => void;
  /** Counts up as another room opens. */
  roomSeq: number;
}

export interface UseRoomMapImageLayersReturn {
  handleAddImage: () => Promise<void>;
  /** Set when the last import attempt failed; cleared when a new one starts or another room opens. */
  imageError: string | null;
  /** The coded reason for `imageError`, when the backend gave one the UI words differently. */
  imageErrorCode: RoomMapBackgroundErrorCode | null;
}

/** Background image layer import; the inspector patches the rest. */
export function useRoomMapImageLayers({
  apply,
  select,
  roomSeq,
}: UseRoomMapImageLayersArgs): UseRoomMapImageLayersReturn {
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageErrorCode, setImageErrorCode] = useState<RoomMapBackgroundErrorCode | null>(null);

  const clear = useCallback(() => {
    setImageError(null);
    setImageErrorCode(null);
  }, []);
  // What failed was an image for the room left.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another room is the trigger.
  useEffect(clear, [roomSeq]);

  const handleAddImage = useCallback(async () => {
    clear();
    try {
      const selected = await pickRoomMapImage();
      if (selected && typeof selected === "string") {
        const destPath = await copyBackgroundImage(selected);
        const id = crypto.randomUUID();
        // The copy's own name is a random id.
        const newLayer = { id, path: destPath, label: imageLabel(selected), offsetX: 0, offsetY: 0, scale: 1 };
        // The dialog was open for as long as the user liked; read the map as it is now.
        apply((cfg) => ({ imageLayers: [...cfg.imageLayers, newLayer] }));
        select(imageLayerObjectId(id));
      }
    } catch (err) {
      const parsed = parseCommandError(err);
      console.error(`[LumaSync] Room map image import failed: ${parsed.message}`);
      setImageError(parsed.message);
      setImageErrorCode(parsed.code === ROOM_MAP_BACKGROUND_ERROR.TOO_LARGE ? parsed.code : null);
    }
  }, [apply, select, clear]);

  return {
    handleAddImage,
    imageError,
    imageErrorCode,
  };
}
