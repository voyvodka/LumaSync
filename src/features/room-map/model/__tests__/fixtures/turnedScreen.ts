// Rooms with a desk, a monitor or a TV and a strip, for what is said of a screen with an angle.
import { middleOf } from "@/features/room-view/model/screenFrame";
import { DEFAULT_ROOM_MAP, type FurniturePlacement, resolveScreenRotation, type RoomMapConfig, type TvAnchorPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { initialRoomMapState, roomMapReducer, type RoomMapState } from "../../../state/roomMapReducer";

export const dims = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
export const desk = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "d", type: "table", variant: "desk", x: 1.7, y: 0, width: 1.6, height: 0.7, ...over });
export const monitor = (over: Partial<TvAnchorPlacement> = {}): TvAnchorPlacement => ({ x: 2.2, y: 0.115, width: 0.6, height: 0.05, screenKind: "monitor", ...over });
export const tv = (over: Partial<TvAnchorPlacement> = {}): TvAnchorPlacement => ({ x: 1.9, y: 0, width: 1.2, height: 0.08, screenKind: "tv", mountHeightMeters: 1.5, ...over });
export const second = (over: Partial<FurniturePlacement> = {}): FurniturePlacement => ({ id: "m", type: "other", variant: "monitor", x: 2.8, y: 0.09, width: 0.5, height: 0.2, rotation: 200, ...over });
export const strip = (over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId: "s", startX: 2.25, startY: 0.14, endX: 2.75, endY: 0.14, ledCount: 30, portName: "COM3", ...over });
export const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: dims, furniture: [desk()], tvAnchor: monitor(), ...over });

export const ctx = { hueAreaId: null };
export const opened = (config: RoomMapConfig): RoomMapState => roomMapReducer(initialRoomMapState(), { type: "hydrate", roomId: "r", config });
export const after = (config: RoomMapConfig, patch: Partial<RoomMapConfig> | null): RoomMapConfig => roomMapReducer(opened(config), { type: "apply", patch: patch! }).config;
export const faces = (config: RoomMapConfig) => resolveScreenRotation(config.tvAnchor!);
export const middle = (config: RoomMapConfig) => middleOf(config.tvAnchor!);
export const heading = ({ startX, startY, endX, endY }: UsbStripPlacement) => (((Math.atan2(endY - startY, endX - startX) * 180) / Math.PI) % 180 + 180) % 180;
