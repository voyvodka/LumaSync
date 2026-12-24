import { describe, expect, it } from "vitest";

import { HUE_COMMANDS } from "@/shared/contracts/hue";
import { ROOM_MAP_COMMANDS } from "@/shared/contracts/roomMap";
import { mockCommands } from "@/test/mockCommands";
import { copyBackgroundImage, updateHueChannelPositions } from "../roomMapApi";

describe("roomMapApi wrappers", () => {
  it("updateHueChannelPositions sends flat args, no envelope", async () => {
    const invokeMock = mockCommands({
      update_hue_channel_positions: { code: "HUE_CHANNEL_POSITIONS_UPDATED", message: "", details: null },
    });
    const payload = { channels: [], bridgeIp: "192.168.1.10", username: "app-user", areaId: "area-1" };
    await updateHueChannelPositions(payload, invokeMock);
    expect(invokeMock).toHaveBeenCalledWith(HUE_COMMANDS.UPDATE_CHANNEL_POSITIONS, payload);
  });

  it("copyBackgroundImage sends { srcPath }", async () => {
    const invokeMock = mockCommands({ copy_background_image: "/app-data/room-map-backgrounds/abc.png" });
    await copyBackgroundImage("/Users/me/Pictures/floorplan.png", invokeMock);
    expect(invokeMock).toHaveBeenCalledWith(ROOM_MAP_COMMANDS.COPY_BACKGROUND_IMAGE, {
      srcPath: "/Users/me/Pictures/floorplan.png",
    });
  });
});
