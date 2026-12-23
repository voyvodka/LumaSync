import { HUE_COMMANDS, type HueChannelWritebackStatus } from "@/shared/contracts/hue";
import { ROOM_MAP_COMMANDS, type HueChannelPlacement } from "@/shared/contracts/roomMap";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";

export interface UpdateHueChannelPositionsPayload {
  channels: HueChannelPlacement[];
  bridgeIp: string;
  username: string;
  areaId: string;
}

/** Write channel positions back to the bridge. Flat args — `save_load.rs` takes four positional params, not an envelope. */
export async function updateHueChannelPositions(
  payload: UpdateHueChannelPositionsPayload,
  invoker: CommandInvoker = invokeCommand,
): Promise<HueChannelWritebackStatus> {
  return invoker(HUE_COMMANDS.UPDATE_CHANNEL_POSITIONS, {
    channels: payload.channels,
    bridgeIp: payload.bridgeIp,
    username: payload.username,
    areaId: payload.areaId,
  });
}

/** Copy a user-picked image into the app data dir; returns the destination path. */
export async function copyBackgroundImage(
  srcPath: string,
  invoker: CommandInvoker = invokeCommand,
): Promise<string> {
  return invoker(ROOM_MAP_COMMANDS.COPY_BACKGROUND_IMAGE, { srcPath });
}
