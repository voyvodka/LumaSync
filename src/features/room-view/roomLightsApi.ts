/** The 3D room's own colours. A rejection is one line in the log: the room then keeps its still picture. */
import { Channel } from "@tauri-apps/api/core";

import { ROOM_LIGHTS_COMMANDS, type RoomLightsSubscribeResult } from "@/shared/contracts/roomLights";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";

/** Each frame is handed to `onFrame` as the raw buffer. `null` when the call itself failed. */
export async function subscribeRoomLights(
  onFrame: (frame: ArrayBuffer) => void,
  slow: boolean,
  invoker: CommandInvoker = invokeCommand,
): Promise<RoomLightsSubscribeResult | null> {
  try {
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = onFrame;
    return await invoker(ROOM_LIGHTS_COMMANDS.SUBSCRIBE, { onFrame: channel, slow });
  } catch (error) {
    console.error("[LumaSync] the room gets no colours from the lights:", error);
    return null;
  }
}

export async function unsubscribeRoomLights(subscription: number, invoker: CommandInvoker = invokeCommand): Promise<void> {
  try {
    await invoker(ROOM_LIGHTS_COMMANDS.UNSUBSCRIBE, { subscription });
  } catch (error) {
    console.error("[LumaSync] unsubscribe_room_lights failed:", error);
  }
}
