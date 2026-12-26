// The rooms that the example calls are asked in, as they are stored.
import { planMetresToHue } from "@/features/room-map/model/hueChannelPosition";
import { atHeightMetres } from "@/features/room-map/model/lightSeat";
import { widthForDiagonal } from "@/features/room-map/model/screenSize";
import { suggestedScene } from "@/features/scenes/model/sceneLibrary";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";

type Middle = { at: [number, number]; size: [number, number] } & Omit<FurniturePlacement, "x" | "y" | "width" | "height">;
/** A piece by its middle. */
export const piece = ({ at: [x, y], size: [width, height], ...rest }: Middle): FurniturePlacement => ({ ...rest, x: x - width / 2, y: y - height / 2, width, height });

const inches = (diagonal: number) => Math.round(widthForDiagonal(diagonal, 9 / 16, "inch") * 1000) / 1000;

export const AREA = "area-1";
const PORT = "COM3";
export const LAMP_KEY = "service-1#0";

const livingBase: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 4.6, depthMeters: 3.9, heightMeters: 2.6 },
  surfaces: { floor: "oak", walls: "greige" },
  structures: [
    { id: "1", kind: "window", x: 0, y: 2.1, width: 1.8, sillMeters: 0.1, heightMeters: 2.1, curtains: "open" },
    { id: "2", kind: "door", x: 3.975, y: 3.9, width: 0.85, heightMeters: 2.05, hinge: "right", swing: "in" },
    { id: "ceiling", kind: "light", x: 2.3, y: 1.9, fixture: "ceiling" },
  ],
  furniture: [
    piece({ id: "1", type: "sofa", variant: "cornerLeft", tone: "sage", at: [1.75, 3], size: [2.8, 1.7] }),
    piece({ id: "2", type: "storage", variant: "tvUnit", tone: "walnut", at: [2.31, 0.21], size: [1.8, 0.42], rotation: 180, locked: true }),
    piece({ id: "3", type: "table", variant: "coffee", tone: "oak", at: [2.2, 1.85], size: [1.1, 0.6] }),
    piece({ id: "4", type: "other", variant: "speaker", tone: "black", label: "Left speaker", at: [1.55, 0.2], size: [0.17, 0.2], rotation: 180 }),
    piece({ id: "5", type: "rug", variant: "rectangle", tone: "cream", at: [2.2, 1.9], size: [2, 1.4], rotation: 180 }),
  ],
  tvAnchor: { x: 2.31 - inches(55) / 2, y: 0.15, width: inches(55), height: 0.1, mountHeightMeters: 0.863, backlightStripId: "back" },
  usbStrips: [{ stripId: "back", portName: PORT, startX: 1.7, startY: 0.2, endX: 2.92, endY: 0.2, ledCount: 60 }],
};

export const livingRoom: RoomMapConfig = {
  ...livingBase,
  hueChannels: [
    atHeightMetres(
      { channelIndex: 0, channelId: 0, entertainmentAreaId: AREA, lightKey: LAMP_KEY, label: "Corner lamp", fixture: "floorLamp", z: 0, ...planMetresToHue(4.2, 0.45, 4.6, 3.9) },
      livingBase,
      1.3,
    ),
  ],
};

/** Six corners, a desk with its monitor, and a piece that stands askew. */
export const studyRoom: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 5.2, depthMeters: 4.4, heightMeters: 2.5 },
  footprint: [
    { x: 0, y: 0 },
    { x: 5.2, y: 0 },
    { x: 5.2, y: 2.6 },
    { x: 3, y: 2.6 },
    { x: 3, y: 4.4 },
    { x: 0, y: 4.4 },
  ],
  surfaces: { floor: "carpet", walls: "warmWhite" },
  structures: [{ id: "1", kind: "door", x: 4.375, y: 2.6, width: 0.85, heightMeters: 2.05, hinge: "left", swing: "out" }],
  furniture: [
    piece({ id: "1", type: "table", variant: "desk", tone: "birch", at: [1.5, 0.35], size: [1.4, 0.7] }),
    piece({ id: "2", type: "bed", tone: "slate", at: [1.1, 3.37], size: [1.6, 2.05] }),
    piece({ id: "3", type: "chair", variant: "armchair", tone: "brick", at: [4.4, 1.6], size: [0.85, 0.85], rotation: 210 }),
  ],
  tvAnchor: { x: 1.5 - inches(27) / 2, y: 0.1, width: inches(27), height: 0.2, screenKind: "monitor" },
};

export const strips: LedStrip[] = [
  { id: "strip-a41", name: "Behind the TV", enabled: true, transport: { kind: "serial", portName: PORT }, hardware: {} },
  { id: "strip-c90", name: "Shelf", enabled: true, transport: { kind: "wled", sink: { ip: "10.0.0.9", port: 21324, protocol: "drgb", ledCount: 60 } as never }, hardware: {} },
];

export const stored = (): Partial<ShellState> => ({
  schemaVersion: 99,
  roomMap: livingRoom,
  roomLayouts: {
    activeId: "room-1",
    rooms: [
      { id: "room-1", name: "Living room" },
      { id: "room-2", name: "Study", config: studyRoom },
    ],
  },
  roomCopies: { changed: [], removed: [{ id: "room-5", name: "Old living room", place: 1, config: DEFAULT_ROOM_MAP, at: 0 }] },
  ledStrips: strips,
  lastHueAreaId: AREA,
  lastHueBridge: { id: "bridge", ip: "10.0.0.2", name: "Philips Hue" },
  hueAppKey: "key",
  scenes: [suggestedScene("movie", "movie"), suggestedScene("warmEvening", "warmEvening")],
} as Partial<ShellState>);
