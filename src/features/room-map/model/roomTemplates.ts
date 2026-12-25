import type { TranslationKey } from "@/features/i18n/catalogue";
import type {
  FurniturePlacement,
  FurnitureType,
  FurnitureVariant,
  RoomMapConfig,
  RoomStructure,
  TvAnchorPlacement,
  UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import type { HueSpot } from "./hueSpots";
import { TEMPLATE_NAMES } from "./roomNames";

export interface RoomTemplate {
  id: string;
  nameKey: TranslationKey;
  descKey: TranslationKey;
  config: () => RoomMapConfig;
  hueSpots?: readonly HueSpot[];
}

function makeTemplate(
  overrides: Partial<RoomMapConfig> & { tvAnchor?: TvAnchorPlacement; furniture?: FurniturePlacement[]; usbStrips?: UsbStripPlacement[] },
): RoomMapConfig {
  return { ...DEFAULT_ROOM_MAP, ...overrides };
}

function piece(
  id: string,
  type: FurnitureType,
  variant: FurnitureVariant | null,
  x: number,
  y: number,
  width: number,
  height: number,
  rotation = 0,
): FurniturePlacement {
  return { id, type, x, y, width, height, rotation, ...(variant ? { variant } : {}) };
}

type WallItem = { x: number; y: number; width: number };

const r = {
  window: (id: string, at: WallItem, sillMeters = 0.9, heightMeters = 1.3): RoomStructure => ({ id, kind: "window", ...at, sillMeters, heightMeters }),
  door: (id: string, at: WallItem, hinge: "left" | "right", swing: "in" | "out" = "in"): RoomStructure => ({ id, kind: "door", ...at, heightMeters: 2.05, hinge, swing }),
  light: (id: string, x: number, y: number, fixture: "ceiling" | "pendant" | "spot" | "bulb", kelvin?: number): RoomStructure => ({
    id,
    kind: "light",
    x,
    y,
    fixture,
    ...(kelvin !== undefined ? { kelvin } : {}),
  }),
};

// Rugs come first so the plan draws them under what stands on them; a piece backed onto the TV wall is
// turned to face the room.
function livingRoom(): RoomMapConfig {
  return makeTemplate({
    dimensions: { widthMeters: 4.4, depthMeters: 3.8, heightMeters: 2.6 },
    tvAnchor: { x: 1.59, y: 0.06, width: 1.22, height: 0.08, mountHeightMeters: 1.0, screenKind: "tv", backlightStripId: "usb-tv" },
    usbStrips: [{ stripId: "usb-tv", startX: 1.64, startY: 0.05, endX: 2.76, endY: 0.05, ledCount: 60 }],
    furniture: [
      piece("rug-1", "rug", "rectangle", 1.2, 1.45, 2.0, 1.4),
      piece("tv-unit", "storage", "tvUnit", 1.2, 0, 2.0, 0.42, 180),
      piece("coffee-table", "table", "coffee", 1.7, 1.8, 1.0, 0.5),
      piece("sofa-1", "sofa", "straight", 1.1, 2.8, 2.2, 0.9),
      piece("side-table", "table", "side", 0.5, 3.1, 0.45, 0.45),
      piece("plant-1", "plant", "leafy", 3.75, 0.1, 0.55, 0.55),
    ],
    structures: [
      r.window("window-left", { x: 0, y: 1.6, width: 1.4 }),
      r.door("door-back", { x: 3.85, y: 3.8, width: 0.85 }, "right"),
      r.light("light-ceiling", 2.2, 1.9, "ceiling"),
    ],
  });
}

function deskSetup(): RoomMapConfig {
  return makeTemplate({
    dimensions: { widthMeters: 3.2, depthMeters: 3.0, heightMeters: 2.5 },
    tvAnchor: { x: 0.95, y: 0.12, width: 0.71, height: 0.05, mountHeightMeters: 1.05, screenKind: "monitor", backlightStripId: "usb-desk" },
    usbStrips: [{ stripId: "usb-desk", startX: 1.0, startY: 0.1, endX: 1.61, endY: 0.1, ledCount: 30 }],
    furniture: [
      { ...piece("desk-main", "table", "desk", 0, 0, 2.0, 1.4), deskShape: "cornerLeft" },
      piece("chair-1", "chair", "office", 1.0, 0.85, 0.6, 0.6),
      piece("bookshelf", "storage", "bookshelf", 2.05, 2.68, 1.0, 0.32),
      piece("armchair", "chair", "armchair", 0.1, 2.0, 0.85, 0.85),
      piece("plant-1", "plant", "topiary", 2.55, 0.1, 0.5, 0.5),
    ],
    structures: [
      r.window("window-right", { x: 3.2, y: 1.0, width: 1.2 }),
      r.door("door-back", { x: 1.45, y: 3.0, width: 0.85 }, "left"),
      r.light("light-ceiling", 1.6, 1.5, "ceiling"),
    ],
  });
}

function fullRoom(): RoomMapConfig {
  return makeTemplate({
    dimensions: { widthMeters: 5.5, depthMeters: 4.6, heightMeters: 2.7 },
    tvAnchor: { x: 2.03, y: 0.07, width: 1.44, height: 0.08, mountHeightMeters: 1.05, screenKind: "tv", backlightStripId: "usb-tv" },
    usbStrips: [{ stripId: "usb-tv", startX: 2.08, startY: 0.06, endX: 3.42, endY: 0.06, ledCount: 90 }],
    furniture: [
      piece("rug-1", "rug", "rectangle", 1.45, 1.4, 2.6, 2.0),
      piece("tv-unit", "storage", "tvUnit", 1.65, 0, 2.2, 0.45, 180),
      piece("bookshelf", "storage", "bookshelf", 0.2, 0, 1.0, 0.32, 180),
      piece("coffee-table", "table", "coffee", 2.2, 1.95, 1.1, 0.6),
      piece("sofa-1", "sofa", "cornerLeft", 1.4, 2.9, 2.6, 1.6),
      piece("armchair", "chair", "armchair", 0.35, 1.6, 0.85, 0.85),
      piece("side-table", "table", "side", 4.15, 3.95, 0.5, 0.5),
      piece("plant-1", "plant", "topiary", 4.85, 0.15, 0.5, 0.5),
      piece("plant-2", "plant", "palm", 4.7, 1.3, 0.7, 0.7),
    ],
    structures: [
      r.window("window-left", { x: 0, y: 3.2, width: 1.6 }),
      r.window("window-right", { x: 5.5, y: 2.8, width: 1.4 }),
      r.door("door-back", { x: 0.75, y: 4.6, width: 0.9 }, "left"),
      r.light("light-ceiling", 2.75, 2.3, "ceiling"),
      r.light("light-reading", 0.8, 2.05, "pendant", 2400),
    ],
  });
}

function gamingCorner(): RoomMapConfig {
  return makeTemplate({
    dimensions: { widthMeters: 3.6, depthMeters: 3.2, heightMeters: 2.5 },
    // A 34" ultrawide.
    tvAnchor: { x: 1.4, y: 0.14, width: 0.79, height: 0.06, mountHeightMeters: 1.1, screenKind: "monitor", screenAspect: "21:9", backlightStripId: "usb-desk" },
    usbStrips: [{ stripId: "usb-desk", startX: 1.44, startY: 0.12, endX: 2.15, endY: 0.12, ledCount: 45 }],
    furniture: [
      piece("rug-1", "rug", "round", 1.2, 0.55, 1.4, 1.4),
      piece("desk-main", "table", "desk", 1.0, 0, 1.6, 0.75),
      piece("chair-1", "chair", "office", 1.5, 0.9, 0.65, 0.65),
      piece("bookshelf", "storage", "bookshelf", 0.1, 0, 0.8, 0.32, 180),
      piece("beanbag", "chair", "beanbag", 2.45, 2.0, 0.9, 0.9),
      piece("plant-1", "plant", "palm", 3.0, 0.1, 0.5, 0.5),
    ],
    structures: [
      r.window("window-right", { x: 3.6, y: 1.2, width: 1.1 }),
      r.door("door-back", { x: 0.65, y: 3.2, width: 0.85 }, "left"),
      r.light("light-spot-1", 1.4, 1.2, "spot", 4000),
      r.light("light-spot-2", 2.2, 1.2, "spot", 4000),
    ],
  });
}

function bedroom(): RoomMapConfig {
  return makeTemplate({
    dimensions: { widthMeters: 4.0, depthMeters: 3.9, heightMeters: 2.6 },
    // A 50" screen on the wall, over a dresser.
    tvAnchor: { x: 1.45, y: 0.05, width: 1.11, height: 0.06, mountHeightMeters: 1.3, screenKind: "tv", backlightStripId: "usb-tv" },
    usbStrips: [{ stripId: "usb-tv", startX: 1.5, startY: 0.04, endX: 2.51, endY: 0.04, ledCount: 60 }],
    furniture: [
      piece("rug-1", "rug", "rectangle", 0.9, 1.25, 2.2, 1.3),
      piece("dresser", "storage", "dresser", 1.4, 0, 1.2, 0.5, 180),
      piece("wardrobe", "storage", "wardrobe", 2.85, 0, 1.15, 0.6, 180),
      piece("bed-1", "bed", null, 1.2, 1.85, 1.6, 2.05),
      piece("nightstand-left", "storage", "nightstand", 0.7, 3.5, 0.45, 0.4),
      piece("nightstand-right", "storage", "nightstand", 2.85, 3.5, 0.45, 0.4),
      piece("plant-1", "plant", "leafy", 0.1, 0.1, 0.55, 0.55),
    ],
    structures: [
      r.window("window-left", { x: 0, y: 2.0, width: 1.3 }),
      r.door("door-right", { x: 4.0, y: 1.2, width: 0.85 }, "left"),
      r.light("light-ceiling", 2.0, 1.6, "ceiling"),
      r.light("light-bed-left", 0.92, 3.55, "pendant", 2200),
      r.light("light-bed-right", 3.07, 3.55, "pendant", 2200),
    ],
  });
}

function studio(): RoomMapConfig {
  return makeTemplate({
    dimensions: { widthMeters: 6.0, depthMeters: 5.0, heightMeters: 2.7 },
    // An L: the living space and the bed along the TV wall, the kitchen down its left leg.
    footprint: [
      { x: 0, y: 0 },
      { x: 6, y: 0 },
      { x: 6, y: 3 },
      { x: 3.6, y: 3 },
      { x: 3.6, y: 5 },
      { x: 0, y: 5 },
    ],
    tvAnchor: { x: 1.69, y: 0.06, width: 1.22, height: 0.08, mountHeightMeters: 1.0, screenKind: "tv", backlightStripId: "usb-tv" },
    usbStrips: [{ stripId: "usb-tv", startX: 1.74, startY: 0.05, endX: 2.86, endY: 0.05, ledCount: 60 }],
    furniture: [
      piece("rug-1", "rug", "rectangle", 1.2, 0.9, 2.2, 1.4),
      piece("tv-unit", "storage", "tvUnit", 1.3, 0, 2.0, 0.42, 180),
      piece("coffee-table", "table", "coffee", 1.8, 1.25, 1.0, 0.5),
      piece("sofa-1", "sofa", "straight", 1.2, 2.0, 2.2, 0.9),
      piece("bed-1", "bed", null, 4.45, 0.9, 1.4, 2.0),
      piece("nightstand", "storage", "nightstand", 3.95, 2.5, 0.45, 0.4),
      piece("dining-table", "table", "dining", 0.4, 3.2, 1.2, 0.8),
      piece("chair-1", "chair", "dining", 0.5, 4.0, 0.45, 0.45),
      piece("chair-2", "chair", "dining", 1.05, 4.0, 0.45, 0.45),
      piece("counter", "kitchen", "counter", 1.7, 4.38, 1.2, 0.62),
      piece("fridge", "kitchen", "fridge", 2.9, 4.32, 0.68, 0.68),
      piece("plant-1", "plant", "palm", 0.15, 0.15, 0.6, 0.6),
    ],
    structures: [
      r.window("window-left", { x: 0, y: 1.4, width: 1.4 }),
      r.window("window-tv", { x: 5.15, y: 0, width: 1.2 }),
      r.door("door-inner", { x: 4.8, y: 3, width: 0.9 }, "right", "out"),
      r.light("light-living", 2.3, 1.5, "ceiling"),
      r.light("light-dining", 1.0, 3.6, "pendant"),
      r.light("light-kitchen-1", 2.0, 4.6, "spot", 3000),
      r.light("light-kitchen-2", 2.9, 4.6, "spot", 3000),
    ],
  });
}

const TEMPLATES: RoomTemplate[] = [
  { id: "tv55", nameKey: TEMPLATE_NAMES.tv55, descKey: "roomMap:templates.tv55.desc", config: livingRoom, hueSpots: [{ x: 1.45, y: 0.2, heightMeters: 0.75 }, { x: 2.95, y: 0.2, heightMeters: 0.75 }, { x: 0.75, y: 3.5, heightMeters: 1.2 }, { x: 3.55, y: 3.5, heightMeters: 1.2 }, { x: 2.2, y: 1.9, heightMeters: 2.5 }] },
  { id: "ldesk", nameKey: TEMPLATE_NAMES.ldesk, descKey: "roomMap:templates.ldesk.desc", config: deskSetup, hueSpots: [{ x: 0.85, y: 0.15, heightMeters: 0.95 }, { x: 1.75, y: 0.15, heightMeters: 0.95 }, { x: 2.55, y: 2.8, heightMeters: 1.5 }, { x: 1.6, y: 1.5, heightMeters: 2.4 }] },
  { id: "bedroom", nameKey: TEMPLATE_NAMES.bedroom, descKey: "roomMap:templates.bedroom.desc", config: bedroom, hueSpots: [{ x: 1.3, y: 0.3, heightMeters: 1.0 }, { x: 2.7, y: 0.3, heightMeters: 1.0 }, { x: 0.92, y: 3.7, heightMeters: 0.7 }, { x: 3.07, y: 3.7, heightMeters: 0.7 }, { x: 2.0, y: 1.6, heightMeters: 2.5 }] },
  { id: "gaming", nameKey: TEMPLATE_NAMES.gaming, descKey: "roomMap:templates.gaming.desc", config: gamingCorner, hueSpots: [{ x: 1.2, y: 0.15, heightMeters: 1.0 }, { x: 2.4, y: 0.15, heightMeters: 1.0 }, { x: 0.5, y: 0.2, heightMeters: 1.8 }, { x: 3.3, y: 2.9, heightMeters: 0.4 }] },
  { id: "fullroom", nameKey: TEMPLATE_NAMES.fullroom, descKey: "roomMap:templates.fullroom.desc", config: fullRoom, hueSpots: [{ x: 1.85, y: 0.25, heightMeters: 0.8 }, { x: 3.65, y: 0.25, heightMeters: 0.8 }, { x: 1.2, y: 4.4, heightMeters: 1.2 }, { x: 4.3, y: 4.4, heightMeters: 1.2 }, { x: 2.75, y: 2.3, heightMeters: 2.6 }] },
  { id: "studio", nameKey: TEMPLATE_NAMES.studio, descKey: "roomMap:templates.studio.desc", config: studio, hueSpots: [{ x: 1.5, y: 0.25, heightMeters: 0.8 }, { x: 3.1, y: 0.25, heightMeters: 0.8 }, { x: 1.0, y: 2.6, heightMeters: 1.2 }, { x: 3.45, y: 2.7, heightMeters: 1.2 }, { x: 1.0, y: 3.6, heightMeters: 1.9 }] },
  { id: "empty", nameKey: TEMPLATE_NAMES.empty, descKey: "roomMap:templates.empty.desc", config: () => DEFAULT_ROOM_MAP },
];

/** Each room marked with the template it was laid out from. */
export const ROOM_TEMPLATES: RoomTemplate[] = TEMPLATES.map((template) => ({
  ...template,
  config: () => ({ ...template.config(), laidOut: { template: template.id } }),
}));
