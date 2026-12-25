import { useEffect, useMemo, useRef, useState } from "react";

import type { FloorPlan } from "@/features/room-view/ui/aboveView";
import type { ImageLayer } from "@/shared/contracts/roomMap";

import { planRect } from "../model/floorPlan";
import { readRoomMapImage } from "../roomMapFilesApi";

const NONE: readonly FloorPlan[] = [];

async function readPicture(path: string): Promise<HTMLImageElement> {
  const data = await readRoomMapImage(path);
  const type = /\.jpe?g$/i.test(path) ? "image/jpeg" : "image/png";
  const url = URL.createObjectURL(new Blob([data], { type }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    // Decoded, it holds its own pixels.
    URL.revokeObjectURL(url);
  }
}

/** The pictures under the room, read once `wanted`, where they lie on the floor. One that cannot be read is left out. */
export function useFloorPlans(layers: readonly ImageLayer[], wanted: boolean): readonly FloorPlan[] {
  const [pictures, setPictures] = useState<ReadonlyMap<string, HTMLImageElement>>(new Map());
  const paths = JSON.stringify(wanted ? [...new Set(layers.map((layer) => layer.path))].sort() : []);
  const asked = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const now = new Set(JSON.parse(paths) as string[]);
    const before = asked.current;
    asked.current = now;
    // Those no longer wanted go; the rest stay as they were read.
    setPictures((was) => ([...was.keys()].every((path) => now.has(path)) ? was : new Map([...was].filter(([path]) => now.has(path)))));
    for (const path of now) {
      if (before.has(path)) continue;
      readPicture(path).then(
        (picture) => {
          if (asked.current.has(path)) setPictures((was) => new Map(was).set(path, picture));
        },
        (error: unknown) => console.error(`[LumaSync] room map image layer read failed (${path}):`, error),
      );
    }
  }, [paths]);
  useEffect(
    () => () => {
      asked.current = new Set();
    },
    [],
  );
  return useMemo(() => {
    if (layers.length === 0) return NONE;
    return layers.flatMap((layer): FloorPlan[] => {
      const image = pictures.get(layer.path);
      return image ? [{ id: layer.id, image, opacity: (layer.opacity ?? 100) / 100, ...planRect(layer, { width: image.naturalWidth, height: image.naturalHeight }) }] : [];
    });
  }, [layers, pictures]);
}
