import type { DeviceLook } from "@/features/room-view/model/deviceLooks";
import { type FurniturePlacement, resolveHueFixture, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { isOver } from "./lightSeat";

const TYPED: ReadonlySet<string> = new Set<DeviceLook>(["keyboard", "keyboardCompact", "mousePad", "laptop"]);

/** What lies where a desk with a screen has a keyboard, a mouse and a mat drawn. */
export const isTyped = (look: string): boolean => TYPED.has(look);

/** Whether one of the user's own lies on that desk: what is drawn there goes then. */
export const hasOwnKeys = (config: Pick<RoomMapConfig, "hueChannels" | "dimensions" | "zones">, desk: FurniturePlacement): boolean =>
  config.hueChannels.some((light) => isTyped(resolveHueFixture(light) ?? "") && isOver(desk, hueToPlanMetres(resolveHueChannelWorld(light, config.zones), config.dimensions.widthMeters, config.dimensions.depthMeters)));
