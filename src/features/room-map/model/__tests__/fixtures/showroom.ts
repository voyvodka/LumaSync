// A shop floor of everything: each type in every model it takes and every structure, so the tests can ask of
// all of them what a template is asked. It was on the template list once, and rooms laid out from it are kept.
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type FurnitureType, type FurnitureVariant, type RoomMapConfig, type RoomStructure } from "@/shared/contracts/roomMap";

import { ROOM_TEMPLATES, type RoomTemplate } from "../../roomTemplates";

function shown(
  type: FurnitureType,
  variant: FurnitureVariant | null,
  x: number,
  y: number,
  width: number,
  height: number,
  rotation = 0,
): FurniturePlacement {
  return {
    id: `show-${type}-${variant ?? "plain"}`,
    type,
    x,
    y,
    width,
    height,
    rotation,
    ...(variant ? { variant } : {}),
  };
}

/** Every structure the room can be built with, on the walls and in the free end past the furniture. */
function showroomStructures(): RoomStructure[] {
  return [
    { id: "show-beam", kind: "beam", x1: 10, y1: 0, x2: 10, y2: 8, width: 0.25, dropMeters: 0.3 },
    { id: "show-column-square", kind: "column", x: 10.9, y: 4.6, width: 0.4, depth: 0.4 },
    { id: "show-column-round", kind: "column", x: 11.6, y: 6.6, width: 0.36, depth: 0.36, shape: "round" },
    { id: "show-window-left", kind: "window", x: 0, y: 4.0, width: 1.2, sillMeters: 0.9, heightMeters: 1.2, curtains: "open" },
    { id: "show-picture", kind: "picture", x: 0, y: 5.8, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 },
    { id: "show-window-back", kind: "window", x: 8.9, y: 8, width: 1.6, sillMeters: 0.8, heightMeters: 1.3 },
    { id: "show-door-back", kind: "door", x: 11.4, y: 8, width: 0.9, heightMeters: 2.05, hinge: "right", swing: "in" },
    { id: "show-door-right", kind: "door", x: 12.5, y: 1.6, width: 0.9, heightMeters: 2.05, hinge: "left", swing: "out" },
    { id: "show-niche", kind: "niche", x: 12.5, y: 4.4, width: 0.8, bottomMeters: 0.5, heightMeters: 1.1, depth: 0.25 },
    { id: "show-light-living", kind: "light", x: 4.1, y: 2.2, fixture: "ceiling" },
    { id: "show-light-dining", kind: "light", x: 1.1, y: 5.05, fixture: "pendant" },
    { id: "show-light-kitchen-1", kind: "light", x: 0.7, y: 7.1, fixture: "spot", kelvin: 3000 },
    { id: "show-light-kitchen-2", kind: "light", x: 1.4, y: 7.1, fixture: "spot", kelvin: 3000 },
    { id: "show-light-kitchen-3", kind: "light", x: 2.1, y: 7.1, fixture: "spot", kelvin: 3000 },
    { id: "show-light-bulb", kind: "light", x: 11.4, y: 3.0, fixture: "bulb", kelvin: 2200 },
  ];
}

/** Every type and every model it takes, in rows facing the TV wall like a shop floor, and every
 *  structure past them. */
function showroom(): RoomMapConfig {
  const s = (type: FurnitureType, variant: FurnitureVariant | null, x: number, y: number, w: number, h: number) => shown(type, variant, x, y, w, h);
  // A piece's front is its plan top: one backed onto the TV wall is turned round to face the room.
  const onTvWall = (type: FurnitureType, variant: FurnitureVariant, x: number, w: number, h: number) => shown(type, variant, x, 0, w, h, 180);
  return {
    ...DEFAULT_ROOM_MAP,
    dimensions: { widthMeters: 12.5, depthMeters: 8, heightMeters: 2.7 },
    structures: showroomStructures(),
    tvAnchor: { x: 3.6, y: 0.12, width: 1.4, height: 0.08 },
    usbStrips: [
      { stripId: "usb-tv", startX: 3.7, startY: 0.1, endX: 4.9, endY: 0.1, ledCount: 60 },
      { stripId: "usb-wall", startX: 12.49, startY: 2.4, endX: 12.49, endY: 3.9, ledCount: 90, mountHeightMeters: 1.2 },
    ],
    // Rugs first, so the plan draws them under what stands near them.
    furniture: [
      s("rug", "rectangle", 5.0, 4.6, 2.0, 1.4),
      s("rug", "round", 7.3, 4.6, 1.4, 1.4),
      onTvWall("storage", "bookshelf", 0.2, 1.0, 0.32),
      onTvWall("storage", "sideboard", 1.4, 1.6, 0.45),
      onTvWall("storage", "tvUnit", 3.3, 2.0, 0.45),
      onTvWall("storage", "dresser", 5.6, 1.0, 0.5),
      onTvWall("storage", "wardrobe", 6.9, 2.0, 0.6),
      onTvWall("storage", "nightstand", 9.2, 0.45, 0.4),
      s("sofa", "straight", 0.3, 1.2, 2.1, 0.9),
      s("sofa", "cornerLeft", 2.8, 1.2, 2.6, 1.6),
      s("sofa", "cornerRight", 5.8, 1.2, 2.6, 1.6),
      s("chair", "dining", 0.3, 3.3, 0.5, 0.5),
      s("chair", "office", 1.1, 3.3, 0.6, 0.6),
      s("chair", "armchair", 2.0, 3.3, 0.85, 0.85),
      s("chair", "bench", 3.2, 3.3, 1.2, 0.4),
      s("chair", "stool", 4.7, 3.3, 0.4, 0.4),
      s("chair", "beanbag", 5.4, 3.3, 0.9, 0.9),
      s("table", "desk", 6.6, 3.3, 1.4, 0.7),
      { ...s("table", "desk", 9.8, 3.3, 1.4, 0.75), id: "show-table-desk-curved", tone: "grey", deskShape: "curved", deskLegs: "lift", deskLegTone: "white", topMeters: 1.05 },
      { ...s("table", "desk", 8.9, 1.2, 1.8, 1.4), id: "show-table-desk-corner", tone: "birch", deskShape: "cornerRight", deskLegs: "drawers" },
      s("table", "coffee", 8.3, 3.3, 1.1, 0.6),
      s("table", "dining", 0.3, 4.6, 1.6, 0.9),
      s("table", "side", 2.2, 4.6, 0.5, 0.5),
      s("bed", null, 3.0, 4.6, 1.6, 2.05),
      s("plant", "topiary", 7.6, 6.2, 0.5, 0.5),
      s("plant", "leafy", 8.3, 6.2, 0.6, 0.6),
      s("plant", "palm", 9.1, 6.2, 0.7, 0.7),
      s("kitchen", "counter", 0.2, 7.38, 2.4, 0.62),
      s("kitchen", "fridge", 2.7, 7.32, 0.7, 0.68),
      s("kitchen", "island", 5.0, 6.6, 1.8, 0.9),
      s("other", null, 7.2, 7.2, 0.6, 0.6),
      s("other", "computer", 8.05, 7.3, 0.22, 0.45),
      s("other", "speaker", 8.45, 7.4, 0.17, 0.2),
      s("other", "monitor", 8.7, 7.4, 0.598, 0.2),
      s("other", "laptop", 7.2, 6.7, 0.33, 0.3),
      s("other", "mirror", 7.7, 6.7, 0.6, 0.05),
      s("other", "wallShelf", 7.7, 6.9, 0.8, 0.22),
      s("other", "radiator", 8.6, 6.9, 0.7, 0.1),
    ],
  };
}

export const SHOWROOM: Pick<RoomTemplate, "id" | "config" | "hueSpots"> = {
  id: "showroom",
  config: () => ({ ...showroom(), laidOut: { template: "showroom" } }),
};

export const EVERY_ROOM = [...ROOM_TEMPLATES, SHOWROOM];
